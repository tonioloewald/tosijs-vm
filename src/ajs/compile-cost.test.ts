/**
 * WHAT COMPILING COSTS THE HOST. Nothing limits a compiler from outside: fuel and `timeoutMs` begin when the
 * program runs, and what is compiled may be a stranger's. So the time is held here, for every form that holds
 * statements inside every other, and for one thing written again and again.
 *
 * The rewriting (`lower.ts`) is counted, in looks at a node, so that a slow machine can't hide it or cause it.
 * The whole compiler is timed, in Bun and in Node. A new form that holds statements goes in `HOLDERS`.
 * It can't see a slow shape that is in neither list.
 */
import { describe, it, expect } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PACE_TAG, withinPace } from '../vm/pace-verdict.probe'
import { transpile } from './core'
import { constantsOf, lower } from './lower'
import { parse } from './parse'
import { extractFunctions } from './source'

const up = (n: number, piece: (i: number) => string): string => {
  let s = ''
  for (let i = 0; s.length < n; i++) s += piece(i)
  return s
}
const f = (body: string) =>
  `function g(a: any) { return a }\nfunction f(o: any, xs: any) { ${body}\nreturn { o } }`

const nest = (forms: string[], depth: number, inner: string): string => {
  let s = inner
  for (let i = depth - 1; i >= 0; i--)
    s = forms[i % forms.length].replace('@', () => s)
  return s
}
/** Statements that hold statements, at the `@`. */
const HOLDERS: Record<string, string> = {
  if: 'if (o) { @ }',
  ifelse: 'if (o) { o = 1 } else { @ }',
  for: 'for (let i = 0; i < 2; i++) { @ }',
  of: 'for (const x of xs) { @ }',
  ofbreak: 'for (const x of xs) { if (x) break; @ }',
  ofcont: 'for (const x of xs) { if (x) { if (o) continue } @ }',
  ofpat: 'for (const { a: [b] } of xs) { @ }',
  while: 'while (o) { @ ; if (o) break }',
  sw: 'switch (o) { case 1: @ ; break; default: o = 1 }',
  swfall: 'switch (o) { case 1: @ ; case 2: o = 1 }',
  try: 'try { @ } catch (e) { o = e.message } finally { o = 1 }',
  trycatch: 'try { o = 1 } catch (e) { @ }',
  each: 'xs.forEach((x) => { @ })',
  eachidx: 'xs.forEach((x, i) => { @ })',
  some: 'const [q] = xs.some((x) => { @ ; return x });',
  everyidx: 'const [q] = xs.every((x, i) => { @ ; return x });',
  map: 'o = xs.map((x) => { @ ; return x })',
  mapidx: 'const { a } = xs.map((x, i) => { @ ; return x });',
  filter: 'const [q] = xs.filter((x) => { @ ; return x });',
  find: 'o = xs.find((x) => { @ ; return x })',
  flat: 'o = xs.flatMap(({ a }) => { @ ; return a })',
  reduce: 'o.a = xs.reduce((a, x) => { @ ; return a }, 0)',
  swon: 'switch (xs.every((x, i) => { @ ; return x })) { case 1: o = 1 }',
  forofon: 'for (const x of xs.some((x, i) => { @ ; return x })) { break }',
  push: 'xs.push(...xs.map((x, i) => { @ ; return x }))',
  max: 'o = Math.max(...xs.map((x, i) => { @ ; return x }))',
  key: 'o = { [xs.some((x, i) => { @ ; return x })]: 1 }',
  or: 'o = o || xs.some((x, i) => { @ ; return x })',
  cond: 'o = o ? xs.map((x, i) => { @ ; return x }) : 1',
  arg: 'g(1, xs.every((x, i) => { @ ; return x }))',
  whiletest: 'while (xs.some((x) => { @ ; return x })) { o = 1 }',
  thr: 'throw new Error(xs.map((x, i) => { @ ; return x }))',
}
/** One thing again and again, to a length. */
const LONG: Record<string, (n: number) => string> = {
  calls: (n) => f(`o = [${up(n, () => 'g(),')}]`),
  'calls and reads': (n) => f(`o = [${up(n, () => 'xs.a, o, g(1),')}]`),
  'pure callbacks and reads': (n) =>
    f(`o = [${up(n, () => 'xs.a, xs.map((x) => x),')}]`),
  'object of calls': (n) => f(`o = { ${up(n, (i) => `a${i}: g(1),`)} }`),
  'sum of calls': (n) => f(`o = ${up(n, () => 'g(1) + ')} 1`),
  'sum of callbacks': (n) => f(`o = ${up(n, () => 'xs.map((x) => x) + ')} 1`),
  sum: (n) => f(`o = ${up(n, () => 'o + ')} 1`),
  chain: (n) => f(`o = o${up(n, () => '.a')}`),
  'map chain': (n) => f(`o = xs${up(n, () => '.map((x, i) => x)')}`),
  'or chain': (n) => f(`o = ${up(n, () => 'g(1) || ')} 1`),
  'cond chain': (n) => f(`o = ${up(n, () => 'o ? g(1) : ')} 1`),
  'cond statement': (n) => f(`${up(n, () => 'o ? g(1) : ')} g(2)`),
  'else if': (n) => f(`${up(n, () => 'if (o) { o = 1 } else ')} { o = 1 }`),
  template: (n) => f(`o = \`${up(n, () => '${g(1)}')}\``),
  args: (n) => f(`g(${up(n, () => 'g(1),')} 1)`),
  'args, atom': (n) => f(`o = Math.max(${up(n, () => 'g(1),')} 1)`),
  lets: (n) => f(up(n, (i) => `let v${i} = g(1);`)),
  assigns: (n) => f(up(n, () => `o = g(1);`)),
  'op assigns': (n) => f(up(n, () => `o += g(o);`)),
  continues: (n) =>
    f(`for (const x of xs) { ${up(n, () => 'if (x) continue; ')} }`),
  'continues, names': (n) =>
    f(
      `for (const x of xs) { ${up(
        n,
        (i) => `if (x) { const a${i} = 1; o = a${i}; continue } `
      )} }`
    ),
  'breaks sometimes': (n) =>
    f(`for (const x of xs) { ${up(n, () => 'if (x) { if (o) break } ')} }`),
  'else if continue': (n) =>
    f(
      `for (const x of xs) { ${up(
        n,
        () => 'if (x) { continue } else '
      )} { o = 1 } o = 2 }`
    ),
  'else if sometimes, names': (n) =>
    f(
      `for (const x of xs) { ${up(
        n,
        (i) => `if (x) { const a${i} = 1 } else `
      )} { continue } o = 2 }`
    ),
  cases: (n) =>
    f(`switch (o) { ${up(n, (i) => `case ${i}: o = 1; break; `)} }`),
  labels: (n) => f(`switch (o) { ${up(n, (i) => `case ${i}: `)} o = 1 }`),
  loops: (n) =>
    f(up(n, () => 'for (const { a } of xs) { if (a) break; o = a }')),
  pattern: (n) => f(`const { ${up(n, (i) => `a${i} = g(1),`)} } = o`),
  'pattern list': (n) => f(`const [${up(n, (i) => `a${i},`)}] = o`),
  'pattern reads': (n) =>
    f(
      `o = xs.map(({ ${up(n / 2, (i) => `a${i},`)} }) => [${up(
        n / 2,
        (i) => `a${i},`
      )}])`
    ),
  constants: (n) => `${up(n, (i) => `const A${i} = [1]\n`)}${f('')}`,
  'constants of constants': (n) =>
    `const A0 = 1\n${up(
      n,
      (i) => `const A${i + 1} = A${i} + 1\n`
    )}function f() { return { o: A${1} } }`,
  'constants, functions': (n) =>
    `${up(n / 2, (i) => `const A${i} = 1\n`)}${up(
      n / 2,
      (i) => `function f${i}() { return A${i} }\n`
    )}${f('')}`,
  functions: (n) =>
    `${up(n, (i) => `function f${i}() { return 1 }\n`)}${f('')}`,
  'functions calling': (n) =>
    `function f0() { return 1 }\n${up(
      n,
      (i) => `function f${i + 1}() { return f${i}() }\n`
    )}function f() { return { o: f9() } }`,
  union: (n) =>
    `type U = ${up(n / 2, (i) => `'a${i}' | `)} 'z'\ntype O = { ${up(
      n / 2,
      (i) => `a${i}: U,`
    )} }\nfunction f(o: O) { return { o: 1 } }`,
  'union results': (n) =>
    `type U = ${up(n / 2, (i) => `'a${i}' | `)} 'z'\n${up(
      n / 2,
      (i) => `function f${i}(): U { return 'z' }\n`
    )}function f() { return { o: ${`f0()`} } }`,
  types: (n) =>
    `${up(
      n,
      (i) => `type T${i} = { a: string }\n`
    )}function f(o: T1) { return { o: 1 } }`,
  'type of types': (n) =>
    `type T0 = { a: string }\n${up(
      n,
      (i) => `type T${i + 1} = { a: T${i} }\n`
    )}function f(o: T9) { return { o: 1 } }`,
  members: (n) =>
    `interface A { ${up(
      n,
      (i) => `a${i}: string\n`
    )} }\nfunction f(o: A) { return { o: 1 } }`,
  extends: (n) =>
    `interface A0 { a: string }\n${up(
      n,
      (i) => `interface A${i + 1} extends A${i} { b${i}: string }\n`
    )}function f(o: A${Math.floor(n / 60)}) { return { o: 1 } }`,
  tries: (n) => f(up(n, () => 'try { g(1) } catch (e) { o = e.message }')),
  'big helper given errors': (n) =>
    `function h(e: any) { ${up(n / 2, () => 'g(1);')} return e }\n${f(
      `try { g(1) } catch (e) { ${up(n / 2, () => 'h(e);')} }`
    )}`,
  strings: (n) => f(`o = '${'x'.repeat(n)}'`),
  'one name': (n) => f(`const ${'x'.repeat(n)} = 1`),
  'names used': (n) =>
    f(`const ${'x'.repeat(n / 2)} = 1; ${up(n / 2, () => 'o = o.a;')}`),
  comments: (n) => f(up(n, () => '/* a */')),
  'many reads of locals': (n) =>
    f(up(n / 2, (i) => `let v${i} = 1;`) + up(n / 2, (i) => `o = v${i};`)),
  'nested blocks reads': (n) => f(up(n, (i) => `{ let v${i} = 1; o = v${i} }`)),
  computed: (n) => f(`o = { ${up(n, () => '[o]: 1,')} }`),
  spreads: (n) => f(`o = { ${up(n, () => '...o,')} }`),
  'spread calls': (n) => f(`o = [${up(n, () => '...g(1),')}]`),
  regex: (n) => f(`o = [${up(n, () => '/a/,')}]`),
}

