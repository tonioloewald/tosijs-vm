/**
 * A VALUE NOTHING HOLDS, WHILE A STEP MOVES IT.
 *
 * `nums.unshift(l.pop())` takes a list out of one and puts it in another, and in between only the step
 * has it. The step charges for what it inserts, and for what that makes beside it: room at the front of
 * the list, the names an object gains, an entry in a Set's index. Made as two charges, the second could
 * cross the ceiling and measure, and the value, in nobody's hands, was forgotten: a run then held it
 * and as much again (3.5 times `maxHeapBytes`).
 *
 * The window is as wide as the second charge, so each row slides a list's length through the end of what
 * fits. Then it fills another until it is stopped, and all that was pushed must fit, at 8 bytes each.
 * It also reads the source: a charge that names nothing pending is listed, with who holds the value.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { transpile } from '../ajs/core'
import { AgentVM, defineAtom } from './ast'

/** The step, where the list is before it, and how finely to slide past the window. */
const MOVES: Record<
  string,
  { step: string; at?: string; by: number; limit?: number; gains?: number }
> = {
  push: { step: 'nums.push(l.pop())', by: 200 },
  unshift: { step: 'nums.unshift(l.pop())', by: 200 },
  splice: { step: 'nums.splice(0, 0, l.pop())', by: 200 },
  'Object.assign to an object': {
    step: 'Object.assign(t, l.pop())',
    at: '{ v: [] }',
    by: 20,
  },
  'Object.assign to a list': {
    step: "Object.assign(nums, Object.fromEntries([['1100', l.pop()]]))",
    by: 40,
    // (an index of 1,100 is priced as the long table it makes)
    limit: 1 << 18,
  },
  // it moves nothing, but the names `t` gains must outlast the step that charged for them
  'Object.assign of many names': {
    step: 'Object.assign(t, many)',
    by: 200,
    limit: 1 << 17,
    gains: 300,
  },
  'Set.add': { step: 'set.add(l.pop())', by: 5 },
}

describe('a value a step moves still counts', () => {
  for (const [
    name,
    { step, at = '[]', by, limit = 1 << 16, gains = 0 },
  ] of Object.entries(MOVES))
    it(name, async () => {
      // (`many` and what `t` gained of it, at 88 bytes a name)
      const most = (limit - 2 * gains * 88) / 8
      const many = Object.fromEntries(
        Array.from({ length: gains }, (_, i) => ['g' + i, 1])
      )
      let pushed = 0
      const tick = defineAtom(
        'tick',
        { type: 'object', properties: { i: { type: 'number' } } },
        undefined,
        async ({ i }: any) => void (pushed = i),
        { cost: 0 }
      )
      const vm = new AgentVM({ tick })
      const list = at === '[]' ? 'l[0]' : 'l[0].v'
      const { ast } = transpile(
        `function f({ n, nums, t, many }) {
  const set = Set([])
  const l = [${at}]
  let i = 0
  while (i < n) { ${list}.push(i)\n i = i + 1 }
  tick({ i })
  ${step}
  const rest = []
  while (true) { rest.push(i)\n i = i + 1\n tick({ i }) }
}`,
        { atoms: vm.atoms as any }
      ) as any
      ast.inputSchema = undefined
      const nums = Array.from({ length: 1_000 }, (_, i) => i)
      const t = Object.fromEntries(
        Array.from({ length: 16 }, (_, i) => ['k' + i, 1])
      )
      const run = async (n: number) => {
        pushed = 0
        const r = await vm.run(
          ast,
          { n, nums, t, many },
          { fuel: 1e6, maxHeapBytes: limit }
        )
        expect(r.error?.message).toStartWith('Heap limit exceeded')
        return pushed
      }
      // the longest that can be moved, by halving
      let fits = 0
      let not = most
      while (not - fits > 1) {
        const n = (fits + not) >> 1
        if ((await run(n)) > n) fits = n
        else not = n
      }
      expect(fits).toBeGreaterThan(most / 4)
      const held: number[] = []
      for (let k = 0; k < 24; k++) held.push(await run(fits - k * by))
      expect(Math.max(...held)).toBeLessThanOrEqual(most)
    })
})

/** `function › what it charges for`: why no value is in nobody's hands there. */
const NOTHING_PENDING: Record<string, string> = {
  'chargeResultSlot › SLOT_BYTES, op, []':
    'a slot of a list that is a root; the value in it is charged by its own walk',
  'trackHeapWrite › SLOT_BYTES, op, []': 'written already: the scope holds it',
  'trackHeapWrite › bytes, op, []': 'written already: the scope holds it',
  'setStateVar › propertyBytes(key) + scopeNameBytes(key), op, []':
    'written already: the scope holds it',
}

it('every charge that names nothing pending is listed', () => {
  const lines = readFileSync(join(import.meta.dir, 'runtime.ts'), 'utf8').split(
    '\n'
  )
  const found: string[] = []
  let inside = ''
  for (const line of lines) {
    inside = /^(?:export )?(?:async )?function (\w+)/.exec(line)?.[1] ?? inside
    const charge = /chargeHeap\(ctx, (.*\[\])/.exec(line)
    if (charge) found.push(`${inside} › ${charge[1]}`)
  }
  expect(found.sort()).toEqual(Object.keys(NOTHING_PENDING).sort())
})
