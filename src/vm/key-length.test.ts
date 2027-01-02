/**
 * How long a key may be, and a message to the console (board #6297).
 *
 * A key is a name, and a long one is hashed by its length alone (guest-key-map.ts). So no object a program holds,
 * is given or gives back has a key longer than the run's `maxKeyLength`, and neither does a store or a cache.
 *
 * A message is for a person to read. It is cut, and not refused: a line written to see what happens must not change
 * what happens.
 */
import { describe, it, expect } from 'bun:test'
import {
  AgentVM,
  createProcedureStore,
  DEFAULT_MAX_CONSOLE_LENGTH,
  DEFAULT_MAX_KEY_LENGTH,
} from './public'
import { jsonStart } from './runtime'
import { transpile } from '../index'
import { Eval, SafeFunction } from '../ajs/eval'
import { defineAtom } from './runtime'
import { s } from './schema-kit'

const hostAtom = (name: string, reply: (k: string) => unknown) =>
  defineAtom(
    name,
    s.object({ k: s.any }),
    s.any,
    async ({ k }: any) => reply(k),
    {
      docs: 'a host atom',
      effects: 'io',
    } as any
  )
const atoms = {
  give: hostAtom('give', (k) => [{ [k]: 1 }]),
  take: hostAtom('take', () => 1),
}
const vm = new AgentVM(atoms, { coreAtoms: 'all' })
const run = async (body: string, args: object, options: object = {}) => {
  const { ast } = transpile(`function f({ k, x }) { ${body} }`, {
    atoms: vm.atoms,
  } as any)
  return vm.run({ ...ast, inputSchema: undefined } as any, args, {
    fuel: 1e4,
    trace: true,
    ...options,
  } as any)
}
const key = (n: number) => 'k'.repeat(n)
const longestKeyIn = (x: unknown): number =>
  x !== null && typeof x === 'object'
    ? Math.max(
        0,
        ...Object.entries(x).map(([k, v]) =>
          Math.max(k.length, longestKeyIn(v))
        )
      )
    : 0

