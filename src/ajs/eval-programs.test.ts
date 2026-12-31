/**
 * `Eval` and `SafeFunction` run a whole program with `args` and `schemas`, and a snippet stays a snippet:
 * text that closes the function it is put in is refused, and an error says where in the CALLER's text it is.
 */
import { describe, it, expect } from 'bun:test'
import { Eval, SafeFunction } from '../index'

const Line = {
  type: 'object',
  properties: { price: { type: 'number' }, qty: { type: 'integer' } },
  required: ['price', 'qty'],
}
const total = `function total(rate: number, lines: Line[]): { net: number } {
  const net = lines.reduce((sum, line) => sum + line.price * line.qty, 0)
  return { net: net * rate }
}`
const lines = [{ price: 2, qty: 3 }]

describe('Eval, of a program', () => {
  const run = (code: string, args: object) =>
    Eval({ code, args: args as any, schemas: { Line } })
  it('runs its last function with args', async () => {
    const r = await run(total, { rate: 2, lines })
    expect([r.result, r.error]).toEqual([{ net: 12 }, undefined])
  })
  it('refuses inputs and results that are not of their types', async () => {
    expect((await run(total, { rate: '2', lines })).error?.message).toMatch(
      /rate: Expected number/
    )
    expect((await run(total, { rate: 2, lines: [{}] })).error?.message).toMatch(
      /Input validation failed/
    )
    expect(
      (await run('function f(): int { return 1.5 }', {})).error?.message
    ).toMatch(/declared result/)
  })
  it('gives any value back, not only an object', async () => {
    const f = (type: string, value: string) =>
      run(`function f(): ${type} { return ${value} }`, {})
    expect((await f('int', '3')).result).toBe(3)
    expect((await f('string[]', "['a']")).result).toEqual(['a'])
    expect((await f('string | null', 'null')).result).toBe(null)
    const absent = await f('string | undefined', 'undefined')
    expect([absent.result, absent.error]).toEqual([undefined, undefined])
  })
  it('one that begins with a type, a comment or async is a program too', async () => {
    for (const before of [
      'type A = int\n',
      'interface A { a: int }\n',
      '// x\n',
      'async ',
    ])
      expect(
        (await run(`${before}function f(x: int) { return x }`, { x: 1 })).result
      ).toBe(1)
  })
})

describe('Eval, of a snippet', () => {
  it('reads args and context by name', async () => {
    expect(
      (await Eval({ code: 'a + b', args: { a: 1 }, context: { b: 2 } })).result
    ).toBe(3)
    expect((await Eval({ code: 'type + 1', args: { type: 2 } })).result).toBe(3)
  })
  it('text that closes the function it is put in is refused', async () => {
    for (const code of [
      '1) } function evil() { return (2',
      'return 1 } } function evil() { { return 2',
      'return 1 } { return 2',
      '1) } { (2',
    ]) {
      const r = await Eval({ code })
      expect([code, r.result, r.error !== undefined]).toEqual([
        code,
        undefined,
        true,
      ])
    }
  })
  it('an error says where in the snippet it is', async () => {
    const at = async (code: string) =>
      (await Eval({ code })).error?.message.match(/<source>:(\d+:\d+)/)?.[1]
    expect(await at('1 +\n  nope')).toBe('2:2')
    expect(await at('const a = 1\nreturn nope')).toBe('2:7')
    expect(await at('1 +')).toBe('1:3')
  })
  it('statements that give nothing back are told to', async () => {
    expect((await Eval({ code: 'const a = 1\na' })).error?.message).toMatch(
      /end with `return …`/
    )
  })
})

describe('SafeFunction', () => {
  it('takes types, defaults and a result type', async () => {
    const f = await SafeFunction({
      body: 'return lines.length * k // a comment ends here',
      params: ['lines: Line[]', 'k = 3'],
      returns: 'int',
      schemas: { Line },
    })
    expect((await f(lines)).result).toBe(3)
    expect((await f(lines, 5)).result).toBe(5)
    expect((await f(lines, 0.5)).error?.message).toMatch(/declared result/)
    expect((await f([{}])).error?.message).toMatch(/Input validation failed/)
  })
  it('a body that closes its function is refused', async () => {
    await expect(
      SafeFunction({ body: 'return 1 } function g() { return 2' })
    ).rejects.toThrow(/Unexpected '}'/)
  })
  it('a parameter is a name', async () => {
    await expect(
      SafeFunction({ body: 'return a', params: ['{ a }'] })
    ).rejects.toThrow(/A parameter of a SafeFunction is a name/)
  })
})
