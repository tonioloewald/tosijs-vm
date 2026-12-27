/**
 * The README's programs run, and print what it says they print.
 *
 * Each ` ```js ` fence is run with its imports pointed at the source. `// name: value` lines after
 * the first are what it claims.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as vm from './vm/ast'
import { transpile } from './ajs/core'

const text = readFileSync(join(import.meta.dir, '..', 'README.md'), 'utf8')
const fences = [...text.matchAll(/^```js\n([\s\S]*?)^```$/gm)].map((m) => m[1])
const run = (code: string, more: Record<string, unknown>, returns: string) => {
  const scope: Record<string, unknown> = { ...vm, transpile, ...more }
  const body = code.replace(/^import .*$/gm, '')
  return new Function(
    ...Object.keys(scope),
    `return (async () => { ${body}\nreturn { ${returns} } })()`
  )(...Object.values(scope))
}

describe('the README', () => {
  it('apparatus: two programs, importing what exists', () => {
    expect(fences.length).toBe(2)
    const names = fences.flatMap((f) =>
      [...f.matchAll(/import \{ (.*?) \} from 'tosijs-vm\/ast'/g)].flatMap(
        (m) => m[1].split(', ')
      )
    )
    expect(names).toEqual(['AgentVM', 'AgentVM', 'defineAtom'])
    for (const name of names) expect(name in vm).toBe(true)
  })

  it('the first gives the result it states', async () => {
    const said = fences[0].match(/\/\/ result: (.*)/)![1]
    const r = await run(fences[0], {}, 'result, error, fuelUsed')
    expect(r.error).toBeUndefined()
    expect(r.result).toEqual(new Function(`return (${said})`)())
    expect(r.fuelUsed).toBeLessThan(100)
  })

  it("the second's atom is callable from a program", async () => {
    const { vm: built } = await run(
      fences[1],
      { priceOf: async (sku: string) => sku.length },
      'vm'
    )
    const { ast } = transpile(
      `function f() { const r = lookup({ sku: 'abc' })\n return { p: r.price } }`,
      { atoms: built.atoms }
    )
    expect((await built.run(ast, {})).result).toEqual({ p: 3 })
  })
})
