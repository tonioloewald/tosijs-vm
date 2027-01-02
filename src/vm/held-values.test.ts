/**
 * WHAT A RUN STILL HOLDS COUNTS, WHEREVER THE VM KEEPS IT.
 *
 * A measurement of the heap walks the roots, and replaces the estimate. So a value held in one of
 * the VM's own variables, in a store, a cache or a trace, or cut from a longer string, has to be a
 * root or be charged, or the program holds it for nothing.
 *
 * Each row holds far more than 1 MB if nobody counts it, and is refused; each control runs the same
 * program with room. This can't see what an engine holds beyond what is counted
 * (`engine-bytes.test.ts` measures that).
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from '../ajs/core'
import { AgentVM, allocate, defineAtom } from './ast'
import { s } from './schema-kit'

const MB = 1 << 20
const HEAP = /Heap limit exceeded/
const ANY = { type: 'object', properties: { i: { type: 'number' } } }

const compiled = (source: string) => {
  const { ast } = transpile(source) as any
  ast.inputSchema = undefined
  return ast
}
const seq = (...steps: any[]) => ({ $ajs: 2, op: 'seq', steps })
const id = (name: string) => ({ $expr: 'ident', name })
const lit = (value: unknown) => ({ $expr: 'literal', value })
const plus = (left: unknown, right: unknown) => ({
  $expr: 'binary',
  op: '+',
  left,
  right,
})
/** `body` n times over, with `i` counting. */
const times = (n: number, ...body: any[]) => [
  { op: 'varSet', key: 'i', value: lit(0) },
  {
    op: 'while',
    condition: { $expr: 'binary', op: '<', left: id('i'), right: lit(n) },
    body: [
      ...body,
      { op: 'varAssign', key: 'i', value: plus(id('i'), lit(1)) },
    ],
  },
  {
    op: 'return',
    value: { $expr: 'object', properties: [{ key: 'i', value: id('i') }] },
  },
]

async function refusedUnlessThereIsRoom(
  ast: any,
  room: number,
  opts: Record<string, unknown> = {},
  atoms: Record<string, any> = {}
) {
  const vm = new AgentVM(atoms, { coreAtoms: 'all' })
  const { tooLittle = MB, ...more } = opts
  const at = (maxHeapBytes: number) =>
    vm.run(ast, {}, { fuel: 1e6, maxHeapBytes, ...more })
  expect(String((await at(tooLittle as number)).error?.message)).toMatch(HEAP)
  expect((await at(room)).error).toBeUndefined()
}

