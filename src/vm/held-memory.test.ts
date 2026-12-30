/**
 * CALLS INSIDE CALLS HOLD WHAT THE CEILING ALLOWS, whatever the VM keeps for each, asked of the engine.
 *
 * `held-refs.test.ts` asks whether a value is alive that no root reaches. Some things can't be asked about so:
 * a text, a value the ceiling refused before any name had it, what a program takes out of itself. So here each
 * call keeps, or would, a good part of a 4 MB ceiling, forty calls deep, and the innermost asks
 * what is held. It must be under two and a half ceilings; before what is kept was counted, or let go of, each row
 * held from three to eleven on one engine at least.
 *
 * Each runs in a process of its own, on Bun and in a real `node` against `dist/`. Not timed.
 */
import { describe, expect, it } from 'bun:test'
import { transpile } from '../ajs/core'
import { AgentVM, defineAtom } from './ast'
import { DIST } from './read-at-limit.probe'

const TEXT = { type: 'object', properties: { t: { type: 'string' } } } as any
const COUNT = { type: 'object', properties: { i: { type: 'number' } } } as any
const LIMIT = 4 << 20

const listing = new AgentVM(
  {
    fail: defineAtom('fail', TEXT, undefined, async () => 1),
    measure: defineAtom('measure', COUNT, undefined, async () => 1),
  },
  { coreAtoms: 'all' }
)
const compiled = (source: string) => {
  const { ast } = transpile(source, { atoms: listing.atoms as any }) as any
  delete ast.inputSchema
  delete ast.outputSchema
  return ast
}
/** `body` in a function that calls itself. `o.t` is a text of a tenth of the ceiling. */
const inCalls = (body: string) =>
  compiled(`function hold(n, len, o) {
  if (n > 0) { ${body} } else { measure({ i: n }) }
  return 0
}
function f({ n, len }) {
  let said = ''
  const o = { t: '中'.repeat(len / 2) }
  try { const r = hold(n, len, o) } catch (e) { said = e.slice(0, 40) }
  return { said }
}`)
const DEEPER = 'const q = hold(n - 1, len, o)'
const NEW = "('中' + n).repeat(len / 2)"
/** (Half of that, as a list.) */
const LIST = 'Array.from({ length: len / 4 }).fill(n)'

/** How an atom of the host's may fail with the text it was given, as source. */
const FAILS: Record<string, string> = {
  'quotes it': "throw new Error('no such thing: ' + t)",
  'wraps an error that quotes it':
    "throw new Error('failed', { cause: new Error('no such thing: ' + t) })",
  'has it in a field':
    "throw Object.assign(new Error('failed'), { config: { data: 'no: ' + t } })",
  'only closes over it':
    "const look = () => { if (t.length > 0) throw new Error('no such thing') }\n look()",
}
const REFUSED = `let x = 0
    try { x = [o.t, o.t, o.t, o.t, o.t, o.t, o.t, o.t, ${LIST}, ${LIST}, ${NEW}] } catch (e) { e = 0 }
    ${DEEPER}`
/** A program that takes the step it is in out of itself, and puts a copy there with a text of its own. */
const DETACHED = compiled(`function hold(n, len, box) {
  if (n > 0) {
    const steps = box[0].helpers.hold.steps
    let last = steps.pop()
    let own = steps.pop()
    steps.push(Object.assign({}, own, { pad: ${LIST} }))
    steps.push(last)
    own = 0
    const q = hold(n - 1, len, box)
  } else { measure({ i: n }) }
  return 0
}
function f({ t, n, len, box }) {
  if (t) {
    const b = [t]
    const r = agentRun({ agentId: b[0], input: { t: 0, n, len, box: b } })
  } else { const r = hold(n, len, box) }
  return { said: '' }
}`)

interface Row {
  ast: any
  atom?: string
  args?: object
  trace?: boolean
  deep?: number
}
/**
 * Version 1 blocks, and `seq` in `seq`, are inside each other on ONE scope (the compiler makes a scope for each,
 * so these are hand-built). Each sets `x` to an equal text, made anew.
 */
const equalTexts = (nest: (steps: any[]) => any, between: any[] = []) => {
  const lit = (value: unknown) => ({ $expr: 'literal', value })
  const set = {
    op: 'varSet',
    key: 'x',
    value: {
      $expr: 'methodCall',
      object: lit('中'),
      method: 'repeat',
      arguments: [lit(200_000)],
    },
  }
  let steps: any[] = [{ op: 'measure', i: 1 }]
  for (let i = 0; i < 40; i++) steps = [nest([...between, set, ...steps])]
  return {
    ast: { op: 'seq', steps: [set, ...steps] },
    trace: true,
  }
}
const IN_IF = (then: any[]) => ({
  op: 'if',
  condition: { $expr: 'literal', value: true },
  then,
})
const IN_SEQ = (steps: any[]) => ({ op: 'seq', steps })
const LET_GO = [
  { op: 'varSet', key: 'x', value: { $expr: 'literal', value: 0 } },
]

