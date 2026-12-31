/**
 * WHAT A PROGRAM'S TYPES MEAN, once it runs: each row is a type, values it takes and values it refuses, run
 * through `transpile()` and the VM, as an input and as a result. A type that can't be checked is refused when
 * the program is compiled.
 *
 * It can't see a type nobody listed. `parse.test.ts` asks whether TypeScript reads the same type.
 */
import { describe, it, expect } from 'bun:test'
import { s } from 'tosijs-schema'
import { AgentVM } from '../vm/ast'
import { transpile } from './core'

const Order = {
  type: 'object',
  properties: { id: { type: 'string' }, qty: { type: 'integer' } },
  required: ['id'],
}
const Built = s.object({ n: s.number })
const schemas = { Order, Built }
const vm = new AgentVM()

const ROWS: Array<[type: string, takes: unknown[], refuses: unknown[]]> = [
  ['string', ['', 'a'], [1, null]],
  ['number', [0, 1.5], ['1', null]],
  ['int', [0, -3], [1.5, '1']],
  ['uint', [0, 3], [-1, 1.5]],
  ['boolean', [true], [0, 'true']],
  ['null', [null], [0, '']],
  ['string | null', ['a', null], [1]],
  ["null | 'a' | 'b'", ['a', null], ['c', 1]],
  ["'a' | 1", ['a', 1], ['b', 2, null]],
  ['string[]', [[], ['a']], [[1], 'a']],
  ['(string | null)[]', [['a', null]], [[1]]],
  ['Array<int>', [[1]], [[1.5]]],
  ['Record<string, int>', [{}, { a: 1 }], [{ a: 'x' }, []]],
  ['{ [name: string]: int }', [{ a: 1 }], [{ a: 'x' }]],
  ['{ a: int; b?: string }', [{ a: 1 }, { a: 1, b: '' }], [{}, { a: 1, c: 2 }]],
  ['{ a: int } & { b: int }', [{ a: 1, b: 2 }], [{ a: 1 }]],
  ['{ a: { b: int } }', [{ a: { b: 1 } }], [{ a: { b: 'x' } }]],
  ['Readonly<{ a: int }>', [{ a: 1 }], [{ a: 'x' }]],
  ['object', [{ a: 1 }], [1, 'a']],
  ['unknown', [1, 'a', null], []],
  ['Order', [{ id: 'x' }], [{}, { id: 'x', qty: 1.5 }]],
  ['Order[]', [[{ id: 'x' }]], [[{}]]],
  ['Built', [{ n: 1 }], [{ n: 'x' }]],
  ['Named', [{ a: 1 }], [{ a: 'x' }]],
  ['Longer', [{ a: 1, b: 2 }], [{ a: 1 }]],
]
const DECLARED = `type Named = { a: int }
interface Longer extends Named { b: int }
`

describe('a type is checked when the program runs', () => {
  for (const [type, takes, refuses] of ROWS)
    it(type, async () => {
      const programs: Array<[string, any]> = [
        ['input', `function f(x: ${type}) { return { x } }`],
        ['result', `function f(x: unknown): { x: ${type} } { return { x } }`],
        [
          "a helper's result",
          `function h(x: unknown): ${type} { return x }\nfunction f(x: unknown) { const y = h(x)\n return { x: y } }`,
        ],
      ]
      for (const [where, source] of programs) {
        const { ast } = transpile(DECLARED + source, { schemas })
        for (const [values, ok] of [
          [takes, true],
          [refuses, false],
        ] as const)
          for (const x of values) {
            const { error } = await vm.run(ast, { x } as any, { fuel: 1000 })
            expect([where, x, !error]).toEqual([where, x, ok])
          }
      }
    })
})