describe('a value a helper, a loop or a block still holds', () => {
  it('a return that waits for its finally', () =>
    refusedUnlessThereIsRoom(
      compiled(`function hold(n) {
  if (n <= 0) { return null }
  try {
    return Array.from({ length: 40000 }).fill(n)
  } finally {
    const rest = hold(n - 1)
  }
}
function f() {
  const r = hold(20)
  return { n: r.length }
}`),
      64 * MB
    ))

  // Twenty calls, each in the `finally` of the one before. The program catches what ends it, a refusal
  // too, so what it caught is what says which it was.
  const waiting = async (fails: string, atoms: Record<string, any> = {}) => {
    const vm = new AgentVM(atoms, { coreAtoms: 'all' })
    const { ast } = transpile(
      `function hold(n) {
  if (n <= 0) { return 0 }
  try { ${fails} } finally { const rest = hold(n - 1) }
  return 0
}
function f() {
  try { const r = hold(20) } catch (e) { return { e } }
  return { e: '' }
}`,
      { atoms: vm.atoms as any }
    ) as any
    ast.inputSchema = undefined
    const caught = async (maxHeapBytes: number) => {
      const r = await vm.run(ast, {}, { fuel: 1e6, maxHeapBytes })
      // (what is refused on its way to a host's atom ends the run)
      return r.error?.message ?? r.result?.e
    }
    expect(await caught(MB)).toMatch(HEAP)
    expect(await caught(64 * MB)).toMatch(/é中/)
  }

  it('an error that waits for its finally', () =>
    waiting("Error(('é中' + n).repeat(40000))"))

  it("and the text of what a host's atom threw, which its message cuts short", () =>
    waiting("find({ text: ('é中' + n).repeat(40000) })", {
      find: defineAtom(
        'find',
        s.object({ text: s.string }),
        undefined,
        async ({ text }: any) => {
          throw new Error(`no such thing: ${text}`)
        }
      ),
    }))

  it('a list an outer loop reads, after an inner loop over it has ended', () =>
    refusedUnlessThereIsRoom(
      compiled(`function hold(n) {
  if (n <= 0) { return 0 }
  let xs = [1, Array.from({ length: 40000 }).fill(n)]
  const ys = xs.map((item) => {
    if (item === 1) {
      const hit = xs.find((y) => true)
      xs = null
      const r = hold(n - 1)
      return r
    }
    return 0
  })
  return ys[0]
}
function f() {
  const r = hold(20)
  return { r }
}`),
      64 * MB
    ))

  it('and an argument the helper let go of is not held at all', async () => {
    const ast = compiled(`function hold(n, buf) {
  buf = null
  if (n <= 0) {
    probe({ i: 1 })
    return 1
  }
  const r = hold(n - 1, Array.from({ length: 40000 }).fill(n))
  return r
}
function f() {
  const r = hold(100, null)
  return { r }
}`)
    let held = 0
    let base = 0
    const used = () => {
      Bun.gc(true)
      return process.memoryUsage().heapUsed
    }
    const probe = defineAtom(
      'probe',
      ANY as any,
      undefined,
      async () => {
        held = used() - base
      },
      { cost: 0 }
    )
    const vm = new AgentVM({ probe } as any)
    base = used()
    const r = await vm.run(ast, {}, { fuel: 1e6, maxHeapBytes: 2 * MB })
    expect(r.error).toBeUndefined()
    // (room for the 200 steps inside each other, too)
    // 100 lists of 40,000 slots: 32 MB if each waiting call keeps its own
    expect(held).toBeLessThan(8 * MB)
  })
})

describe('what the run keeps', () => {
  const text = 'x'.repeat(50_000)

  it("a cache's entries, in the run's own store", () =>
    refusedUnlessThereIsRoom(
      seq(
        ...times(
          60,
          { op: 'constSet', key: 'k', value: plus(lit('k'), id('i')) },
          {
            op: 'cache',
            key: id('k'),
            steps: [{ op: 'return', value: plus(lit(text), id('i')) }],
          }
        )
      ),
      64 * MB
    ))

  it("a memo's keys", () =>
    refusedUnlessThereIsRoom(
      seq(
        ...times(
          300,
          // a key no name holds: only the memo keeps it
          {
            op: 'memoize',
            key: plus(lit('k'.repeat(15_900)), id('i')),
            steps: [],
          }
        )
      ),
      64 * MB,
      { maxKeyLength: 16_000 }
    ))

  it('what a traced step returned, though no name holds it', () =>
    refusedUnlessThereIsRoom(
      seq(...times(60, { op: 'jsonStringify', value: lit(text) })),
      64 * MB,
      { trace: true }
    ))
})