/**
 * A host's atoms that run two bodies of steps at once on the scope they were given, or wait before they run one
 * (hand-built: the compiler passes no steps to an atom of the host's). `n` calls, one in another.
 */
const LIT = (value: unknown) => ({ $expr: 'literal', value })
const ID = (name: string) => ({ $expr: 'ident', name })
/** Steps, as data: a list by itself is refused there. */
const STEPS = (...steps: any[]) => LIT({ steps })
const NEW_LIST = (part: number) => ({
  $expr: 'methodCall',
  object: ID('Array'),
  method: 'from',
  arguments: [
    {
      $expr: 'object',
      properties: [
        {
          key: 'length',
          value: {
            $expr: 'binary',
            op: '/',
            left: ID('len'),
            right: LIT(part),
          },
        },
      ],
    },
  ],
})
const CALL_AGAIN = {
  op: 'callLocal',
  name: 'hold',
  args: [{ $expr: 'binary', op: '-', left: ID('n'), right: LIT(1) }, ID('len')],
}
const overlapping = (steps: any[]) => ({
  op: 'seq',
  helpers: {
    make: {
      paramNames: ['len'],
      steps: [
        {
          op: 'map',
          items: NEW_LIST(100),
          as: 'x',
          steps: [
            {
              op: 'varSet',
              key: 'result',
              value: { $expr: 'array', elements: [LIT(1)] },
            },
          ],
          result: 'v',
        },
        { op: 'return', value: ID('v') },
      ],
    },
    hold: {
      paramNames: ['n', 'len'],
      steps: [
        {
          op: 'if',
          condition: {
            $expr: 'binary',
            op: '<=',
            left: ID('n'),
            right: LIT(0),
          },
          then: [{ op: 'measure', i: 1 }],
          else: steps,
        },
      ],
    },
  },
  steps: [
    {
      op: 'callLocal',
      name: 'hold',
      args: ['args.n', 'args.len'],
    },
  ],
})

const ROWS: Record<string, Row> = {
  'traced: a name given an equal text, in version 1 blocks': equalTexts(IN_IF),
  'traced: a name given an equal text, in seq': {
    ...equalTexts(IN_SEQ),
    ast: { $ajs: 2, ...equalTexts(IN_SEQ).ast },
  },
  // (this one was refused before, too: a measurement falls while `x` is 0)
  'traced: a name let go of, then given an equal text': equalTexts(
    IN_IF,
    LET_GO
  ),
  'what a step held that is over, among bodies that overlap': {
    ast: overlapping([
      {
        op: 'both',
        a: STEPS({ op: 'wait', i: 1, data: NEW_LIST(2) }),
        b: STEPS({ op: 'wait', i: 4 }),
        then: STEPS(CALL_AGAIN),
      },
    ]),
  },
  'what an atom has that waits before it runs steps, while others end': {
    ast: overlapping([
      // (small lists, which hold more than they count: a list of numbers was refused before, too)
      { op: 'callLocal', name: 'make', args: [ID('len')], result: 'v' },
      {
        op: 'both',
        a: STEPS({ op: 'wait', i: 1 }),
        b: STEPS({
          op: 'later',
          i: 4,
          data: ID('v'),
          steps: STEPS({ op: 'varSet', key: 'v', value: LIT(0) }, CALL_AGAIN),
        }),
        then: STEPS(),
      },
    ]),
  },
  "the program's own error, that waits": {
    ast: inCalls(`try { Error(${NEW}) } finally { ${DEEPER} }`),
  },
  ...Object.fromEntries(
    Object.entries(FAILS).map(([how, atom]) => [
      `the error of an atom that ${how}, that waits`,
      {
        ast: inCalls(`try { fail({ t: ${NEW} }) } finally { ${DEEPER} }`),
        atom,
      },
    ])
  ),
  'the texts of errors that were caught, and let go of': {
    ast: inCalls(
      Array.from({ length: 8 }).reduce<string>(
        (body) =>
          `try { Error(('中' + n).repeat(4000)) } catch (e) { e = 0\n ${body} }`,
        DEEPER
      )
    ),
    deep: 100,
  },
  'a value the ceiling refused': { ast: inCalls(REFUSED) },
  'traced: a value the ceiling refused': {
    ast: inCalls(REFUSED),
    trace: true,
  },
  "a reduce's first value": {
    ast: inCalls(`let v = ${LIST}
    const r = [1, 2].reduce((a, x) => {
      if (x === 2) { a = 0
        v = 0
        ${DEEPER} }
      return 0 }, v)`),
  },
  "traced: a map's item": {
    ast: inCalls(`const xs = [${LIST}]
    const r = xs.map((v) => { v = 0
      xs.pop()
      ${DEEPER}
      return 0 })`),
    trace: true,
  },
  // (nothing kept: what the running steps themselves take)
  'blocks in blocks, with nothing in them': {
    ast: inCalls(
      Array.from({ length: 8 }).reduce<string>(
        (body) => `if (n > 0) { ${body} }`,
        DEEPER
      )
    ),
    deep: 250,
  },
  'steps a program took out of itself': {
    ast: DETACHED,
    args: { t: DETACHED, box: 0 },
  },
}