describe('a key', () => {
  /** Each way a program comes by an object with a key it chose. */
  const DOORS: Record<string, string> = {
    'an object, returned': 'return { r: { [k]: 1 } }',
    'an object, returned whole': 'return { [k]: 1 }',
    'an object, kept': 'const o = { [k]: 1 }\n return { n: 1 }',
    'a key set': 'const o = {}\n o[k] = 1\n return { n: 1 }',
    'a key set in a large object':
      'const o = {}\n for (let i = 0; i < 40; i++) { o[`a${i}`] = i }\n o[k] = 1\n return { n: 1 }',
    'Object.assign':
      'const o = {}\n Object.assign(o, { [k]: 1 })\n return { n: 1 }',
    'a spread': 'const o = { ...{ [k]: 1 } }\n return { n: 1 }',
    'Object.fromEntries':
      'const o = Object.fromEntries([[k, 1]])\n return { n: 1 }',
    'JSON.parse': 'const o = JSON.parse(`{"${k}":1}`)\n return { n: 1 }',
    'in a list': 'const xs = []\n xs.push({ [k]: 1 })\n return { n: 1 }',
    'in a list of a list': 'const xs = [[{ [k]: 1 }]]\n return { n: 1 }',
    "a host atom's reply": 'const r = give({ k })\n return { n: 1 }',
    'to a host atom': 'const r = take({ k: { [k]: 1 } })\n return { n: 1 }',
    'the store': 'storeSet({ key: k, value: 1 })\n return { n: 1 }',
    'the store, read': 'const r = storeGet({ key: k })\n return { n: 1 }',
    'a schema':
      'const r = Schema.object({ [k]: Schema.string })\n return { n: 1 }',
  }
  for (const [name, body] of Object.entries(DOORS))
    it(`${name}: the most, and no more`, async () => {
      const at = async (n: number, options?: object) =>
        (await run(body, { k: key(n) }, options)).error?.message
      expect(await at(DEFAULT_MAX_KEY_LENGTH)).toBeUndefined()
      expect(await at(DEFAULT_MAX_KEY_LENGTH + 1)).toMatch(
        /257 characters.*256 is the most.*maxKeyLength: 512/
      )
      expect(await at(300, { maxKeyLength: 300 })).toBeUndefined()
      expect(await at(301, { maxKeyLength: 300 })).toMatch(/maxKeyLength: 600/)
      // what it suggests is enough for this key
      expect(await at(5_000)).toMatch(/maxKeyLength: 5000 /)
      expect(await at(16_000, { maxKeyLength: 16_000 })).toBeUndefined()
      expect(await at(16_001, { maxKeyLength: 16_000 })).toMatch(
        /no run may allow more/i
      )
    })

  /** Each way an object comes to be with a key a program chose, or wrote. */
  const MAKERS: Record<string, (k: string) => string> = {
    'Object.fromEntries': () => 'Object.fromEntries([[k, 1]])',
    'JSON.parse': () => 'JSON.parse(`{"${k}":1}`)',
    'JSON.parse, deep in the text': () =>
      'JSON.parse(`[{"a":[1,{"b" : "x", "${k}" \n: 1}]}]`)',
    'JSON.parse, spelt with escapes': (k) =>
      `JSON.parse(${JSON.stringify(`{"${k.replaceAll('k', '\\u006b')}":1}`)})`,
    'written out': (k) => `{ ${k}: 1 }`,
    'written out as text': (k) => `{ '${k}': 1 }`,
  }
  /** And what is done with it: no name need ever hold it. */
  const USES: Record<string, (made: string) => string> = {
    'returned in an object': (made) => `return { r: ${made} }`,
    'returned in a list': (made) => `return { r: [1, ${made}] }`,
    'in an expression': (made) =>
      `return { r: Object.keys(${made}).length + JSON.stringify(${made}).length }`,
    'given to a host': (made) =>
      `const r = take({ k: ${made} })\n return { n: 1 }`,
  }
  for (const [maker, make] of Object.entries(MAKERS))
    for (const [use, body] of Object.entries(USES))
      it(`${maker}, ${use}: the same limit, traced or not`, async () => {
        for (const trace of [true, false]) {
          const at = async (n: number) =>
            await run(body(make(key(n))), { k: key(n) }, { trace })
          expect((await at(256)).error?.message).toBeUndefined()
          const over = await at(257)
          expect(over.error?.message).toMatch(
            /257 characters.*256 is the most.*maxKeyLength: 512/
          )
          // and nothing the run made is given back with one (an event's `input` is the program's own text)
          const made = over.trace?.map((e) => [e.result, e.stateDiff])
          expect(longestKeyIn([over.result, made])).toBeLessThanOrEqual(256)
        }
      })

  it('a low limit is a limit', async () => {
    const at = async (n: number, k = key(n)) =>
      (
        await run(
          'return { r: JSON.parse(x) }',
          { x: `{"${k}":1}` },
          { maxKeyLength: 3 }
        )
      ).error?.message
    expect(await at(3)).toBeUndefined()
    expect(await at(4)).toMatch(/4 characters, and 3 is the most/)
    expect(await at(4, '1000')).toMatch(/4 characters, and 3 is the most/)
  })

  it('a stored program of version 1 is held to it too', async () => {
    for (const trace of [true, false]) {
      const at = async (n: number) =>
        await vm.run(
          {
            op: 'seq',
            steps: [
              { op: 'jsonParse', str: `{"${key(n)}":1}`, result: 'x' },
              { op: 'return', value: { $expr: 'ident', name: 'x' } },
            ],
          } as any,
          {},
          { trace }
        )
      expect((await at(256)).error?.message).toBeUndefined()
      expect((await at(257)).error?.message).toMatch(/257 characters/)
    }
  })

  it('a long text in a JSON text is a value, unless a colon follows it', async () => {
    for (const text of [
      `{"a":"${key(300)}"}`,
      `["${key(300)}", ":"]`,
      // six characters each in the text, and one in the key
      `{"${'\\u006b'.repeat(200)}":1}`,
      `{"${'\\"'.repeat(200)}":1}`,
    ])
      expect(
        (await run('return { r: JSON.parse(x) }', { x: text })).result
      ).toEqual({ r: JSON.parse(text) })
  })

  it("the trace's record of a long variable name is no key either", async () => {
    const name = 'n'.repeat(480)
    const { ast } = transpile(
      `function f({ x }) { let ${name} = { a: x }\n for (let i = 0; i < 200; i++) { ${name} = { a: i, text: 'x'.repeat(1000) + i } }\n return { r: ${name}.a } }`
    )
    for (const trace of [false, true])
      expect(
        (await vm.run(ast, { x: 1 }, { trace, fuel: 1e5, maxHeapBytes: 2e6 }))
          .result
      ).toEqual({ r: 199 })
  })

  it('a program started by another is held to the same limits', async () => {
    const long = `const o = {}\n o[k] = 1\n console.warn(k)\n return { n: 1 }`
    const child = transpile(`function g({ k }) { ${long} }`, {
      atoms: vm.atoms,
    } as any).ast
    for (const body of [
      'const r = agentRun({ agentId: x, input: { k } })\n return r',
      "const r = runCode({ code: 'x', args: { k } })\n return r",
      'const t = storeProcedure({ ast: x })\n const r = agentRun({ agentId: t, input: { k } })\n return r',
    ]) {
      const at = (options: object) =>
        run(
          body,
          { k: key(300), x: child },
          {
            fuel: 1e5,
            capabilities: {
              code: { transpile: () => child },
              procedures: createProcedureStore(),
            },
            ...options,
          }
        )
      expect([body, (await at({})).error?.message]).toEqual([
        body,
        expect.stringMatching(/300 characters.*maxKeyLength/),
      ])
      const r = await at({ maxKeyLength: 300, maxConsoleLength: 10 })
      expect([body, r.result]).toEqual([body, { n: 1 }])
      expect(r.warnings).toEqual([
        'kkkkkkkkkk… (cut at 10 characters: maxConsoleLength)',
      ])
    }
  })

  it("a run's arguments", async () => {
    const at = async (n: number, options?: object) =>
      (await run('return { n: 1 }', { k: [{ [key(n)]: 1 }] }, options)).error
        ?.message
    expect(await at(256)).toBeUndefined()
    expect(await at(257)).toMatch(/run argument.*257 characters.*maxKeyLength/)
    expect(await at(257, { maxKeyLength: 257 })).toBeUndefined()
  })

  it('memoize and cache: the whole limit is for the key, and not for what the VM puts before it', async () => {
    for (const block of ['memoize', 'cache']) {
      const at = async (n: number, options?: object) =>
        (
          await vm.run(
            {
              op: 'seq',
              steps: [
                {
                  op: block,
                  key: key(n),
                  steps: [{ op: 'return', value: 1 }],
                  result: 'x',
                },
              ],
            } as any,
            {},
            options as any
          )
        ).error?.message
      expect([block, await at(256)]).toEqual([block, undefined])
      expect([block, await at(257)]).toEqual([
        block,
        expect.stringMatching(/257 characters/),
      ])
      expect(await at(16_000, { maxKeyLength: 16_000 })).toBeUndefined()
    }
  })

  it('a refusal ends the run, except for what a server sent', async () => {
    const after = async (body: string) =>
      (
        await run(
          `let n = 0\n try { ${body} } catch (e) { n = 1 }\n return { n }`,
          { k: key(300) }
        )
      ).result
    expect(await after('const o = { [k]: 1 }')).not.toEqual({ n: 1 })
    expect(await after('const o = Object.fromEntries([[k, 1]])')).not.toEqual({
      n: 1,
    })
    expect(await after('const r = give({ k })')).toEqual({ n: 1 })
    // (nor for a text, which a server may have sent)
    expect(await after('const o = JSON.parse(`{"${k}":1}`)')).toEqual({ n: 1 })
  })

  it('a long name of the program itself is no key', async () => {
    const name = 'n'.repeat(480)
    const { ast } = transpile(
      `function f({ x }) { let ${name} = x\n ${name} = ${name} + 1\n return { r: [${name}].map((${name}2) => ${name}2 * 2)[0] } }`
    )
    for (const trace of [true, false]) {
      const r = await vm.run(ast, { x: 1 }, { trace, maxHeapBytes: 1e6 })
      expect(r.error?.message).toBeUndefined()
      expect(r.result).toEqual({ r: 4 })
    }
  })

  it('reading one that cannot be there finds nothing', async () => {
    const r = await run(
      'const o = { a: 1 }\n return { r: o[k], h: Object.hasOwn(o, k) }',
      {
        k: key(300),
      }
    )
    expect(r.result).toEqual({ r: undefined, h: false })
  })

  it('a text in a Set is no key', async () => {
    const r = await run('const xs = new Set([k, k])\n return { n: xs.size }', {
      k: key(3_000),
    })
    expect(r.result).toEqual({ n: 1 })
  })

  it('the option is a whole number, from 1 to 16,000', async () => {
    for (const bad of [0, 1.5, NaN, Infinity, 16_001, '9'])
      expect(
        (await run('return { n: 1 }', {}, { maxKeyLength: bad })).error?.message
      ).toMatch(/Invalid run option maxKeyLength/)
  })

  it('SafeFunction passes it on, and the other', async () => {
    const at = async (options: object): Promise<any> =>
      (
        await SafeFunction({
          body: 'return Object.keys({ [k]: 1 }).length',
          params: ['k'],
          ...options,
        })
      )(key(300))
    expect((await at({})).error?.message).toMatch(/maxKeyLength: 512/)
    expect((await at({ maxKeyLength: 300 })).result).toBe(1)
    expect((await at({ maxConsoleLength: 0 })).error?.message).toMatch(
      /Invalid run option maxConsoleLength/
    )
  })

  it('Eval passes it on, and the other', async () => {
    const code = 'return { n: Object.keys({ [k]: 1 }).length, o: { [k]: 1 } }'
    const at = async (options: object): Promise<any> =>
      Eval({ code, context: { k: key(300) }, ...options })
    expect((await at({})).error?.message).toMatch(/maxKeyLength: 512/)
    expect((await at({ maxKeyLength: 300 })).result.n).toBe(1)
    expect((await at({ maxConsoleLength: 0 })).error?.message).toMatch(
      /Invalid run option maxConsoleLength/
    )
  })
})

