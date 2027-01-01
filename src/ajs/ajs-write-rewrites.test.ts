/**
 * A write runs as JavaScript's does, or its refusal names the rewrite, and the rewrite runs (#4918).
 *
 * Field report (tosijs-native, 2026-12-06, writing a stored procedure for service-compris): the
 * author did not know whether AJS allows `r.b = 1`, and the error ("Only simple variable
 * assignment is supported") did not say what to write instead. The callback error already
 * showed its rewrite. An author learns the subset from the compile error, and a model
 * repairing a program has nothing else (#2809).
 *
 * Each row runs the original as plain JavaScript for the expected value. It takes the rewrite
 * out of the AJS error, substitutes it for the refused line, and runs the result on the VM.
 * Asserting only the message's text would pass a rewrite that does not run, or one that runs
 * and computes something else (an object spread over an array does both).
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from './core'
import { AgentVM } from '../vm/ast'

const INPUT = { a: 1, pair: [1, 2], rows: [{ a: 1 }, { a: 2 }] }
const SIG = `input: { a: int, pair: int[], rows: { a: int }[] }`

const refusal = (lines: string[]): string => {
  try {
    transpile(`function f(${SIG}) {\n${lines.join('\n')}\nreturn {}\n}`)
  } catch (e: any) {
    return String(e.message).replace(/ at <source>:\d+:\d+$/, '')
  }
  throw new Error('expected a transpile error')
}

/** The rewrite lines in a refusal: `which` picks the primary or the "for an array" form. */
const rewrite = (message: string, which: 'fix' | 'alt'): string[] => {
  const [fix, alt] = message.split('\nor, for an array:\n')
  if (which === 'alt' && alt === undefined)
    throw new Error(`no array form in: ${message}`)
  // The primary form follows the lead line; the array form follows its own header.
  const lines = which === 'fix' ? fix.split('\n').slice(1) : alt.split('\n')
  return lines.map((l) => l.trim())
}

const runJs = (lines: string[], ret: string) =>
  new Function('input', `${lines.join('\n')}\nreturn ${ret}`)(
    structuredClone(INPUT)
  )

const runAjs = async (lines: string[], ret: string) => {
  const { ast } = transpile(
    `function f(${SIG}) {\n${lines.join('\n')}\nreturn ${ret}\n}`
  )
  const r = await new AgentVM().run(ast, { input: structuredClone(INPUT) })
  if (r.error) throw new Error(r.error.message)
  return r.result
}

type Row = {
  name: string
  before: string[]
  refused: string
  after?: string[]
  ret: string
  which?: 'fix' | 'alt'
  /** what the refusal says. Without it the program runs as it is written (`lower.ts`) */
  says?: RegExp
}

const ROWS: Row[] = [
  {
    name: 'a member (the field report)',
    before: ['let r = { a: input.a }'],
    refused: 'r.b = 1',
    ret: 'r',
  },
  {
    name: 'a nested member',
    before: ['let r = { a: { b: 1, c: 3 } }'],
    refused: 'r.a.b = 2',
    ret: 'r',
  },
  {
    name: 'a string key',
    before: ['let r = { a: 1 }'],
    refused: "r['b'] = input.a",
    ret: 'r',
  },
  {
    name: 'a key that is not a name',
    before: ['let r = { a: 1 }'],
    refused: "r['aria-label'] = 2",
    ret: 'r',
  },
  {
    name: 'a computed key on an object',
    before: ['let r = { a: 1 }', "const k = 'b'"],
    refused: 'r[k] = input.a',
    ret: 'r',
  },
  {
    name: 'a computed key on an array (the alternative)',
    before: ['let xs = [1, 2, 3]', 'const k = 1'],
    refused: 'xs[k] = 5',
    ret: '{ xs }',
  },
  {
    name: 'an index stays an array',
    before: ['let xs = [1, 2, 3]'],
    refused: 'xs[0] = 5',
    ret: '{ xs }',
  },
  {
    name: 'an index inside a member',
    before: ['let r = { xs: [1, 2] }'],
    refused: 'r.xs[1] = 9',
    ret: 'r',
  },
  {
    name: 'a compound operator',
    before: ['let r = { n: 1 }'],
    refused: 'r.n += 2',
    ret: 'r',
  },
  {
    name: 'a logical assignment',
    before: ['let r = { n: null }'],
    refused: 'r.n ??= 2',
    ret: 'r',
    says: /n: r\.n \?\? 2/,
  },
  {
    name: '++ on a member',
    before: ['let r = { n: 1 }'],
    refused: 'r.n++',
    ret: 'r',
  },
  {
    name: 'a destructuring swap reads through a temporary',
    before: ['let a = 1', 'let b = 2'],
    refused: ';[a, b] = [b, a]',
    ret: '{ a, b }',
    says: /no destructuring[\s\S]*const value = \[b, a\]\n {2}a = value\[0\]/,
  },
  {
    name: 'an object destructuring declaration',
    before: [],
    refused: 'const { a, pair } = input',
    ret: '{ a, pair }',
  },
  {
    name: 'an array destructuring declaration',
    before: [],
    refused: 'let [x, , y] = [input.a, 5, 7]',
    ret: '{ x, y }',
  },
  {
    name: 'destructuring in for...of',
    before: ['let total = 0'],
    refused: 'for (const { a } of input.rows) {',
    after: ['total = total + a', '}'],
    ret: '{ total }',
  },
  // The suggestion's own temporary must be a name nothing else has (#4946): these did not compile.
  {
    name: 'the pattern binds `value`',
    before: [],
    refused: 'const [value, b] = [input.a, 5]',
    ret: '{ value, b }',
  },
  {
    name: 'the scope has a `value`, and the pattern a `value2`',
    before: ['const value = 9'],
    refused: 'const [value2, b] = [input.a, 5]',
    ret: '{ value, value2, b }',
  },
  {
    name: 'for...of over a pattern that binds `item`',
    before: ['let total = 0'],
    refused: 'for (const { a: item } of input.rows) {',
    after: ['total = total + item', '}'],
    ret: '{ total }',
  },
]

