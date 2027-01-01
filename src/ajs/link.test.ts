/**
 * Libraries: a program with its imports means what the same files mean as ES modules, and is whole once compiled.
 *
 * The judge is the engine: generated sets of files, whose few names clash in every way names can (two libraries, a
 * parameter, a variable, an alias, a name that renaming could make), are written out, imported, and their answer
 * compared with ours. The rows below state what that can't see: types, refusals, and the place an error names.
 *
 * `LINK_SEED` / `LINK_N` replay or widen it.
 */
import { describe, it, expect, afterAll } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { AgentVM } from '../vm/ast'
import { transpile } from './core'
import { Eval, SafeFunction } from './eval'

const SEED = Number(process.env.LINK_SEED ?? 1)
const COUNT = Number(process.env.LINK_N ?? 300)

const MONEY = `/** What we charge */
const VAT = 0.25
const RATE = 1 + VAT
const round = (n: number) => Math.round(n * 100) / 100

export type Price = { net: number }
export const CURRENCY = 'EUR'
export function withVat(n: number): number { return round(n * RATE) }
export function ofPrice(p: Price): number { return withVat(p.net) }
export function fetched() { return httpFetch({ url: 'https://example.com' }) }
export { round as toCents }
`
const vm = new AgentVM()
async function run(
  source: string,
  libraries: Record<string, string> = { money: MONEY },
  args = {}
) {
  const { ast } = transpile(source, { libraries })
  const out = await vm.run(ast, args, { fuel: 10_000 })
  if (out.error) throw new Error(out.error.message)
  return out.result
}
const refusal = (source: string, libraries: Record<string, string>) => {
  try {
    transpile(source, { libraries })
  } catch (e) {
    return (e as Error).message
  }
  return 'compiled'
}
/** TypeScript reads each of these as a file of its own. */
const isTypeScript = (source: string) =>
  !ts.transpileModule(source, { reportDiagnostics: true }).diagnostics?.length

describe('a program uses what it imports', () => {
  const rows: Array<[string, string, unknown, object?]> = [
    [
      'a function, with what it uses',
      `import { withVat } from 'money'
      function main() { return { r: withVat(10) } }`,
      { r: 12.5 },
    ],
    [
      'by another name, beside a constant',
      `import { withVat as gross, CURRENCY, } from "money";
      export function main() { return { r: gross(4), CURRENCY } }`,
      { r: 5, CURRENCY: 'EUR' },
    ],
    [
      'all of it',
      `import * as money from 'money'
      function main() { return { r: money.withVat(4), c: [money.CURRENCY, money.toCents(1.236)] } }`,
      { r: 5, c: ['EUR', 1.24] },
    ],
    [
      'as a callback',
      `import { withVat } from 'money'
      function main() { return { r: [4, 8].map(withVat) } }`,
      { r: [5, 10] },
    ],
    [
      'a type, which is checked',
      `import { type Price, ofPrice } from 'money'
      function main(p: Price) { return { r: ofPrice(p) } }`,
      { r: 5 },
      { p: { net: 4 } },
    ],
    [
      'types alone',
      `import type { Price as P } from 'money'
      function main(p: P) { return { r: p.net } }`,
      { r: 4 },
      { p: { net: 4 } },
    ],
  ]
  for (const [what, source, answer, args] of rows)
    it(what, async () => {
      expect(isTypeScript(source)).toBe(true)
      expect(await run(source, { money: MONEY }, args)).toEqual(answer)
    })

  it("the library's own type of the same name is the library's", async () => {
    const source = `import { ofPrice } from 'money'
      type Price = { gross: string }
      function main(p: Price) { return { r: ofPrice({ net: 4 }), g: p.gross } }`
    const of = { p: { gross: 'x' } }
    expect(await run(source, undefined, of)).toEqual({ r: 5, g: 'x' })
  })
  it('a library uses another, and passes on what it imports', async () => {
    const shop = `import { withVat, CURRENCY } from 'money'
      export { withVat as gross }
      export function label(n: number) { return \`\${withVat(n)} \${CURRENCY}\` }`
    const source = `import { label, gross } from 'shop'
      function main() { return { l: label(4), g: gross(8) } }`
    expect(await run(source, { shop, money: MONEY })).toEqual({
      l: '5 EUR',
      g: 10,
    })
  })
  it('two libraries use each other', async () => {
    const even = `import { isOdd } from 'odd'
      export function isEven(n: number) { if (n === 0) { return true }
        return isOdd(n - 1) }`
    const odd = `import { isEven } from 'even'
      export function isOdd(n: number) { if (n === 0) { return false }
        return isEven(n - 1) }`
    const source = `import { isEven } from 'even'
      function main() { return { r: [isEven(4), isEven(5)] } }`
    expect(await run(source, { even, odd })).toEqual({ r: [true, false] })
  })
  it('only what is used is in the program', () => {
    const { ast } = transpile(
      `import { withVat, fetched } from 'money'
      function main() { return { r: withVat(1) } }`,
      { libraries: { money: MONEY } }
    )
    expect(Object.keys((ast as any).helpers).sort()).toEqual([
      'round',
      'withVat',
    ])
    expect(JSON.stringify(ast)).not.toContain('httpFetch')
    expect(JSON.stringify(ast)).not.toContain('money')
  })
  it('a local variable never hides what is imported under two names', async () => {
    // (constants: a helper that is called is found past a variable of its name)
    const lib = 'export const size = 2'
    for (const source of [
      `import { size, size as length } from 'lib'
      function two() { return size }
      function main(n: number) { const sizes = [n].map((size) => size * length); return { r: sizes, t: two() } }`,
      `import { size } from 'lib'
      import * as all from 'lib'
      function two() { return size }
      function main(n: number) { const sizes = [n].map((size) => size * all.size); return { r: sizes, t: two() } }`,
    ])
      expect(await run(source, { lib }, { n: 5 })).toEqual({ r: [10], t: 2 })
  })
  it('a name both have is kept apart, in `{ name }` too', async () => {
    const source = `import { withVat } from 'money'
      const RATE = 9
      function round(n: number) { return n + RATE }
      function main() { const r = withVat(4); return { r, q: round(1), RATE } }`
    expect(await run(source)).toEqual({ r: 5, q: 10, RATE: 9 })
  })
})

