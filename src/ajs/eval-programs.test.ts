/**
 * `Eval` and `SafeFunction` run a whole program with `args` and `schemas`, and a snippet stays a snippet:
 * text that closes the function it is put in is refused, and an error says where in the CALLER's text it is.
 */
import { describe, it, expect } from 'bun:test'
import { Eval, SafeFunction, transpile } from '../index'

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

describe('what is a program, and what is a snippet', () => {
  const total = 'function total(n: number): number { return n * RATE }'
  for (const code of [
    `const RATE = 2\n${total}`,
    `// the rate\n/* it is fixed */ const RATE = 2;${total}`,
    `type N = number\nconst RATE = 2\n${total}`,
    `const NAMES = { a: '}' }, RATE = 2\n\nasync ${total.replace(
      ': number {',
      ': Promise<number> {'
    )}`,
    `const S = \`\${1 + 1} function\`; const RATE = 2\n${total}`,
  ])
    it(`a program: ${code.slice(0, 40).replaceAll('\n', ' ')}…`, async () => {
      expect(await Eval({ code, args: { n: 3 } })).toMatchObject({ result: 6 })
    })
  for (const code of [
    'const n = 3; return n * 2',
    "const s = 'function'; return s.length - 2",
    'const xs = [1, 2]; return xs.map((x) => x * 3)[1]',
  ])
    it(`a snippet: ${code}`, async () => {
      expect(await Eval({ code })).toMatchObject({ result: 6 })
    })
  it('a result from `finally` is one like any other', async () => {
    expect(
      await Eval({ code: 'try { return 1 } finally { return 2 }' })
    ).toMatchObject({ result: 2 })
  })
})

describe('an option we do not know is refused, and a limit holds', () => {
  it('in each entry', async () => {
    const wrong = { fule: 1 } as any
    expect((await Eval({ code: '1', ...wrong })).error?.message).toMatch(
      /unknown option 'fule': did you mean 'fuel'/
    )
    expect(SafeFunction({ body: 'return 1', ...wrong })).rejects.toThrow(
      /unknown option 'fule'/
    )
    expect(() =>
      transpile('function f() { return {} }', { maxSourceByte: 1 } as any)
    ).toThrow(/unknown option 'maxSourceByte': did you mean 'maxSourceBytes'/)
  })
  it('maxHeapBytes', async () => {
    const limits = { fuel: 100_000, maxHeapBytes: 1024 * 1024 }
    const body = "const s = 'x'.repeat(4000000); return s.length"
    expect((await Eval({ code: body, ...limits })).error?.message).toBeDefined()
    const fn = await SafeFunction({ body, ...limits })
    expect((await fn()).error?.message).toBeDefined()
    expect(
      await Eval({ code: body, ...limits, maxHeapBytes: 20_000_000 })
    ).toMatchObject({ result: 4_000_000 })
  })
})

describe('a program that ends without a return gives undefined', () => {
  const search = 'for (const x of xs) { if (x > 5) { return x } }'
  const signature = 'function f(xs: number[])'
  for (const code of [
    search,
    `${search}\nreturn`,
    `${signature} { ${search} }`,
    `${signature}: number | undefined { ${search} }`,
    `${signature}: number | undefined { ${search}\nreturn }`,
  ])
    it(code.replaceAll('\n', '; '), async () => {
      expect(await Eval({ code, args: { xs: [1, 9] } })).toMatchObject({
        result: 9,
      })
      const { result, error } = await Eval({ code, args: { xs: [1] } })
      expect([result, error]).toEqual([undefined, undefined])
    })
  it('unless it says it gives something', async () => {
    const code = `${signature}: number { ${search} }`
    const { error } = await Eval({ code, args: { xs: [1] } })
    expect(error?.message).toContain('declared result type')
  })
  for (const returns of [undefined, 'number | undefined'])
    it(`SafeFunction: ${returns}`, async () => {
      const f = await SafeFunction({
        params: ['xs: number[]'],
        body: search,
        returns,
      })
      const { result, error } = await f([1])
      expect([result, error]).toEqual([undefined, undefined])
      expect((await f([9])).result).toBe(9)
    })
})