describe('what a host hands over', () => {
  const pushed = (atom: string) =>
    compiled(`function f() {
  const out = []
  let i = 0
  while (i < 40) {
    const o = ${atom}({ i })
    out.push(o)
    i = i + 1
  }
  probe({ i })
  return { n: out.length }
}`)

  it('a piece of a long string, in an object, an array and an argument', async () => {
    let held = 0
    const used = () => {
      Bun.gc(true)
      return process.memoryUsage().heapUsed
    }
    let n = 0
    const slice = () => `${n++}abcdefgh`.repeat(200_000).slice(3, 40)
    const piece = defineAtom(
      'piece',
      ANY as any,
      undefined,
      async () => ({ s: slice(), list: [slice(), { deep: slice() }] }),
      { cost: 0 }
    )
    let base = 0
    const probe = defineAtom(
      'probe',
      ANY as any,
      undefined,
      async () => {
        held = used() - base
      },
      { cost: 0 }
    )
    const vm = new AgentVM({ piece, probe } as any)
    base = used()
    const r = await vm.run(pushed('piece'), {}, { fuel: 1e5 })
    expect(r.error).toBeUndefined()
    // 120 pieces of strings of 1.8 MB each: 200 MB if they are kept
    expect(held).toBeLessThan(20 * MB)
  })

  it('what an array holds under a name', async () => {
    const named = defineAtom(
      'named',
      ANY as any,
      undefined,
      async () => Object.assign([] as any[], { big: Array(20_000).fill(1) }),
      { cost: 0 }
    )
    const probe = defineAtom('probe', ANY as any, undefined, async () => {}, {
      cost: 0,
    })
    await refusedUnlessThereIsRoom(
      pushed('named'),
      64 * MB,
      {},
      { named, probe }
    )
  })

  it('a bare call takes nothing from the host, and runs no getter for the trace', async () => {
    let ran = false
    const loud = defineAtom(
      'loud',
      ANY as any,
      undefined,
      async () => ({
        get secret() {
          ran = true
          return 1
        },
      }),
      { cost: 0 }
    )
    const r = await new AgentVM({ loud } as any).run(
      seq({ op: 'loud', i: 1 }, { op: 'return', value: lit(null) }) as any,
      {},
      { trace: true }
    )
    JSON.stringify(r.trace)
    expect(ran).toBe(false)
    expect(r.trace?.find((e) => e.op === 'loud')?.result).toBeUndefined()
  })
})

describe('built before anything holds it', () => {
  it('a list written in one expression, many times over', async () => {
    // hand-built: the parts of an AST may be shared
    const list = { $expr: 'array', elements: Array(1_000).fill(lit(0)) }
    await refusedUnlessThereIsRoom(
      seq(
        {
          op: 'evaluate',
          value: { $expr: 'array', elements: Array(16).fill(list) },
        },
        { op: 'return', value: { $expr: 'object', properties: [] } }
      ),
      64 * MB,
      { tooLittle: 100_000 }
    )
  })

  it('text given to omit is refused, not spread into a key a character', async () => {
    const r = await new AgentVM().run(
      seq({ op: 'omit', obj: 'x'.repeat(1000), keys: [], result: 'o' }) as any,
      {}
    )
    expect(String(r.error?.message)).toMatch(/object or an array/)
  })

  it("a host's Date is counted at what it prints", async () => {
    const ast = compiled(`function f({ d }) {
  const leaf = Array.from({ length: 1000 }).fill(d)
  const outer = Array.from({ length: 100 }).fill(leaf)
  return { n: outer.join('+').length }
}`)
    const at = (maxHeapBytes: number) =>
      new AgentVM().run(ast, { d: new Date(0) }, { fuel: 1e6, maxHeapBytes })
    expect(String((await at(8 * MB)).error?.message)).toMatch(HEAP)
    const r = await at(64 * MB)
    expect(r.error).toBeUndefined()
    expect((r.result as any).n).toBeGreaterThan(1_000_000)
  })
})

describe('a failed step', () => {
  it('binds nothing: the name keeps what it held', async () => {
    const r = await new AgentVM().run(
      seq(
        { op: 'varSet', key: 'x', value: lit('before') },
        {
          op: 'try',
          try: [
            {
              op: 'callLocal',
              name: 'missing',
              args: [],
              result: 'x',
              resultAssign: true,
            },
          ],
          catch: [
            {
              op: 'return',
              value: {
                $expr: 'object',
                properties: [{ key: 'x', value: id('x') }],
              },
            },
          ],
          catchParam: 'e',
        }
      ) as any,
      {}
    )
    expect(r.result).toEqual({ x: 'before' })
  })

  it("an AST array's getter is not run", async () => {
    let ran = false
    const list: any[] = []
    Object.defineProperty(list, 0, {
      enumerable: true,
      get() {
        ran = true
        return 1
      },
    })
    const run = new AgentVM().run(
      { op: 'seq', steps: [{ op: 'varSet', key: 'x', value: list }] } as any,
      {}
    )
    await expect(run).rejects.toThrow(/accessor/)
    expect(ran).toBe(false)
  })
})

