/**
 * What a schema costs is on the run's bill, on the paths where nothing is checked against it.
 *
 * `schema-work.test.ts` holds what a check costs. These are the edges around one: a version 1
 * `return` that reads a schema's names and checks nothing, what its strip may build, and what a
 * run reports when it is refused while its schema is still being read.
 *
 * The `return` rows are hand-built version 1 programs, a stored format: a compiled one has no
 * schema on its `return`.
 */
import { describe, it, expect } from 'bun:test'
import { SCHEMA_READ_STEPS, SCHEMA_STEP_FUEL } from './runtime'
import { AgentVM, defineAtom } from './ast'
import { transpile } from '../ajs/core'

type Json = Record<string, any>
const vm = new AgentVM({}, { coreAtoms: 'all' })
const named = (n: number, x: unknown): Json =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, x]))
const returning = (more: Json): any => ({
  op: 'seq',
  steps: [{ op: 'return', ...more }],
})

/** As a host sets it for schemas this large: these rows are about what reading them costs. */
const maxSchemaSize = 1e5

describe('a version 1 return pays for the names it reads', () => {
  const fuelFor = async (n: number, filter: boolean) => {
    const r = await vm.run(
      returning({
        schema: { type: 'object', properties: named(n, {}) },
        filter,
      }),
      {},
      { maxSchemaSize, fuel: 1e6 }
    )
    expect(r.error).toBeUndefined()
    return r.fuelUsed
  }

  for (const filter of [false, true])
    it(`with filter: ${filter}`, async () => {
      const paid = (await fuelFor(9_000, filter)) - (await fuelFor(0, filter))
      // 300 ns a name on Node, measured, and a fuel is 100 microseconds
      expect(paid).toBeGreaterThanOrEqual(9_000 * 0.003)
    })

  it('and stops when the fuel is gone, before it reads them', async () => {
    const r = await vm.run(
      returning({
        schema: { type: 'object', properties: named(9_000, {}) },
        filter: false,
      }),
      {},
      { maxSchemaSize, fuel: 10 }
    )
    expect(r.error?.message).toBe('Out of Fuel')
  })
})

describe('what a version 1 return builds counts against the memory a run may hold', () => {
  it('a value that shares its parts is stripped to a copy of each', async () => {
    // One object of 1,000 names at 2,000 places: 1,000 values held, two million copied.
    const program = {
      op: 'seq',
      steps: [
        { op: 'varSet', key: 'o', value: { $kind: 'arg', path: 'o' } },
        { op: 'varSet', key: 'xs', value: { $kind: 'arg', path: 'xs' } },
        {
          op: 'map',
          items: 'xs',
          as: 'x',
          steps: [{ op: 'varSet', key: 'result', value: 'o' }],
          result: 'd',
        },
        {
          op: 'return',
          schema: {
            type: 'object',
            properties: {
              d: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: { type: 'number' },
                },
              },
            },
          },
        },
      ],
    } as any
    const run = (places: number) =>
      vm.run(
        program,
        { o: named(1_000, 1), xs: Array(places).fill(0) },
        {
          maxSchemaSize,
          fuel: 1e6,
          timeoutMs: 60_000,
          maxHeapBytes: 16 * 1024 * 1024,
        }
      )
    // apparatus: at a few places it answers
    const few = await run(3)
    expect(few.error).toBeUndefined()
    expect((few.result as any).d.length).toBe(3)
    expect((await run(2_000)).error?.message).toMatch(/Heap limit exceeded/)
  }, 60_000)

  it('and costs a stored program nothing: its fuel is what the check takes', async () => {
    const fuel = async (n: number) => {
      const r = await vm.run(
        {
          op: 'seq',
          steps: [
            { op: 'varSet', key: 'd', value: { $kind: 'arg', path: 'd' } },
            {
              op: 'return',
              schema: {
                type: 'object',
                properties: { d: { type: 'array', items: { type: 'number' } } },
              },
            },
          ],
        } as any,
        { d: Array(n).fill(1) },
        { maxSchemaSize, fuel: 1e6 }
      )
      expect(r.error).toBeUndefined()
      return r.fuelUsed
    }
    const each = ((await fuel(20_000)) - (await fuel(10_000))) / 10_000
    expect(each).toBeCloseTo(0.008, 4)
  })
})

describe('fuelUsed', () => {
  it('is never more than the run was given', async () => {
    // the step that ends this one asks for a thousand
    const { ast } = transpile(
      `function f() { const s = 'x'.repeat(10_000_000)\n return { n: s.length } }`
    ) as any
    const r = await vm.run(ast, {}, { maxSchemaSize, fuel: 10 })
    expect(r.error?.message).toBe('Out of Fuel')
    expect(r.fuelUsed).toBe(10)
  })
})