describe('parameters', () => {
  const run = async (signature: string, args: object, names = 'a, b') =>
    (
      await vm.run(
        transpile(`function f(${signature}) { return { ${names} } }`).ast,
        args as any,
        { fuel: 100 }
      )
    ).result ?? 'refused'
  const refused = expect.objectContaining({ $error: true })

  it('a default holds when nothing is given, and gives the type', async () => {
    expect(await run('a = 5, b = [1]', {})).toEqual({ a: 5, b: [1] })
    expect(await run('a = 5, b = [1]', { a: 1.5 })).toEqual({ a: 1.5, b: [1] })
    expect(await run('a = 5, b = [1]', { a: 'x' })).toEqual(refused)
    expect(await run('a = 5, b = [1]', { b: ['x'] })).toEqual(refused)
  })
  it('= null is anything', async () => {
    expect(await run('a = null, b = null', { a: 'x' })).toEqual({
      a: 'x',
      b: null,
    })
  })
  it('one object taken apart, with its type after it', async () => {
    const signature = '{ a, b = 2 }: { a: string; b?: int }'
    expect(await run(signature, { a: 'x' })).toEqual({ a: 'x', b: 2 })
    expect(await run(signature, { b: 1 })).toEqual(refused)
    expect(await run(signature, { a: 'x', c: 1 })).toEqual(refused)
  })
  it('a member the program does not read is checked too', async () => {
    const signature = '{ a }: { a: string; b: int }'
    expect(await run(signature, { a: 'x', b: 1 }, 'a')).toEqual({ a: 'x' })
    expect(await run(signature, { a: 'x', b: 'y' }, 'a')).toEqual(refused)
    expect(await run(signature, { a: 'x' }, 'a')).toEqual(refused)
  })
})

describe('what cannot be checked is refused, with what to write', () => {
  const REFUSED: Array<[string, RegExp]> = [
    ['0', /0 as a type is that one value\. For any number, write number/],
    ["''", /For any string, write string/],
    ['true', /For any boolean, write boolean$/],
    ["'' | undefined", /For any string, write string/],
    ['[number, number]', /a tuple can't be checked yet/],
    ['() => void', /a function is not data/],
    ['Date', /take a string/],
    ['Map<string, int>', /use Record/],
    ['bigint', /JSON, which has no bigint/],
    ['Tree', /refers to itself/],
    ['Nope', /There is no type 'Nope'/],
    ['Array', /Array takes one type/],
    ['Record<int, int>', /the keys of a Record are string/],
  ]
  for (const [type, why] of REFUSED)
    it(type, () => {
      const source = `type Tree = { of: Tree[] }\nfunction f(x: ${type}) { return { x } }`
      let message = 'accepted'
      try {
        transpile(source)
      } catch (e: any) {
        message = e.bareMessage
      }
      expect(message).toMatch(why)
    })

  it('names that double at each step are stopped, promptly', () => {
    const types = Array.from(
      { length: 40 },
      (_, i) => `type T${i + 1} = { a: T${i}; b: T${i} }`
    )
    const source = `type T0 = int\n${types.join(
      '\n'
    )}\nfunction f(x: T40) { return {} }`
    const t = performance.now()
    expect(() => transpile(source)).toThrow(/the type is too large/)
    expect(performance.now() - t).toBeLessThan(500)
  })
  it('a host cannot give a schema a built-in name, or something that is none', () => {
    for (const bad of [{ string: Order }, { Order: 5 }, { Order: [] }])
      expect(() =>
        transpile('function f() { return {} }', { schemas: bad as any })
      ).toThrow(/schemas: /)
  })
})

describe('the comment above a function describes it', () => {
  const doc = (source: string) => {
    const { description, parameters } = transpile(source).signature
    return [description, parameters.a?.description]
  }
  const F = 'function f(a: int) { return {} }'
  it('JSDoc, and its parameters', () => {
    expect(doc(`/** Adds.\n * @param {int} a - what\n */\n${F}`)).toEqual([
      'Adds.',
      'what',
    ])
  })
  it('Markdown', () => {
    expect(doc(`/*#\n  # Adds\n    a lot\n*/\n// x\n${F}`)[0]).toBe(
      '# Adds\n  a lot'
    )
  })
  it("another's, or one with something between, is not its own", () => {
    for (const before of ['/** no */ type X = int\n', '/** no */ // x\n'])
      expect(doc(before + F)[0]).toBeUndefined()
  })
  it('a first line that names an interpreter ends', () => {
    expect(doc(`#!/usr/bin/env ajs\n/** Adds. */\n${F}`)[0]).toBe('Adds.')
  })
})
