/**
 * THE ESTIMATE IS NEVER BELOW WHAT A MEASUREMENT WOULD FIND.
 *
 * `maxHeapBytes` is held by an estimate that only grows, and measured only when it reaches the limit. So
 * a place that keeps a value and charges it wrong is found by nobody until a program has held many times
 * the limit: six reviews in a row each found another (the default store, a traced message, an error's
 * text). This asks the VM itself, at every place crossed with every awkward value, and for every method
 * that changes a list in place: from one turn of a loop to another, did the estimate grow by at least as
 * much as a measurement did?
 *
 * The last test is of the backstop for the next such place: `measureIfDue`.
 *
 * It can't see a place no root reaches (`held-values.test.ts`), or a price that is wrong in both
 * (`engine-bytes.test.ts`). A new place to keep a value belongs in KEEPERS.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from '../ajs/core'
import { AgentVM, defineAtom } from './ast'
import { heapReading, methodBudgets } from './runtime'

const LONGER = 'a longer text'
/** Each a new one every turn. */
const VALUES: Record<string, string> = {
  'an empty object': '{}',
  'empty objects': '[{}, {}, {}, {}, {}, {}, {}, {}]',
  'empty lists': '[[], [], [], [], [], [], [], []]',
  'a number-like name': "{ '1000': i }",
  'number-like names': "[{ '1000': i }, { '1000': i }, { '2000': i }]",
  'short texts': "['a' + (i % 10), 'b' + (i % 10), 'c' + (i % 10)]",
  'a long text': "('text' + i).repeat(50)",
  [LONGER]: "('text' + i).repeat(1000)",
  fractions: '[i + 0.5, i + 0.25, i + 0.75]',
  'a fraction': 'i + 0.5',
  'whole numbers': '[i, i, i, i, i, i]',
  'new names': "Object.fromEntries([['k' + i, 1], ['l' + i, 2]])",
  'many names': `{ ${Array.from({ length: 20 }, (_, j) => `n${j}: i`).join(
    ', '
  )} }`,
  'a list with gaps': "Object.assign([], { '90': i })",
  'a Set': 'Set([i, i + 1, i + 0.5])',
  'a Date': 'Date(i * 1000)',
  'one object many times': '[many, many, many, many]',
}

/** Where a run keeps `V`. Some are `traced`, and some take text only. */
const KEEPERS: Record<string, string> = {
  'a push': 'all.push(V)',
  'a push of a name': 'const o = V\n all.push(o)',
  'the version 1 push': 'const o = V\n push({ list: all, item: o })',
  'an unshift': 'all.unshift(V)',
  'a splice': 'all.splice(0, 0, V)',
  'an assign': "Object.assign(kept, Object.fromEntries([['h' + i, V]]))",
  'a Set': 'set.add(V)',
  'a chain of objects': 'chain = { next: chain, v: V }',
  'a spread': 'chain = { ...{ next: chain, v: V } }',
  'a concat': 'all = all.concat([V])',
  'the store': "storeSet({ key: 'k' + i, value: V })",
  'the store, by a name': "const o = V\n storeSet({ key: 'k' + i, value: o })",
  'console.warn': 'consoleWarn({ message: V })',
  'traced: console.log': 'consoleLog({ message: V })',
  'traced: console.warn': 'consoleWarn({ message: V })',
  'traced: a name': 'const o = V',
  'traced: a push': 'all.push(V)',
  'traced: an error that is caught':
    'try { Error(JSON.stringify(V)) } catch (e) { i = i + 0 }',
  'traced: an error that another replaces':
    "try { try { const z = [Error(JSON.stringify(V))] } finally { Error('b') } } catch (e) { i = i + 0 }",
}