describe('a run refused while its schema is read says what that took', () => {
  const { ast } = transpile('function f() { return { ok: 1 } }') as any
  /** Keywords that hold nothing, read at 40 places: a great deal to read, little to hold. */
  const costly = {
    type: 'object',
    properties: named(12, { type: 'object', ...named(4_000, undefined) }),
  }

  it('its inputSchema: out of fuel is all of it', async () => {
    const r = await vm.run(
      { ...ast, inputSchema: costly },
      {},
      { maxSchemaSize, fuel: 10 }
    )
    expect(r.error?.message).toBe('Out of Fuel')
    expect(r.fuelUsed).toBe(10)
  })

  it('its inputSchema: refused for what it says, after most of it was read', async () => {
    const inputSchema = {
      ...costly,
      properties: { ...costly.properties, last: { pattern: '^(a+)+$' } },
    }
    const r = await vm.run(
      { ...ast, inputSchema },
      {},
      { maxSchemaSize, fuel: 1_000 }
    )
    expect(r.error).toBeDefined()
    expect(r.error?.message).not.toBe('Out of Fuel')
    // 48,000 names, 0.00075 each
    expect(r.fuelUsed).toBeGreaterThan(20)
  })

  it('and one that is read and met costs what it did', async () => {
    const r = await vm.run(
      { ...ast, inputSchema: { type: 'object', properties: {} } },
      {},
      { maxSchemaSize, fuel: 1_000 }
    )
    expect(r.error).toBeUndefined()
    expect(r.fuelUsed).toBeLessThan(1)
  })
})

describe('a check too large to make still costs what reading its schema took', () => {
  // The cost of reading is given back because the estimate covers it. An estimate that is never
  // paid covers nothing.
  it('through Schema.isValid, caught and tried again', async () => {
    const { ast } = transpile(`function f(sc: any, xs: any) {
  let n = 0
  let why = ''
  while (n < 3) {
    n = n + 1
    try { const r = Schema.isValid(xs, sc) } catch (e) { why = e }
  }
  return { why }
}`) as any
    const run = (sc: Json) =>
      vm.run(
        { ...ast, inputSchema: undefined },
        // 400,000 values once the shared list is counted at every place, for 1,400 held
        { sc, xs: Array(400).fill(Array(1_000).fill(0)) },
        {
          maxSchemaSize,
          fuel: 1e9,
          timeoutMs: 60_000,
          maxHeapBytes: 3 * 1024 * 1024,
        }
      )
    const cost = async (n: number, last: unknown) => {
      const wide = named(n, undefined)
      const { result, fuelUsed } = await run({
        type: 'array',
        items: { anyOf: [wide, wide, wide, last] },
      })
      return { why: String((result as any).why), fuel: fuelUsed }
    }
    // The same two schemas, refused once for its size against the value, and once for a keyword
    // that is reached after all of it was read. Reading costs the same whichever it was.
    const rise = async (last: unknown, why: RegExp) => {
      const [less, more] = [await cost(1_000, last), await cost(4_000, last)]
      for (const c of [less, more]) expect(c.why).toMatch(why)
      return more.fuel - less.fuel
    }
    const tooLarge = await rise({}, /Too large to validate/)
    const refused = await rise({ nope: 1 }, /not an admitted keyword/)
    // to the fuel, not to a share of it: reading is 13.5 of these 356
    expect(tooLarge).toBeCloseTo(refused, 1)
  }, 60_000)
})