/** How often each node is looked at. More than the limit is `Infinity`; a source that isn't AJS, 0. */
const looksAt = (source: string): number => {
  let parsed
  try {
    parsed = parse(source)
  } catch {
    return 0
  }
  const shared = constantsOf(parsed.ast)
  const { entry, helpers } = extractFunctions(
    parsed.ast,
    undefined,
    shared.statements
  )
  try {
    return lower([...helpers.values(), entry], shared.constants)
  } catch (e) {
    if (e instanceof RangeError) return Infinity
    throw e
  }
}

describe('each node is lowered once, whatever it stands in', () => {
  // The most is 30. Where a form was lowered again by the one around it, each level multiplied the last.
  for (const [name, form] of Object.entries(HOLDERS))
    it(`${name}, in and around every form`, () => {
      const over: string[] = []
      for (const [other, second] of Object.entries(HOLDERS))
        for (const depth of [8, 14, 24]) {
          const looks = looksAt(f(nest([form, second], depth, 'o = g(1)')))
          if (looks > 40) over.push(`${other}, ${depth} deep: ${looks}`)
        }
      expect(over).toEqual([])
    })
})

const SIZE = 16_000
/** Microseconds for a character. The most is under 4; the quadratic ones were 15 to 60 at this size. */
const CEILING = 10
const SOURCES = Object.entries(LONG).map(([name, make]) => [name, make(SIZE)])