/** What a method that changes a list in place is given, and the lists it is given to. */
const CHANGES: Record<string, string> = {
  push: "o.push('a', 0.5)",
  pop: 'o.pop()',
  shift: 'o.shift()',
  unshift: "o.unshift('a', 0.5)",
  splice: "o.splice(1, 1, 'a', 0.5, {})",
  reverse: 'o.reverse()',
  sort: 'o.sort()',
  fill: 'o.fill(0.5)',
  copyWithin: 'o.copyWithin(0, 5)',
  assign: "Object.assign(o, { '1': 'text', '40': 0.5 })",
}
const LISTS: Record<string, string> = {
  numbers: 'nums.slice(0, 30)',
  gaps: "Object.assign([], { '30': 1 })",
  nulls: 'nulls.slice(0)',
  'many gaps': 'gaps.slice(0)',
  'nulls, then fractions': 'mixed.slice(0)',
}

const FROM = 8
const TO = 40

/** The loop most rows run in, `BODY` in it. */
const LOOP = `function f({ nums, many, nulls, mixed }) {
  let all = []
  let chain = null
  const kept = {}
  const set = Set([])
  const gaps = Object.assign([], { '999': 1 })
  let i = 0
  while (i <= ${TO}) {
    BODY
    LOOK
    i = i + 1
  }
  return { n: 1 }
}`
/** Programs of another shape, where nothing gives `V` a name. A step that binds `made` is `made` below. */
const PROGRAMS: Record<string, string> = {
  "a map's return": `function f({ many }) {
  let i = 0
  const all = Array.from({ length: ${TO + 1} }).map((x) => {
    LOOK
    i = i + 1
    return V
  })
  return { n: 1 }
}`,
  'a return that waits for its finally': `function hold(i, many) {
  if (i > ${TO}) { return 0 }
  try { return V } finally {
    LOOK
    const r = hold(i + 1, many)
  }
}
function f({ many }) {
  const r = hold(0, many)
  return { n: 1 }
}`,
  'an error that waits for its finally': `function hold(i, many) {
  if (i > ${TO}) { return 0 }
  try { Error(JSON.stringify(V)) } finally {
    LOOK
    const r = hold(i + 1, many)
  }
  return 0
}
function f({ many }) {
  try { const r = hold(0, many) } catch (e) { return { n: 0 } }
  return { n: 1 }
}`,
  memoize: LOOP.replace('BODY', 'if (true) { const made = V }'),
  cache: LOOP.replace('BODY', 'if (true) { const made = V }'),
}

/** `const made = V`, as the version 1 step that keeps what its steps return, under a name of its own. */
function keptBy(op: string, node: any): void {
  if (!node || typeof node !== 'object') return
  if (node.key === 'made' && node.op) {
    const { value } = node
    for (const k of Object.keys(node)) delete node[k]
    Object.assign(node, {
      op,
      key: {
        $expr: 'binary',
        op: '+',
        left: { $expr: 'literal', value: 'k' },
        right: { $expr: 'ident', name: 'i' },
      },
      steps: [{ op: 'return', value }],
    })
    return
  }
  for (const k of Object.keys(node)) keptBy(op, node[k])
}
async function growth(source: string, traced: boolean, op?: string) {
  const at: Record<number, { estimate: number; live: number }> = {}
  const look = defineAtom(
    'look',
    undefined,
    undefined,
    async ({ i }: any, ctx: any) => void (at[i] = heapReading(ctx)),
    { effects: 'vm', cost: 0 } as any
  )
  const vm = new AgentVM({ look }, { coreAtoms: 'all' })
  const { ast } = transpile(
    source.replace('LOOK', `if (i === ${FROM} || i === ${TO}) look({ i })`),
    { atoms: vm.atoms as any }
  ) as any
  if (op === 'memoize' || op === 'cache') keptBy(op, ast)
  ast.inputSchema = undefined
  const nums = Array.from({ length: 60 }, (_, i) => i)
  const nulls = nums.map(() => null)
  const mixed = [...nulls, ...nums.map((i) => i + 0.5)]
  const many = Object.fromEntries(nums.map((i) => ['m' + i, i]))
  const r = await vm.run(
    ast,
    { nums, many, nulls, mixed },
    // (a message that is cut is one text, which a trace's entry names twice)
    { fuel: 1e7, trace: traced, maxConsoleLength: 100_000 }
  )
  expect(r.error?.message).toBeUndefined()
  return {
    estimate: at[TO].estimate - at[FROM].estimate,
    live: at[TO].live - at[FROM].live,
  }
}