/** Ways in which a call keeps a quarter of the ceiling for itself, the program having let go of it. */
describe('what an atom keeps while its steps run', () => {
  const TEXT = "('é中' + n).repeat(20000)"
  const inCalls = (body: string) => `function hold(n) {
  if (n <= 0) { return 0 }
  ${body}
  return 0
}
function f() {
  const r = hold(30)
  return { i: 1 }
}`
  const HELD: Record<string, string> = {
    "map's item": `const xs = [${TEXT}]
  const r = xs.map((x) => { x = 0
    xs.pop()
    const q = hold(n - 1)
    return 0 })`,
    "for...of's item": `const xs = [${TEXT}]
  for (let x of xs) { x = 0
    xs.pop()
    const q = hold(n - 1) }`,
    "reduce's item": `const xs = [${TEXT}]
  const r = xs.reduce((a, x) => { x = 0
    xs.pop()
    const q = hold(n - 1)
    return 0 }, 0)`,
    "sort's item": `const xs = [${TEXT}, '']
  const r = xs.sort((a, b) => { a = 0
    b = 0
    xs.pop()
    xs.pop()
    const q = hold(n - 1)
    return 0 })`,
    "reduce's value so far": `const r = [1, 2].reduce((a, x) => {
    if (x === 2) { a = 0
      const q = hold(n - 1)
      return 0 }
    return ${TEXT} }, 0)`,
    'a return that waits': `try { return ${TEXT} } finally { const q = hold(n - 1) }`,
  }
  for (const [name, body] of Object.entries(HELD))
    for (const trace of [false, true])
      it(`${trace ? 'traced: ' : ''}${name}`, () =>
        refusedUnlessThereIsRoom(compiled(inCalls(body)), 256 * MB, { trace }))

  it('traced: the scope a step started with, when its block lets go of a name', () =>
    // (what a call is given is no step's change, so no event has it)
    refusedUnlessThereIsRoom(
      compiled(`function hold(n, buf) {
  if (n > 0) { buf = 0
    const q = hold(n - 1, ${TEXT}) }
  return 0
}
function f() {
  const r = hold(30, 'a')
  return { i: 1 }
}`),
      256 * MB,
      { trace: true }
    ))

  it("a sub-agent's program", async () => {
    // each lets go of the only name for its own program, and starts another, as deep as they go
    const vm = new AgentVM({}, { coreAtoms: 'all' })
    const { ast } = transpile(
      `function g({ t, box, n }) {
  Object.assign(box, { ast: 0 })
  if (n > 0) {
    const b = { ast: Object.assign({}, t, { pad: ('é中' + n).repeat(50000) }) }
    const r = agentRun({ agentId: b.ast, input: { t, box: b, n: n - 1 } })
  }
  return { n }
}`,
      { atoms: vm.atoms as any }
    ) as any
    delete ast.inputSchema
    delete ast.outputSchema
    const run = (maxHeapBytes: number) =>
      vm.run(
        ast,
        { t: JSON.parse(JSON.stringify(ast)), box: { ast: 0 }, n: 9 },
        { fuel: 1e6, maxHeapBytes }
      )
    expect(String((await run(MB)).error?.message)).toMatch(HEAP)
    expect((await run(64 * MB)).error).toBeUndefined()
  })

  /** The first letters of every text the run's roots reach, as a step inside `steps` finds them. */
  const rooted = async (steps: any[], opts: Record<string, any> = {}) => {
    let kept: string[] = []
    const look = defineAtom(
      'look',
      undefined,
      undefined,
      async (_: any, ctx: any) => {
        const texts = new Set<string>()
        const seen = new Set<object>()
        const walk = (v: any) => {
          if (typeof v === 'string') texts.add(v.slice(0, 6))
          else if (v && typeof v === 'object' && !seen.has(v)) {
            seen.add(v)
            for (const k of Object.keys(v)) walk(v[k])
          }
        }
        for (const root of ctx.heapRoots) walk(root)
        kept = [...texts]
      },
      { effects: 'vm', cost: 0 } as any
    )
    // a host's atom that runs steps of the program's
    const during = defineAtom(
      'during',
      undefined,
      undefined,
      async ({ steps }: any, ctx: any) => {
        for (const step of steps) await ctx.resolver(step.op).exec(step, ctx)
      },
      { effects: 'vm', cost: 0 } as any
    )
    const vm = new AgentVM({ look, during }, { coreAtoms: 'all' })
    const r = await vm.run(
      seq(...steps, {
        op: 'return',
        value: { $expr: 'object', properties: [] },
      }) as any,
      {},
      { fuel: 1e5, ...opts }
    )
    expect(r.error).toBeUndefined()
    return kept
  }
  const LOOK = { op: 'look' }

  it('the program runCode was given the source of', async () => {
    const code = {
      transpile: () => seq(LOOK, { op: 'seq', steps: [], pad: 'padding' }),
    }
    const kept = await rooted([{ op: 'runCode', code: lit('// source') }], {
      capabilities: { code },
    })
    expect(kept).toContain('paddin')
  })

  it("memoize's key, and cache's", async () => {
    for (const op of ['memoize', 'cache'])
      expect(
        await rooted([{ op, key: lit('keykey'), steps: [LOOK] }])
      ).toContain('keykey')
  })

  it('a stored program that is running', async () => {
    const procedures = {
      get: () => seq(LOOK, { op: 'seq', steps: [], pad: 'padding' }),
      put: () => '',
      delete: () => {},
      sweep: () => {},
    }
    const run = {
      op: 'agentRun',
      agentId: lit('proc_1'),
      input: { $expr: 'object', properties: [] },
    }
    expect(await rooted([run], { capabilities: { procedures } })).toContain(
      'paddin'
    )
  })

  it("the input of a host's atom that runs steps", async () => {
    expect(
      await rooted([{ op: 'during', text: lit('input!'), steps: [LOOK] }])
    ).toContain('input!')
  })

  it('a caller cannot change the program its sub-agent is running', async () => {
    const ast = compiled(`function f({ t, box }) {
  if (t) {
    const b = [t]
    return agentRun({ agentId: b[0], input: { t: 0, box: b } })
  }
  const steps = box[0].steps
  while (steps.length > 0) { steps.pop() }
  return { done: steps.length }
}`)
    const r = await new AgentVM({}, { coreAtoms: 'all' }).run(
      ast,
      { t: JSON.parse(JSON.stringify(ast)), box: 0 },
      { fuel: 1e5 }
    )
    expect(r.error?.message).toBeUndefined()
    // (it took them all out, and ran to its end)
    expect(r.result).toEqual({ done: 0 })
  })

  it('traced: a text nobody let go of is not counted again for each step around it', async () => {
    // (at each name it has it counts: five of them, and one more for a trace to hold beside each)
    const ast = compiled(`function hold(n, text) {
  if (n > 0) { return hold(n - 1, text) }
  // (more than there is room for, so what is held is measured)
  let i = 0
  while (i < 40) { i = i + [1].concat(Array.from({ length: 5000 })).length / 5001 }
  return i
}
function f() {
  const i = hold(5, 'é'.repeat(100000))
  return { i }
}`)
    for (const trace of [false, true]) {
      const r = await new AgentVM({}, { coreAtoms: 'all' }).run(
        ast,
        {},
        { fuel: 1e6, maxHeapBytes: 1_700_000, trace }
      )
      expect({ trace, error: r.error?.message }).toEqual({
        trace,
        error: undefined,
      })
    }
  })

  it("a sub-agent's program: a part it shares stays shared, and its texts are charged", async () => {
    const vm = new AgentVM({}, { coreAtoms: 'all' })
    const run = (make: string, maxHeapBytes: number) =>
      vm.run(
        compiled(`function f() {
  ${make}
  return agentRun({ agentId: { '$ajs': 2, op: 'seq', steps: [], part }, input: {} })
}`),
        {},
        { fuel: 1e6, maxHeapBytes }
      )
    // twelve lists, each holding the one before twice: 4,096, if it were a tree, of 16 bytes and more
    const shared = await run(
      `let part = []
  let i = 0
  while (i < 12) { part = [part, part]
    i = i + 1 }`,
      60_000
    )
    expect(shared.error?.message).toBeUndefined()
    // beside the text itself, one more for the copy
    const text = "const part = 'é'.repeat(300000)"
    expect(String((await run(text, 1_000_000)).error?.message)).toMatch(HEAP)
    expect((await run(text, 2_000_000)).error?.message).toBeUndefined()
  })

  it("what a host's atoms were given is a root while they run steps, however those overlap", async () => {
    // hand-built, at random: atoms that run up to three bodies at once on the scope they were given, some after a
    // wait. Any step may look whether the input of each atom that runs steps now is under a root.
    const running = new Set<string>()
    const lost: string[] = []
    // what each sets aside for something of its own (more than its steps are taken to hold)
    const RESERVED = 200_000
    let looks = 0
    let after = 0
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
    const quiet = { effects: 'vm', cost: 0, timeoutMs: 0 } as any
    const look = defineAtom(
      'look',
      undefined,
      undefined,
      async (_: any, ctx: any) => {
        const seen = new Set<unknown>()
        const reach = (v: any): void => {
          if (seen.has(v)) return
          seen.add(v)
          if (v && typeof v === 'object')
            for (const k of Object.keys(v)) reach(v[k])
        }
        for (const root of ctx.heapRoots) reach(root)
        for (const mine of running) if (!seen.has(mine)) lost.push(mine)
        if (ctx.heapAccount.transient < running.size * RESERVED)
          lost.push('what they set aside')
        if (running.size > 1) looks++
        after = ctx.heapRoots.size
      },
      quiet
    )
    const wait = defineAtom(
      'wait',
      undefined,
      undefined,
      async ({ ms }: any) => {
        await pause(ms)
        return ms
      },
      quiet
    )
    const both = defineAtom(
      'both',
      undefined,
      undefined,
      async ({ mine, ms, bodies, then }: any, ctx: any) => {
        const go = (steps: any[]) =>
          ctx.resolver('seq').exec({ op: 'seq', steps }, ctx)
        if (ms) await pause(ms)
        // (some once they have waited, while other steps run)
        allocate(ctx, RESERVED, 'both')
        running.add(mine)
        await Promise.all(bodies.v.map(go))
        await go(then.v)
        running.delete(mine)
      },
      quiet
    )
    const vm = new AgentVM({ wait, look, both } as any, { coreAtoms: 'all' })
    let n = 7
    const int = (below: number) => (n = (n * 48271) % 2147483647) % below
    let names = 0
    const body = (deep: number): any[] =>
      Array.from({ length: 1 + int(3) }, () => {
        const kind = int(deep > 0 ? 5 : 2)
        if (kind === 0) return { op: 'look' }
        if (kind === 1) return { op: 'wait', ms: int(6), result: 'waited' }
        return {
          op: 'both',
          // (made as it runs: the program's own text is a root)
          mine: plus(lit('input '), lit(names++)),
          ms: int(2) * int(6),
          // (as data, which version 1 allows: else the atom around this one is given it evaluated)
          bodies: lit({
            v: Array.from({ length: 1 + int(3) }, () => body(deep - 1)),
          }),
          then: lit({ v: body(deep - 1) }),
        }
      })
    await vm.run(seq({ op: 'look' }) as any, {}, { fuel: 1e5 })
    const alone = after
    for (let i = 0; i < 60; i++) {
      const r = await vm.run(
        { op: 'seq', steps: [...body(3), { op: 'look' }] } as any,
        {},
        { fuel: 1e5 }
      )
      expect(r.error).toBeUndefined()
      expect(lost).toEqual([])
      // and none is left when they are over
      expect(after).toBe(alone)
    }
    expect(looks).toBeGreaterThan(100)
  }, 60_000)

  it('and when it runs bodies at once, whichever begins or ends first', async () => {
    const TEXT_IN = {
      type: 'object',
      properties: { text: { type: 'string' } },
    } as any
    // A step waits, and then runs a step of its own or doesn't, a few times; a schedule decides all of it.
    const orders = new Set<string>()
    for (let schedule = 1; schedule <= 160; schedule++) {
      let a = Math.imul(schedule, 2654435761) >>> 0
      const random = (n: number) => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = Math.imul(a ^ (a >>> 15), a | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) % n
      }
      const waiting: Array<() => void> = []
      const turn = () => new Promise<void>((go) => waiting.push(go))
      const order: string[] = []
      const running = new Set<string>()
      const wrong = new Set<string>()
      /** What a root has now: what the step that asks was given, and nothing that one that is over was. */
      const check = (ctx: any, self: string) => {
        const texts = new Set<string>()
        for (const root of ctx.heapRoots)
          for (const v of Array.isArray(root) ? root : [])
            if (typeof v?.text === 'string') texts.add(v.text)
        if (!texts.has(self)) wrong.add(`${self} runs steps, and is in no root`)
        for (const text of texts)
          if (!running.has(text)) wrong.add(`${text} is over, and in a root`)
      }
      const step = (ctx: any, op: string, more = {}) =>
        ctx.resolver(op).exec({ op, ...more }, ctx)
      const works = defineAtom(
        'works',
        TEXT_IN,
        undefined,
        async ({ text }: any, ctx: any) => {
          running.add(text)
          order.push(`${text} begins`)
          for (let i = random(3); i >= 0; i--) {
            await turn()
            if (random(2)) continue
            await step(ctx, 'seq', { steps: [] })
            check(ctx, text)
          }
          running.delete(text)
          order.push(`${text} ends`)
        },
        { timeoutMs: 0 }
      )
      const both = defineAtom(
        'both',
        TEXT_IN,
        undefined,
        async (_: any, ctx: any) => {
          running.add('both')
          const empty = ({ heapRoots }: any) =>
            [...heapRoots].filter((r) => Array.isArray(r) && !r.length).length
          const before = empty(ctx)
          const body = async (name: string) => {
            for (const n of [1, 2])
              await step(ctx, 'works', { text: lit(name + n) })
          }
          await Promise.all(['a', 'b', 'c'].map(body))
          await step(ctx, 'seq', { steps: [] })
          check(ctx, 'both')
          // (an empty one is no memory, and each would be walked by every measurement until the run ends)
          if (empty(ctx) > before)
            wrong.add('the list of a step that is over is a root')
          running.delete('both')
        },
        { timeoutMs: 0 }
      )
      let done = false
      const run = new AgentVM({ works, both }, { coreAtoms: 'all' })
        .run(
          seq(
            // (as deep as this, a step waits for a moment before it has its input: see `STACK_BREAK_EVERY`)
            Array.from({ length: schedule % 40 }).reduce<any>(
              (inner) => ({ op: 'seq', steps: [inner] }),
              { op: 'both', text: lit('both') }
            ),
            { op: 'return', value: { $expr: 'object', properties: [] } }
          ) as any,
          {},
          { fuel: 1e5, trace: schedule % 3 === 0 }
        )
        .finally(() => (done = true))
      while (!done) {
        await new Promise((next) => setTimeout(next, 0))
        waiting.splice(random(waiting.length || 1), 1)[0]?.()
      }
      const r = await run
      expect(r.error?.message).toBeUndefined()
      expect({ schedule, wrong: [...wrong] }).toEqual({ schedule, wrong: [] })
      orders.add(order.join())
    }
    // apparatus: they are different orders
    expect(orders.size).toBeGreaterThan(40)
  }, 30_000)

  it('a value the ceiling refused is let go of, and costs what it takes the next time', async () => {
    const vm = new AgentVM({}, { coreAtoms: 'all' })
    const r = await vm.run(
      compiled(`function f() {
  const a = Array.from({ length: 50000 }).fill(1)
  let b = 0
  let refused = 0
  try { b = [a.concat(a), a.concat(a)] } catch (e) { refused = 1 }
  return { refused, b, kept: a.length }
}`),
      {},
      { fuel: 1e6, maxHeapBytes: 1_500_000 }
    )
    expect(r.error?.message).toBeUndefined()
    expect(r.result).toEqual({ refused: 1, b: 0, kept: 50000 })
  })

  it('and the program a transpiler or a store hands over is charged', async () => {
    // ten inside each other, which is as many as there may be, of 200 KB
    const pad = (at: number) => ({
      op: 'seq',
      steps: [],
      pad: `${at}`.repeat(50_000),
    })
    let made = 0
    const next = (step: any) => (++made % 9 ? [step, pad(made + 10)] : [])
    const code = {
      transpile: () => seq(...next({ op: 'runCode', code: lit('x') })),
    }
    const run = {
      op: 'agentRun',
      agentId: lit('proc_1'),
      input: { $expr: 'object', properties: [] },
    }
    const procedures = {
      get: () => seq(...next(run)),
      put: () => '',
      delete: () => {},
      sweep: () => {},
    }
    for (const [step, capabilities] of [
      [{ op: 'runCode', code: lit('x') }, { code }],
      [run, { procedures }],
    ] as const) {
      made = 0
      await refusedUnlessThereIsRoom(seq(step), 64 * MB, { capabilities })
    }
  })

  /** What the run holds in its innermost call, in bytes: Bun's own count. */
  const heldBy = async (
    source: string,
    atoms: Record<string, any> = {}
  ): Promise<number> => {
    let inside = 0
    const used = () => {
      Bun.gc(true)
      return process.memoryUsage().heapUsed
    }
    const probe = defineAtom(
      'probe',
      ANY as any,
      undefined,
      async () => void (inside = used()),
      { cost: 0 }
    )
    const vm = new AgentVM({ probe, ...atoms } as any, { coreAtoms: 'all' })
    const { ast } = transpile(source, { atoms: vm.atoms as any }) as any
    delete ast.inputSchema
    // the second of two: the first clears what the rows before this one left
    let held = 0
    for (let turn = 0; turn < 2; turn++) {
      const r = await vm.run(ast, {}, { fuel: 1e6, maxHeapBytes: 64 * MB })
      expect(r.error).toBeUndefined()
      await new Promise((done) => setTimeout(done, 0))
      held = inside - used()
    }
    expect(held).toBeGreaterThan(0)
    return held
  }
  const DEEP = 40
  const probed = (body: string) => `function hold(n) {
  if (n <= 0) { probe({ i: 1 })
    return 0 }
  ${body}
  return 0
}
function f() {
  try { const r = hold(${DEEP}) } catch (e) { return { i: 1 } }
  return { i: 1 }
}`

  it('let go of: the text a catch was given', async () => {
    let body = 'const q = hold(n - 1)'
    for (let i = 0; i < 8; i++)
      body = `try { Error(('é中' + n).repeat(4000)) } catch (e) { e = 0\n ${body} }`
    const held = await heldBy(probed(body))
    // 320 texts of 16 KB, 5 MB, on top of 640 blocks at 4 to 7 KB
    expect(held).toBeLessThan(5 * MB)
  })

  const THROWN: Record<string, (text: string) => never> = {
    'a string': (text) => {
      throw 'no such: ' + text
    },
    'a plain object': (text) => {
      throw { message: 'failed', text }
    },
    'an error with a field': (text) => {
      throw Object.assign(new Error('failed'), { config: { data: text } })
    },
    'an error with a cause': (text) => {
      throw new Error('failed', { cause: new Error('no such: ' + text) })
    },
    'an error that quotes it': (text) => {
      throw new Error('no such: ' + text)
    },
  }
  for (const [name, fail] of Object.entries(THROWN))
    it(`let go of: what a host's atom threw, ${name}`, async () => {
      const find = defineAtom(
        'find',
        s.object({ text: s.string }),
        undefined,
        async ({ text }: any) => fail(text)
      )
      const held = await heldBy(
        probed(
          "try { find({ text: ('é中' + n).repeat(100000) }) } finally { const q = hold(n - 1) }"
        ),
        { find }
      )
      // 40 texts of 400 KB or more
      expect(held).toBeLessThan(3 * MB)
    })

  it('and a step that binds nothing takes it too', () => {
    // hand-built: one `seq` in another, 400 deep
    let steps: any[] = []
    for (let i = 0; i < 400; i++) steps = [{ op: 'seq', steps }]
    return refusedUnlessThereIsRoom(seq(...steps), 4 * MB)
  })

  it('nesting alone: a block takes room, however little is in it', async () => {
    const nested = (source: string) =>
      refusedUnlessThereIsRoom(compiled(source), 64 * MB)
    let body = 'const q = hold(n - 1)'
    for (let i = 0; i < 4; i++)
      body = `try { Error('x') } catch (e) { ${body} }`
    await nested(`function hold(n) {
  if (n <= 0) { return 0 }
  ${body}
  return 0
}
function f() {
  const r = hold(200)
  return { i: 1 }
}`)
  })
})