describe('Eval and SafeFunction', () => {
  const libraries = { money: MONEY }
  const of = async (code: string, args = {}) => {
    const { result, error } = await Eval({ code, args, libraries })
    return error ? error.message : result
  }
  it('an expression, statements and a program', async () => {
    const line = `import { withVat } from 'money'\n`
    expect(await of(line + 'withVat(n)', { n: 4 })).toBe(5)
    expect(await of(line + 'const x = withVat(4)\nreturn x + 1')).toBe(6)
    expect(await of(line + 'function main() { return [withVat(4)] }')).toEqual([
      5,
    ])
  })
  it('an argument of the same name does not take its place', async () => {
    const code = `import { withVat } from 'money'\nwithVat(n)`
    expect(await of(code, { n: 4, withVat: 1 })).toBe(5)
  })
  it('an error says its own line', async () => {
    const line = `import { withVat } from 'money'\n`
    expect(await of(line + 'const x = 1\nreturn x +')).toContain(':3:')
    expect(await of(`\n\nimport { a } from 'money'\n1`)).toContain(
      '<source>:3:9'
    )
  })
  it('the body of a SafeFunction, and its parameters', async () => {
    const gross = await SafeFunction({
      params: ['p: Price'],
      body: `import { withVat, type Price } from 'money'\nreturn withVat(p.net)`,
      libraries,
    })
    expect((await gross({ net: 4 })).result).toBe(5)
    expect((await gross({ net: '4' })).error?.message).toContain('p.net')
  })
})

