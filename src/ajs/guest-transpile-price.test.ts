/**
 * A program that has another compiled pays for compiling (0.14.4 security review L2): `transpileCode` and
 * `runCode` charged a source per character at the string rate, 0.8 fuel for 8 KB.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from './core'
import { AgentVM } from '../vm/ast'

describe('a guest transpile is priced as transpiling', () => {
  it('transpileCode charges 0.05 fuel a character of source', async () => {
    const code = { transpile: (s: string) => transpile(s).ast }
    const fuel = async (body: string) =>
      (
        await new AgentVM({}, { coreAtoms: 'all' }).run(
          transpile(`function f() {
  const src = 'function g() { return { a: 1 } }' + ' '.repeat(4000)
  ${body}
  return { ok: 1 }
}`).ast,
          {},
          { fuel: 10_000, capabilities: { code } }
        )
      ).fuelUsed
    const extra =
      (await fuel('const a = transpileCode({ code: src })')) - (await fuel(''))
    expect(extra).toBeGreaterThanOrEqual(4000 * 0.05)
  })
})
