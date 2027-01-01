/**
 * The README's programs run, and print what it says they print.
 *
 * Each ` ```js ` fence is run with its imports pointed at the source, and `// result: …` is what it claims.
 * The language page's programs compile.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as all from './index'
import * as vm from './vm/ast'

const text = readFileSync(join(import.meta.dir, '..', 'README.md'), 'utf8')
const fences = [...text.matchAll(/^```js\n([\s\S]*?)^```$/gm)].map((m) => m[1])
const run = (code: string, more: Record<string, unknown>, returns: string) => {
  const scope: Record<string, unknown> = { ...all, ...more }
  const body = code.replace(/^import .*$/gm, '')
  return new Function(
    ...Object.keys(scope),
    `return (async () => { ${body}\nreturn { ${returns} } })()`
  )(...Object.values(scope))
}

describe('the README', () => {
  it('apparatus: three programs, importing what exists', () => {
    expect(fences.length).toBe(3)
    const imported = fences.flatMap((f) =>
      [...f.matchAll(/import \{ (.*?) \} from 'tosijs-vm(\/ast)?'/g)].flatMap(
        (m) => m[1].split(', ').map((name) => [name, m[2] ? vm : all] as const)
      )
    )
    expect(imported.length).toBe(5)
    for (const [name, from] of imported) expect(name in from).toBe(true)
  })

  for (const [i, which] of ['Eval', 'transpile and run'].entries())
    it(`${which} gives the result it states`, async () => {
      const said = fences[i].match(/\/\/ result: (.*)/)![1]
      const r = await run(fences[i], {}, 'result')
      expect(r.result).toEqual(new Function(`return (${said})`)())
    })

  it("the third's atom is callable from a program", async () => {
    const { vm: built } = await run(
      fences[2],
      { priceOf: async (sku: string) => sku.length },
      'vm'
    )
    const { ast } = all.transpile(
      `function f() { const r = lookup({ sku: 'abc' })\n return { p: r.price } }`,
      { atoms: built.atoms }
    )
    expect((await built.run(ast, {})).result).toEqual({ p: 3 })
  })
})

describe('docs/ajs.md', () => {
  const page = readFileSync(join(import.meta.dir, '../docs/ajs.md'), 'utf8')
  const programs = [...page.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map(
    (m) => m[1]
  )
  const { atoms } = new vm.AgentVM({}, { coreAtoms: 'all' })
  it('its programs compile', () => {
    expect(programs.length).toBeGreaterThan(2)
    for (const program of programs)
      expect(() => all.transpile(program, { atoms })).not.toThrow()
  })
  it('llms.txt: what it says a program lacks is refused, and what it can do compiles', () => {
    const text = readFileSync(join(import.meta.dir, '../llms.txt'), 'utf8')
    const lacks = /^- In a program: (.*)$/m
      .exec(text)![1]
      .split(/,(?! [^(]*\))\s*/)
    const refused: Record<string, string> = {
      "no `await` (a host's call waits by itself)": 'const r = await g()',
      'no regular expressions': 'const r = /a/.test("a")',
      'no `Map`': 'const r = new Map()',
      'no classes': 'class A {}',
      'no function inside a function': 'function g() {}',
    }
    expect(lacks).toEqual(Object.keys(refused))
    for (const body of Object.values(refused))
      expect(() =>
        all.transpile(`function f() { ${body}\n return {} }`)
      ).toThrow()
  })
  it('its library example gives the answer it shows', async () => {
    const shown = page.match(
      /```js\nimport \{ Eval \}.*\n([\s\S]*?)\}\) \/\/ (.*)\n```/
    )!
    const body = shown[1].replace('const { result } =', 'return')
    const made = new Function('Eval', `return (async () => {${body}})})()`)
    expect((await made(all.Eval)).result).toBe(Number(shown[2]))
  })
  it('every type it lists is one, and what it says is refused is', () => {
    const type = (t: string) => () =>
      all.transpile(`function f(x: ${t}) { return { x } }`)
    for (const t of [
      ...['string', 'number', 'boolean', 'null', 'int', 'uint', 'string[]'],
      ...['Array<int>', 'Record<string, int>', "'low' | 'high'"],
      ...['{ a: int } & { b: int }', 'unknown', 'any', 'object', '0 | 1'],
    ])
      expect(type(t)).not.toThrow()
    for (const t of ['0', '[number]', '() => void', 'Date', 'Map<string, int>'])
      expect(type(t)).toThrow()
  })
})