describe('a write AJS refuses names a rewrite that runs (#4918)', () => {
  for (const row of ROWS)
    it(row.name, async () => {
      const after = row.after ?? []
      if (!row.says) {
        const lines = [...row.before, row.refused, ...after]
        expect(await runAjs(lines, row.ret)).toEqual(runJs(lines, row.ret))
        return
      }
      const message = refusal([...row.before, row.refused, ...after])
      expect(message).toMatch(row.says)
      const expected = runJs([...row.before, row.refused, ...after], row.ret)
      const fixed = [
        ...row.before,
        ...rewrite(message, row.which ?? 'fix'),
        ...after,
      ]
      expect(await runAjs(fixed, row.ret)).toEqual(expected)
    })

  it('a value it cannot render is a placeholder, never a wrong quote', () => {
    expect(
      refusal(['let r = { n: 1 }', 'r.n ??= Math.max(1, input.a)'])
    ).toMatch(/n: r\.n \?\? Math\.max\(…\)/)
    expect(
      refusal(['let a = 1', 'let b = 1', ";[a, b] = storeGet({ key: 'k' })"])
    ).toMatch(/const value = storeGet\(…\)\n {2}a = value\[0\]/)
  })

  it('a target with no rewrite still says what AJS lacks', () => {
    expect(refusal(['let xs = [1]', 'xs.slice(0)[0] ??= 1'])).toMatch(
      /does not change a member in place\. Build a new object or array/
    )
    expect(refusal(['const { a, ...rest } = input'])).toMatch(
      /no destructuring\. Read each value on its own line: const a = obj\.a/
    )
  })
})

/**
 * 0.14.4 review, B2: a suggestion is built before any budget, on the path a host exposes to
 * anyone who can submit AJS (Eval, SafeFunction, transpileCode). Unbounded, an 8 KB member chain
 * made a 16,048,141-character message, and 600 destructured names from a 1000-member chain made
 * 1.2 MB. Every builder must cost a small constant, whatever the source.
 */
describe('a suggested rewrite is bounded, whatever the source (review B2)', () => {
  const chain = (d: number) => 'a' + '.b'.repeat(d)
  const names = (k: number) =>
    Array.from({ length: k }, (_, i) => 'x' + i).join(', ')
  const WORST: Record<string, string> = {
    'member write': `function f() { let a = {}\n${chain(
      4000
    )} ??= 1\n return {} }`,
    '||= on a member': `function f() { let a = {}\n${chain(
      4000
    )} ||= 1\n return {} }`,
    '&&= on a member': `function f() { let a = {}\n${chain(
      4000
    )} &&= 1\n return {} }`,
    'object pattern': `function f() { const a = {}\n const { ${names(
      600
    )}, ...r } = ${chain(1000)}\n return {} }`,
    'array pattern': `function f() { const a = {}\n let x0 = 0\n ;[${names(
      600
    )}] = ${chain(1000)}\n return {} }`,
    'pattern assignment': `function f() { let x0 = 0\n const a = {}\n ;({ ${names(
      600
    )} } = ${chain(1000)})\n return {} }`,
    'for...of pattern': `function f() { const a = {}\n for (const { ${names(
      600
    )}, ...r } of ${chain(1000)}) {}\n return {} }`,
    'long names': `function f() { const x = {}\n const { ${Array(16)
      .fill('q'.repeat(499))
      .map((q, i) => q.slice(2) + i)
      .join(', ')}, ...r } = x\n return {} }`,
  }
  for (const [label, src] of Object.entries(WORST))
    it(`${label}: ${src.length} bytes of source, a message under 1,000 characters`, () => {
      expect(src.length).toBeGreaterThan(5000)
      const t = performance.now()
      let message = ''
      try {
        transpile(src)
      } catch (e: any) {
        message = String(e.message)
      }
      expect(message).toMatch(
        /AJS (does not change a member|has no destructuring)/
      )
      expect(message.length).toBeLessThan(1000)
      // Measured about 2-7ms; it was 65-70ms for the chains. A gross regression only.
      expect(performance.now() - t).toBeLessThan(500)
    })

  it('a short case still gets its rewrite', () => {
    let message = ''
    try {
      transpile(
        `function f() { let r = { a: { b: 1 } }\n r.a.b ??= 2\n return { r } }`
      )
    } catch (e: any) {
      message = String(e.message)
    }
    expect(message).toContain('r = { ...r, a: { ...r.a, b: r.a.b ?? 2 } }')
  })
})