describe('what is refused, and where', () => {
  const main = '\nfunction main() { return { r: 1 } }'
  const bad = `export function one() {
  return nowhere(1)
}
export function two() { return main() }
export function three(x: Foo) { return 1 }
export let four = 1
function five() { return 1 }
export function six(): { n: never } { return { n: 1 } }`
  const rows: Array<[string, RegExp]> = [
    [`import { a } from 'nope'${main}`, /no library 'nope'.*'bad'.*:1:0/],
    [`import { a } from 'toString'${main}`, /no library 'toString'/],
    [`import { a } from 'bad'${main}`, /'bad' exports no 'a'.*:1:9/],
    [`import { five } from 'bad'${main}`, /not exported by 'bad'/],
    [`import a from 'bad'${main}`, /no default/],
    [`import 'bad'${main}`, /Nothing in a library runs/],
    [`import { one } from 'bad'\nimport { one } from 'bad'${main}`, /:2:9/],
    [`import { one } from 'bad'\nfunction main() { return one() }`, /bad:2:9/],
    [`import { two } from 'bad'\nfunction main() { return two() }`, /bad:4:31/],
    [
      `import { three } from 'bad'\nfunction main() { return three(1) }`,
      /no type 'Foo'.*bad:5:25/,
    ],
    [
      `import { four } from 'bad'\nfunction main() { return { four } }`,
      /bad:6/,
    ],
    [`import { six } from 'bad'\nfunction main() { return six() }`, /bad:8:/],
    [
      `import * as b from 'bad'\nfunction main() { return { b } }`,
      /'b' is a library/,
    ],
    [`import { one } from 'bad'`, /must contain a function/],
    [`function main() { import { one } from 'bad' }`, /top of the file/],
    [`function main() { export const a = 1 }`, /outside every function/],
    [`export default function main() { return {} }`, /no default/],
    [`export { a }${main}`, /no 'a' to export/],
    [`export * from 'bad'${main}`, /Name what you export/],
  ]
  for (const [source, says] of rows)
    it(source.split(main).join('').slice(0, 70), () => {
      expect(refusal(source, { bad })).toMatch(says)
    })
  it('a name that is only ever imported', () => {
    const libraries = {
      a: `import { x } from 'b'\nexport { x }`,
      b: `import { x } from 'a'\nexport { x }`,
    }
    expect(
      refusal(
        `import { x } from 'a'\nfunction main() { return x() }`,
        libraries
      )
    ).toContain('declared nowhere')
  })
  it("a library doesn't see what the host gives the program by name", async () => {
    const { error } = await Eval({
      code: `import { peek } from 'lib'\npeek() + secret`,
      args: { secret: 1 },
      libraries: { lib: 'export function peek() { return secret }' },
    })
    expect(error?.message).toContain('lib:1:32')
  })
  it('a library that is not a string', () => {
    expect(refusal(`import { x } from 'a'${main}`, { a: 5 as any })).toContain(
      'is not a string'
    )
  })
})

// -------------------------------------------------------------------- the same as ES modules

/** Few, so that they clash, with the names a clash could be given. */
const NAMES = ['a', 'b', 'c', 'a2', 'b2', 'a3', 'size']
/** In some sets, more: most names are in one place then, and keep it. */
const MORE = [...NAMES, ...'defghijklmnopqrst']