describe('the estimate grows by what a run keeps', () => {
  for (const [place, keep] of Object.entries(KEEPERS))
    it(place, async () => {
      const short: string[] = []
      for (const [what, value] of Object.entries(VALUES)) {
        // a measurement counts a text at each place it is found, and a trace shows what a name was
        // given twice: one text, counted once by the estimate, which is right
        if (
          what === LONGER &&
          place.startsWith('traced') &&
          !/error/.test(place)
        )
          continue
        const { estimate, live } = await growth(
          LOOP.replace('BODY', keep.replace('V', value)),
          place.startsWith('traced')
        )
        // apparatus: something was kept
        expect(live).toBeGreaterThan(0)
        if (estimate < live)
          short.push(`${what}: ${(live / estimate).toFixed(1)} times`)
      }
      expect(short).toEqual([])
    })
})

it("a trace's own copy of an error's text is counted beside the one that was caught", async () => {
  const source = LOOP.replace(
    'BODY',
    "try { const z = [Error(('e' + i).repeat(4000))] } catch (e) { i = i + 0 }"
  )
  const plain = await growth(source, false)
  const traced = await growth(source, true)
  // 8,000 characters or more, each turn
  expect(traced.estimate - plain.estimate).toBeGreaterThan(
    2 * 8000 * (TO - FROM)
  )
})

describe('and by what a program keeps that has no name for it', () => {
  for (const [place, source] of Object.entries(PROGRAMS))
    it(place, async () => {
      const short: string[] = []
      for (const [what, value] of Object.entries(VALUES)) {
        const { estimate, live } = await growth(
          source.replace('V', value),
          false,
          place
        )
        expect(live).toBeGreaterThan(0)
        // (what the VM holds it in, a call: that is part of what a running step is charged, in flight)
        const inCalls = /waits/.test(place) ? 600 * (TO - FROM) : 0
        if (estimate + inCalls < live)
          short.push(`${what}: ${(live / estimate).toFixed(1)} times`)
      }
      expect(short).toEqual([])
    })
})

describe('the estimate grows by what a change adds to a list already kept', () => {
  it('every method that changes one is here', () => {
    expect(
      methodBudgets
        .mutating()
        .filter((m) => !(m in CHANGES) && !SETS.includes(m))
    ).toEqual([])
  })
  for (const [method, change] of Object.entries(CHANGES))
    it(method, async () => {
      const short: string[] = []
      for (const [what, list] of Object.entries(LISTS)) {
        const { estimate, live } = await growth(
          LOOP.replace('BODY', `const o = ${list}\n all.push(o)\n ${change}`),
          false
        )
        if (estimate < live)
          short.push(`${what}: ${(live / estimate).toFixed(2)} times`)
      }
      expect(short).toEqual([])
    })
})
const SETS = ['add', 'remove', 'clear']

it('a place that charges nothing hides about a quarter of the ceiling, not many of them', async () => {
  const LIMIT = 1 << 20
  let kept = 0
  const hoard = defineAtom(
    'hoard',
    undefined,
    undefined,
    async ({ value }: any, ctx: any) => {
      ctx.memo.set(kept, value) // a root, and no charge
      kept += value.length * 2
    },
    { effects: 'vm', cost: 0 } as any
  )
  const vm = new AgentVM({ hoard }, { coreAtoms: 'all' })
  const { ast } = transpile(
    "function f() { let i = 0\n while (true) { hoard({ value: ('a' + i).repeat(1000) })\n i = i + 1 } }",
    { atoms: vm.atoms as any }
  ) as any
  const r = await vm.run(ast, {}, { fuel: 1e5, maxHeapBytes: LIMIT })
  expect(r.error?.message).toMatch(/^Heap limit exceeded/)
  expect(kept).toBeGreaterThan(LIMIT / 2)
  expect(kept).toBeLessThan(LIMIT * 1.6)
})
