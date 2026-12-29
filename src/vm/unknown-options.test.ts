/**
 * AN OPTION THE VM DOES NOT KNOW IS REFUSED (#4948), at the four places a host gives options.
 *
 * Most options are ceilings, and a misspelt one was ignored without a word: `{ maxEntires: 10 }` kept
 * the default 1000, `{ maxHeapByte: 1000 }` the default 64 MB, and `{ quota: { httpFetch: 3 } }` gave
 * no quota at all.
 *
 * It can't see an option named right and misunderstood, or the names inside a table: a quota for an
 * atom the VM lacks may be there for another VM that shares the table.
 */
import { describe, it, expect } from 'bun:test'
import { AgentVM, createProcedureStore, defineAtom } from './ast'
import { RUN_OPTION_KINDS } from './admission'

const EMPTY = { op: 'seq', steps: [] } as any

const run = async (options: any): Promise<string | undefined> =>
  (await new AgentVM().run(EMPTY, {}, options)).error?.message

const thrown = (make: () => unknown): string | undefined => {
  try {
    make()
  } catch (e: any) {
    return e.message
  }
  return undefined
}

describe('an unknown option is refused, naming the nearest', () => {
  it('vm.run', async () => {
    expect(await run({ maxHeapByte: 1000 })).toBe(
      "Invalid run options: unknown option 'maxHeapByte': did you mean 'maxHeapBytes'?"
    )
    expect(await run({ quota: { httpFetch: 3 } })).toMatch(/mean 'quotas'\?/)
    expect(await run({ timeoutMS: 5 })).toMatch(/mean 'timeoutMs'\?/)
    expect(await run({ fuel: 5, colour: 'red' })).toMatch(
      /unknown option 'colour'\. The options are fuel, timeoutMs, /
    )
  })

  it('new AgentVM', () => {
    const vm = (o: any) => thrown(() => new AgentVM({}, o))
    expect(vm({ coreAtom: 'all' })).toBe(
      "AgentVM: unknown option 'coreAtom': did you mean 'coreAtoms'?"
    )
    expect(vm({ coreAtoms: 7 })).toMatch(/names, got 7$/)
    expect(vm({ coreAtoms: 'al' })).toMatch(/names, got "al"$/)
  })

  it('createProcedureStore', () => {
    const store = (o: any) => thrown(() => createProcedureStore(o))
    expect(store({ maxEntires: 10 })).toBe(
      "createProcedureStore: unknown option 'maxEntires': did you mean 'maxEntries'?"
    )
    expect(store(null)).toMatch(/options must be an object/)
  })

  it('defineAtom', () => {
    const atom = (o: any) =>
      thrown(() =>
        defineAtom('x', { type: 'object' }, undefined, async () => 1, o)
      )
    expect(atom({ effect: 'pure' })).toBe(
      "defineAtom('x'): unknown option 'effect': did you mean 'effects'?"
    )
    expect(
      atom({
        docs: 'x',
        timeoutMs: 5,
        cost: 2,
        effects: 'pure',
        resolveInputs: false,
      })
    ).toBeUndefined()
    expect(atom('its docs')).toBeUndefined()
  })

  it('an inherited name counts, because an inherited option is used', async () => {
    expect(await run(Object.create({ maxHeapByte: 1 }))).toMatch(/maxHeapByte/)
    expect(await run(Object.create({ fuel: 0 }))).toBe('Out of Fuel')
  })

  it('a long name is cut, and compared as cut', async () => {
    const message = (await run({ ['x'.repeat(1e6)]: 1 }))!
    expect(message.length).toBeLessThan(500)
  })
})

describe('every known option is accepted', () => {
  it('vm.run', async () => {
    const all = Object.fromEntries(
      Object.keys(RUN_OPTION_KINDS).map((k) => [k, undefined])
    )
    expect(await run(all)).toBeUndefined()
  })

  it('new AgentVM and createProcedureStore', () => {
    expect(thrown(() => new AgentVM({}, { coreAtoms: 'all' }))).toBeUndefined()
    expect(
      thrown(() =>
        createProcedureStore({
          maxEntries: 1,
          maxBytes: 1,
          maxAstBytes: 1,
          maxTtlMs: 1,
          clock: { now: () => 0 },
        })
      )
    ).toBeUndefined()
  })
})

describe('a name every object has is no helper', () => {
  for (const name of ['constructor', 'toString'])
    it(name, async () => {
      const r = await new AgentVM().run(
        {
          op: 'seq',
          helpers: { real: { paramNames: [], steps: [] } },
          steps: [{ op: 'callLocal', name, args: [], result: 'x' }],
        } as any,
        {}
      )
      expect(r.error?.message).toBe(`Unknown helper: ${name}`)
    })
})

it('a run given no fuel gets the 1,000 the docs state', async () => {
  const forever = {
    op: 'seq',
    steps: [
      {
        op: 'while',
        condition: { $expr: 'literal', value: true },
        body: [{ op: 'varSet', key: 'i', value: 1 }],
      },
    ],
  }
  const r = await new AgentVM().run(forever as any, {})
  expect(r.error?.message).toBe('Out of Fuel')
  expect(r.fuelUsed).toBe(1000)
})
