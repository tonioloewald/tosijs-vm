/**
 * An atom called inside an expression is compiled as a step before it (#3984).
 *
 * The VM has no atom calls in expressions. `return { id: uuid() }` transpiled, then failed at run time; then
 * it was refused, with the remedy. Now the compiler does what the remedy said (`lower.ts`). `Error` and
 * `filter` share an atom's name and are legitimate in an expression, so they stay.
 */
import { describe, it, expect } from 'bun:test'
import { s } from 'tosijs-schema'
import { transpile } from './core'
import { AgentVM } from '../vm/ast'
import { defineAtom } from '../vm/runtime'
import { systemClock, systemRandom } from '../vm/system-sources'

describe('an atom inside an expression', () => {
  const lookup = defineAtom(
    'lookup',
    s.object({ key: s.string }),
    s.any,
    async ({ key }) => key.length,
    { effects: 'pure' }
  )
  const atoms = { lookup } as any

  it('runs first, on a variable of its own', async () => {
    const { ast } = transpile(
      `function f({ k = '' }) {
        const n = 1 + lookup({ key: k })
        if (lookup({ key: k }) > 5) { return { n: 0 } }
        return { n, both: [k, lookup({ key: 'abc' })] }
      }`,
      { atoms }
    )
    const { result } = await new AgentVM(atoms).run(ast, { k: 'ab' })
    expect(result).toEqual({ n: 3, both: ['ab', 3] })
  })

  it('is refused where it would run again and again, with the remedy', () => {
    expect(() =>
      transpile(
        `function f({ k = '' }) { while (lookup({ key: k }) > 1) { k = '' } return {} }`,
        { atoms }
      )
    ).toThrow(/lookup.*while test.*const/s)
  })

  it('a core atom, on a variable the author wrote', async () => {
    const { ast } = transpile(`function f({}) {
  const id = uuid({})
  return { ok: typeof id == 'string' }
}`)
    // uuid reads the granted random source (#4091)
    const r = await new AgentVM({}, { coreAtoms: 'all' }).run(
      ast,
      {},
      {
        fuel: 100,
        capabilities: { clock: systemClock, random: systemRandom },
      }
    )
    expect(r.error).toBeUndefined()
    expect(r.result).toEqual({ ok: true })
  })

  it('Error() and filter() are still allowed in an expression', () => {
    expect(() =>
      transpile(`function f({ items = [0] }) {
  const evens = filter(items, { type: 'array' })
  return { evens }
}`)
    ).not.toThrow()
  })
})