function generated(random: () => number): string[] {
  const below = (n: number) => Math.floor(random() * n)
  const oneOf = <T>(list: T[]): T => list[below(list.length)]
  const names = random() < 0.5 ? NAMES : MORE
  const files = 3 + below(2)
  /** What each file exports: a function calls only those of a higher rank, so every program ends. */
  const out: Array<Array<{ name: string; rank: number; isConst: boolean }>> = []
  const plans = Array.from({ length: files }, (_, i) => {
    const free = [...names].sort(() => random() - 0.5)
    const own = free.splice(0, 2 + below(2)).map((name, j) => ({
      name,
      rank: below(100),
      // (a constant is made of earlier ones of its own file: modules in a ring have no order)
      isConst: j > 0 && random() < 0.4,
    }))
    out.push(own)
    return { i, free, own }
  })
  return plans.map(({ i, free, own }) => {
    const lines: string[] = []
    const known: Array<{ text: string; rank: number; isConst: boolean }> =
      own.map(({ name, ...rest }) => ({ text: name, ...rest }))
    for (let j = 1; j < files; j++) {
      if (j === i || random() < 0.3) continue
      const taken: string[] = []
      for (const { name, ...rest } of out[j]) {
        if (random() < 0.3) continue
        const local = free.includes(name) && random() < 0.5 ? name : free[0]
        if (!local) break
        free.splice(free.indexOf(local), 1)
        taken.push(local === name ? name : `${name} as ${local}`)
        known.push({ text: local, ...rest })
        // the same thing by two names
        if (random() < 0.2 && free.length) {
          const again = free.shift()!
          taken.push(`${name} as ${again}`)
          known.push({ text: again, ...rest })
        }
      }
      if (taken.length)
        lines.push(`import { ${taken.join(', ')} } from './lib${j}.ts'`)
      if (random() < 0.2) {
        lines.push(`import * as all${j} from './lib${j}.ts'`)
        for (const { name, ...rest } of out[j])
          known.push({ text: `all${j}.${name}`, ...rest })
      }
    }
    const value = (
      rank: number,
      locals: string[],
      deep = 0,
      /** declared by this very statement: nothing in it can read that name */
      hidden?: string
    ): string => {
      const usable = known.filter(
        (k) =>
          k.rank > rank && ![...locals, hidden].includes(k.text.split('.')[0])
      )
      const roll = random()
      if (deep > 2 || roll < 0.2) return String(1 + below(9))
      if (roll < 0.4 && locals.length) return oneOf(locals)
      if (roll < 0.75 && usable.length) {
        const k = oneOf(usable)
        return k.isConst
          ? k.text
          : `${k.text}(${value(rank, locals, deep + 1, hidden)})`
      }
      if (roll < 0.82 && locals.length) {
        const name = oneOf(locals)
        return `({ ${name} }).${name}`
      }
      return `(${value(rank, locals, deep + 1, hidden)} ${oneOf([
        '+',
        '-',
        '*',
      ])} ${value(rank, locals, deep + 1, hidden)})`
    }
    const made: string[] = []
    for (const { name, rank, isConst } of own) {
      if (isConst) {
        lines.push(
          `export const ${name} = ${[...made, '2'].join(' + ')} * ${
            1 + below(9)
          }`
        )
        made.push(name)
        continue
      }
      const param = oneOf(names)
      const local = oneOf(names.filter((n) => n !== param))
      const inner = oneOf(names)
      const shadowed = oneOf(names)
      lines.push(`export function ${name}(${param}: number) {
  const ${local} = ${value(rank, [param], 0, local)}
  let sum${i} = ${value(rank, [param, local])}
  for (const ${inner} of [1, 2]) { sum${i} += ${value(rank, [
        param,
        local,
        inner,
      ])} }
  const list = [3, ${param}].map((${shadowed}) => ${value(rank, [
        param,
        local,
        shadowed,
      ])})
  return sum${i} % 1009 + list[0] % 1009 + list[1] % 1009
}`)
    }
    if (i === 0)
      lines.push(
        `export function main() { return { r: ${value(-1, [])}, s: ${value(
          -1,
          []
        )}, t: ${value(-1, [])} } }`
      )
    return lines.join('\n')
  })
}

describe('a set of files means what it means as modules', () => {
  const folder = mkdtempSync(join(tmpdir(), 'link-'))
  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  it(`${COUNT} generated sets, seed ${SEED}`, async () => {
    let state = SEED
    const random = () => {
      state = (state * 1103515245 + 12345) % 2147483648
      return state / 2147483648
    }
    for (let i = 0; i < 20; i++) random()
    let renamed = 0
    for (let n = 0; n < COUNT; n++) {
      const sources = generated(random)
      const here = join(folder, String(n))
      mkdirSync(here)
      sources.forEach((text, i) =>
        writeFileSync(join(here, `lib${i}.ts`), text)
      )
      const wanted = (await import(join(here, 'lib0.ts'))).main()
      const libraries = Object.fromEntries(
        sources.map((text, i) => [`./lib${i}.ts`, text])
      )
      const { ast } = transpile(sources[0], { libraries })
      const got = await vm.run(ast, {}, { fuel: 1_000_000 })
      if (JSON.stringify(got.result) !== JSON.stringify(wanted))
        throw new Error(
          `${JSON.stringify(wanted)} as modules, ${JSON.stringify(
            got.result ?? got.error?.message
          )} here:\n${sources.join('\n// ----\n')}`
        )
      const names = Object.keys((ast as any).helpers ?? {})
      if (names.some((name) => !MORE.includes(name))) renamed++
    }
    // it has to have met clashes to say anything about them
    expect(renamed).toBeGreaterThan(COUNT * 0.02)
  }, 120_000)
})