describe('what is read is paid once, and an ordinary check costs its estimate', () => {
  it('reading a schema is part of the estimate, not on top of it', async () => {
    const { ast } = transpile(
      `function f(sc: any) { const r = Schema.isValid(1, sc)\n return { r } }`
    ) as any
    const fuel = async (sc: Json) =>
      (
        await vm.run(
          { ...ast, inputSchema: undefined },
          { sc },
          { maxSchemaSize, fuel: 10_000 }
        )
      ).fuelUsed
    const [few, many] = [100, 1_100].map((n) => ({
      type: 'number',
      enum: Array.from({ length: n }, (_, i) => i),
    }))
    const rise = (await fuel(many)) - (await fuel(few))
    // 0.0116 for each entry handed over and compared; not given back, reading it adds 0.00075.
    // Fuel is counted, not timed, so a margin this small is the same on every machine.
    expect(rise / 1_000).toBeLessThan(0.0118)
  })

  it('each schema a builder copies is paid for, or a union of empty ones outran its fuel', async () => {
    const { ast } = transpile(
      `function f(sc: any) { const u = Schema.union(sc)\n return { n: u.anyOf.length } }`
    ) as any
    const r = await vm.run(
      { ...ast, inputSchema: undefined },
      { sc: Array(4_000).fill({}) },
      { maxSchemaSize, fuel: 10_000 }
    )
    expect(r.result).toEqual({ n: 4_000 })
    // 0.0159 each, 0.003 of it for the copy (105 microseconds a fuel on Node without it)
    expect(r.fuelUsed / 4_000).toBeGreaterThan(0.0155)
  })

  it('each field of an example is paid for as it is read', async () => {
    const { ast } = transpile(
      `function f(ex: any) { const s = Schema.fromExample(ex)\n return { t: s.type } }`
    ) as any
    const r = await vm.run(
      { ...ast, inputSchema: undefined },
      { ex: named(4_000, 1) },
      { maxSchemaSize, fuel: 10_000 }
    )
    expect(r.result).toEqual({ t: 'object' })
    // 0.0321 each, 0.00075 of it for looking at the value
    expect(r.fuelUsed / 4_000).toBeGreaterThan(0.0318)
  })
})

describe("the check of an atom's own schema is paid for from the run's fuel", () => {
  const text = 'a'.repeat(1_000_000) + '@example.com'
  const { ast } = transpile(
    'function f(text: any) { const r = pass({ text })\n return { n: r.length } }',
    { atoms: { pass: atom({}, {}) } }
  ) as any
  function atom(input: Json, output: Json) {
    return defineAtom(
      'pass',
      { type: 'object', properties: { text: { type: 'string', ...input } } },
      { type: 'string', ...output },
      async ({ text }: any) => text,
      { effects: 'io' }
    )
  }
  const fuelWith = async (input: Json, output: Json) => {
    const r = await new AgentVM({ pass: atom(input, output) }).run(
      { ...ast, inputSchema: undefined },
      { text },
      { maxSchemaSize, fuel: 1e6 }
    )
    expect(r.result).toEqual({ n: text.length })
    return r.fuelUsed
  }
  const email = { format: 'email' }
  // a format is read a character at a time, five to a step
  const READING = (text.length / 5) * 0.00025

  it('what it takes', async () => {
    const paid = (await fuelWith(email, {})) - (await fuelWith({}, {}))
    expect(paid).toBeGreaterThan(READING * 0.9)
  })

  it('what it returns', async () => {
    const paid = (await fuelWith({}, email)) - (await fuelWith({}, {}))
    expect(paid).toBeGreaterThan(READING * 0.9)
  })
})

describe('the declared result', () => {
  const { ast } = transpile(
    'function f(xs: any) { return { xs, a: 1 } }'
  ) as any
  const fuel = async (outputSchema: Json, xs: unknown, error?: RegExp) => {
    const r = await vm.run(
      { ...ast, inputSchema: undefined, outputSchema },
      { xs },
      { maxSchemaSize, fuel: 1e8, timeoutMs: 60_000, maxHeapBytes: 1 << 30 }
    )
    if (error) expect(r.error?.message).toMatch(error)
    else expect(r.error).toBeUndefined()
    return r.fuelUsed
  }
  /** `n` keywords that hold nothing at ten places, beside whatever else is asked. */
  const reading = (n: number, more: Json): Json => ({
    type: 'object',
    properties: {
      ...more,
      a: { anyOf: [...Array(10).fill(named(n, undefined)), {}] },
    },
  })
  const PAID = 10 * 3_000 * SCHEMA_READ_STEPS * SCHEMA_STEP_FUEL
  const rise = async (more: Json, xs: unknown, error?: RegExp) =>
    (await fuel(reading(4_000, more), xs, error)) -
    (await fuel(reading(1_000, more), xs, error))

  it('one too large to check still costs what reading it took', async () => {
    const shared = Array(2_000).fill(Array(1_000).fill(0))
    const paid = await rise({}, shared, /Result too large to validate/)
    expect(paid).toBeCloseTo(PAID, 1)
  })

  it('and one that is checked costs its reading once, met or not', async () => {
    const met = await rise({ xs: { type: 'number' } }, 1)
    const not = await rise({ xs: { type: 'string' } }, 1, /does not match/)
    expect(met).toBeLessThan(PAID * 1.05)
    expect(not).toBeLessThan(PAID * 1.05)
  })
})
