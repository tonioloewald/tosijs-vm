/**
 * An atom that runs a program, or steps, has no timeout of its own (#3993). `agentRun`, `runCode`,
 * `memoize` and `cache` had an atom's default of one second, so a sub-agent whose own capability
 * waited longer, within the timeout it was given, failed as `'agentRun' timed out`.
 *
 * The run's `timeoutMs` still ends one that hangs, and a host's `timeoutOverrides` still applies.
 */
import { describe, it, expect } from 'bun:test'
import { AgentVM, defineAtom } from './ast'
import { transpile } from '../ajs/core'

const slow = defineAtom(
  'slow',
  { type: 'object', properties: {} },
  undefined,
  async () => void (await new Promise((r) => setTimeout(r, 1_200))),
  { effects: 'io', timeoutMs: 5_000 }
)
const vm = new AgentVM({ slow }, { coreAtoms: 'all' })
const SUB = `function s({}) { slow({})\n return { n: 1 } }`
const ok = { op: 'return', value: { n: 1 } }
const steps = [{ op: 'slow' }]
const cases: Record<string, [any, any?, any?]> = {
  agentRun: [
    transpile(`function f({ sub = {} }) {
      return agentRun({ agentId: sub, input: {} }) }`).ast,
    { sub: transpile(SUB).ast },
  ],
  runCode: [
    transpile(`function f({ code = '' }) {
      return runCode({ code, args: {} }) }`).ast,
    { code: SUB },
    { code: { transpile: (source: string) => transpile(source).ast } },
  ],
  memoize: [
    { op: 'seq', steps: [{ op: 'memoize', key: 'k', steps, result: 'm' }, ok] },
  ],
  cache: [
    { op: 'seq', steps: [{ op: 'cache', key: 'k', steps, result: 'm' }, ok] },
  ],
}

describe('an atom that runs a program', () => {
  for (const [name, [ast, args = {}, capabilities = {}]] of Object.entries(
    cases
  )) {
    it.concurrent(`${name} waits as long as what it runs`, async () => {
      const { result, error } = await vm.run(ast, args, { capabilities })
      expect(error).toBeUndefined()
      expect(result).toEqual({ n: 1 })
    })
    it.concurrent(`${name} is still ended by the run's timeout`, async () => {
      const started = performance.now()
      const { error } = await vm.run(ast, args, {
        capabilities,
        timeoutMs: 100,
      })
      expect(error?.message).toMatch(/timeout after 100ms/i)
      expect(performance.now() - started).toBeLessThan(1_000)
    })
    it.concurrent(`${name} takes a host's own timeout`, async () => {
      const { error } = await vm.run(ast, args, {
        capabilities,
        timeoutOverrides: { [name]: 100 },
      })
      expect(error?.message).toBe(`Atom '${name}' timed out`)
    })
  }
})