describe('a message to the console', () => {
  const most = DEFAULT_MAX_CONSOLE_LENGTH
  const logged = async (call: string, x: unknown, options?: object) => {
    const r: any = await run(`${call}\n return { n: 1 }`, { x }, options)
    return {
      r,
      event: r.trace.find((e: any) => /^console\.(log|warn)$/.test(e.op)),
    }
  }
  const CUT = (n: number) => `… (cut at ${n} characters: maxConsoleLength)`

  for (const level of ['log', 'warn'])
    it(`${level}: as it is up to the most, and then cut`, async () => {
      const call = `console.${level}(x)`
      for (const x of [
        'x'.repeat(most),
        7,
        null,
        true,
        { a: [1, 'b', null], c: {} },
        ['x'.repeat(most - 4)],
      ]) {
        const { r, event } = await logged(call, x)
        expect(r.error).toBeUndefined()
        expect(event.result).toEqual(x)
        if (level === 'warn')
          expect(r.warnings).toEqual([
            typeof x === 'string' ? x : JSON.stringify(x),
          ])
      }
      for (const x of [
        'x'.repeat(most + 1),
        ['x'.repeat(most - 3)],
        { a: Array.from({ length: 10_000 }, (_, i) => ({ i })) },
      ]) {
        const { r, event } = await logged(call, x)
        const text = typeof x === 'string' ? x : JSON.stringify(x)
        expect(r.result).toEqual({ n: 1 })
        expect(event.result).toBe(text.slice(0, most) + CUT(most))
        if (level === 'warn') expect(r.warnings).toEqual([event.result])
      }
      const more = await logged(call, 'x'.repeat(5_000), {
        maxConsoleLength: 5_000,
      })
      expect(more.event.result).toBe('x'.repeat(5_000))
    })

  it('error is Error(): its message is what a program may read, up to 8,192', async () => {
    for (const fail of ['console.error(x)', 'throw new Error(x)']) {
      const r = await run(
        `let n = 0\n try { ${fail} } catch (e) { n = e.length }\n return { n }`,
        { x: 'x'.repeat(8_000) }
      )
      expect([fail, r.result]).toEqual([fail, { n: 8_000 }])
    }
  })

  it('a character of two halves is not cut in two', async () => {
    const { event } = await logged('console.log(x)', '😀'.repeat(20), {
      maxConsoleLength: 9,
    })
    expect(event.result).toBe('😀'.repeat(4) + CUT(9))
  })

  it('reads no more than it needs, of a value that has no end too', () => {
    const a: any = {}
    a.a = a
    expect(jsonStart(a, 12).text).toMatch(/^\{"a":\{"a":\{"/)
    const long = Array.from({ length: 100_000 }, (_, i) => ({ i }))
    expect(jsonStart(long, 512).looked).toBeLessThan(300)
  })

  it('pays for each object before it reads the next', () => {
    // two characters in JSON, and a thousand names to look at, as often as the list has it
    const wide = Object.fromEntries(
      Array.from({ length: 1_000 }, (_, i) => ['k' + i, undefined])
    )
    const list = Array(5_000).fill(wide)
    let paid = 0
    expect(() =>
      jsonStart(list, 100_000, (looked) => {
        paid += looked
        if (paid > 10_000) throw new Error('Out of Fuel')
      })
    ).toThrow('Out of Fuel')
    expect(paid).toBeLessThan(12_000)
  })

  it('holds what it says, and not the text it was cut from', async () => {
    // 200 texts of 200 KB, one at a time: 40 MB, if each cut kept the whole
    const r: any = await run(
      'for (let i = 0; i < 200; i++) { console.warn(`${i}` + x) }\n return { n: 1 }',
      { x: 'x'.repeat(100_000) },
      { fuel: 1e5, maxHeapBytes: 4_000_000 }
    )
    expect(r.error?.message).toBeUndefined()
    expect(r.warnings.length).toBe(200)
  })

  it('the start of a JSON text is what JSON.stringify gives', () => {
    const values: any[] = [
      [],
      {},
      [[]],
      [undefined, null, NaN, -0, 1e21, Infinity],
      { a: undefined },
      { a: undefined, b: 1, c: undefined, d: [] },
      { '"\n\u2028': '\ud800 \\ \u0001', é: ['"'.repeat(40)] },
      [new Date(0), { d: new Date(NaN) }],
      { a: { b: { c: [1, [2, [3]], {}] } }, z: [{}, [], ''] },
    ]
    for (const v of values) {
      const whole = JSON.stringify(v)
      for (let n = 0; n <= whole.length + 2; n++) {
        const { text } = jsonStart(v, n)
        expect(whole.startsWith(text.slice(0, n))).toBe(true)
        // it stops soon after, and only then
        if (text !== whole) expect(text.length).toBeGreaterThan(n)
      }
    }
  })

  it('the option is a whole number, from 1 to 100,000', async () => {
    for (const bad of [0, 1.5, NaN, Infinity, 100_001, '9'])
      expect(
        (await run('return { n: 1 }', {}, { maxConsoleLength: bad })).error
          ?.message
      ).toMatch(/Invalid run option maxConsoleLength/)
  })
})