const probe = ({ ast, atom = '', args = {}, trace, deep = 40 }: Row) => `
  const { AgentVM, defineAtom } = await import(${JSON.stringify(DIST)})
  const engine = process.versions.bun ? await import('bun:jsc') : undefined
  const used = () => {
    for (let i = 0; i < 3; i++) if (engine) Bun.gc(true); else gc()
    if (!engine) return process.memoryUsage().heapUsed
    return engine.heapStats().heapSize
  }
  let held = 0
  const pause = (i) => new Promise((done) => setTimeout(done, i))
  const go = ({ steps }, ctx) => ctx.resolver('seq').exec({ op: 'seq', steps }, ctx)
  const quiet = { cost: 0, timeoutMs: 0, effects: 'vm' }
  const vm = new AgentVM({
    wait: defineAtom('wait', undefined, undefined, ({ i }) => pause(i), quiet),
    both: defineAtom('both', undefined, undefined, async ({ a, b, then }, ctx) => {
      await Promise.all([go(a, ctx), go(b, ctx)])
      await go(then, ctx)
    }, quiet),
    later: defineAtom('later', undefined, undefined, async ({ i, steps }, ctx) => {
      await pause(i)
      await go(steps, ctx)
    }, quiet),
    fail: defineAtom('fail', ${JSON.stringify(
      TEXT
    )}, undefined, async ({ t }) => { ${atom} }, { cost: 0 }),
    measure: defineAtom('measure', ${JSON.stringify(
      COUNT
    )}, undefined, async () => { held = used() }, { cost: 0 }),
  }, { coreAtoms: 'all' })
  const ast = ${JSON.stringify(ast)}
  const args = ${JSON.stringify(args)}
  const run = (n, len) => vm.run(ast, { ...args, n, len }, {
    fuel: 1e9, maxHeapBytes: ${LIMIT}, timeoutMs: 60_000, trace: ${!!trace},
    membraneMaxBytes: ${LIMIT}, timeoutOverrides: { agentRun: 0 },
  })
  await run(2, 10)
  const before = used()
  held = 0
  const r = await run(${deep}, 200_000)
  console.log(JSON.stringify({
    held: held ? (held - before) / ${LIMIT} : 0, inside: held > 0,
    ended: r.error?.message ?? r.result?.said,
  }))`

describe('calls inside calls hold what the ceiling allows', () => {
  for (const [engine, command] of [
    ['Bun', [process.execPath]],
    [
      'node',
      [
        'node',
        '--expose-gc',
        '--max-old-space-size=500',
        '--input-type=module',
      ],
    ],
  ] as const)
    for (const [name, row] of Object.entries(ROWS))
      it(`${name} (${engine})`, async () => {
        if (!(await Bun.file(DIST).exists())) {
          expect(process.env.CI).toBeUndefined()
          return
        }
        const proc = Bun.spawn([...command, '-e', probe(row)], {
          stdout: 'pipe',
          stderr: 'inherit',
          timeout: 60_000,
        })
        const r = JSON.parse(await new Response(proc.stdout).text())
        if (process.env.HELD_STATS)
          console.log(engine, name, r.held.toFixed(2), r.inside, r.ended)
        // it got to the innermost call, or the ceiling ended it before
        expect(
          r.inside || /^Heap limit exceeded/.test(r.ended) ? 'ran' : r.ended
        ).toBe('ran')
        expect({ ...r, few: r.held < 2.5 }).toMatchObject({ few: true })
      }, 90_000)
})

it('and with room, a program gets the error that waited', async () => {
  const fail = defineAtom(
    'fail',
    TEXT,
    undefined,
    async ({ t }: any) => {
      throw new Error('failed', { cause: new Error('no such thing: ' + t) })
    },
    { cost: 0 }
  )
  const measure = defineAtom('measure', COUNT, undefined, async () => 1)
  const r = await new AgentVM({ fail, measure }, { coreAtoms: 'all' }).run(
    inCalls(`try { fail({ t: ${NEW} }) } finally { ${DEEPER} }`),
    { n: 3, len: 100 },
    { fuel: 1e6 }
  )
  expect(r.error).toBeUndefined()
  expect(r.result).toEqual({ said: 'failed' })
})