describe('the time is in proportion to the source', () => {
  it(`Bun${PACE_TAG}`, () => {
    const over: string[] = []
    for (const [name, source] of SOURCES) {
      let ms = Infinity
      for (let i = 0; i < 4; i++) {
        const t = performance.now()
        try {
          transpile(source)
        } catch (e: any) {
          // refused is fine; run out of stack is not
          expect([name, typeof e.bareMessage]).toEqual([name, 'string'])
        }
        ms = Math.min(ms, performance.now() - t)
      }
      const pace = (ms * 1000) / source.length
      if (!withinPace(pace, CEILING)) over.push(`${name}: ${pace.toFixed(1)}`)
    }
    expect(over).toEqual([])
  }, 60_000)

  const dist = join(import.meta.dir, '../../dist/index.js')
  it.skipIf(!existsSync(dist))(
    `Node${PACE_TAG}`,
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'compile-cost-'))
      try {
        const sources = join(dir, 'sources.json')
        const script = join(dir, 'run.mjs')
        writeFileSync(sources, JSON.stringify(SOURCES))
        writeFileSync(
          script,
          `import { readFileSync } from 'fs'
import { transpile } from ${JSON.stringify(dist)}
const out = []
for (const [name, source] of JSON.parse(readFileSync(${JSON.stringify(
            sources
          )}, 'utf8'))) {
  let ms = Infinity, wrong
  for (let i = 0; i < 4; i++) {
    const t = performance.now()
    try { transpile(source) } catch (e) { if (typeof e.bareMessage !== 'string') wrong = String(e) }
    ms = Math.min(ms, performance.now() - t)
  }
  out.push([name, (ms * 1000) / source.length, wrong])
}
console.log(JSON.stringify(out))`
        )
        const ran = Bun.spawnSync(['node', script])
        expect(ran.stderr.toString()).toBe('')
        const rows: Array<[string, number, string?]> = JSON.parse(
          ran.stdout.toString()
        )
        expect(rows.length).toBe(SOURCES.length)
        expect(rows.filter(([, , wrong]) => wrong)).toEqual([])
        expect(rows.filter(([, pace]) => !withinPace(pace, CEILING))).toEqual(
          []
        )
      } finally {
        rmSync(dir, { recursive: true })
      }
    },
    60_000
  )
})
