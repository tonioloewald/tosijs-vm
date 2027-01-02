/**
 * A CONDITION GIVEN AS TEXT MEANS WHAT IT MEANS IN A PROGRAM'S SOURCE.
 *
 * The fluent builder reads `.if('a?.b > 1', …)` for itself (`condition.ts`). Each text here is compiled by both, and
 * must come out the same. What the builder doesn't take is an error that shows where: its first parser passed over
 * a character it didn't know, and read `a @ b` as two names.
 */
import { describe, it, expect, spyOn } from 'bun:test'
import { s } from 'tosijs-schema'
import { transpile } from './ajs/core'
import { AgentVM } from './vm/ast'
import { parseCondition } from './condition'

const NAMES = ['a', 'b', 'c', 'user', '$x', '_y']
const vars = Object.fromEntries(NAMES.map((n) => [n, n]))
const compiled = (text: string): unknown => {
  const { ast } = transpile(
    `function f({ ${NAMES.join(
      ', '
    )} }) { if (${text}) { return { yes: 1 } }\n return { yes: 0 } }`
  ) as any
  return ast.steps.find((s: any) => s.op === 'if').condition
}

const SAME = [
  'a',
  'a > 1',
  'a >= 1 && b < 2.5',
  'a === 1',
  'a !== b',
  'a == null',
  'a != null || b',
  '!a',
  '!!a',
  'a > -1',
  '-a + b * c - 2 / 4 % 3 > 0',
  'a - b - c > 0',
  '(a + b) * c > 1',
  'a || b && c',
  '(a || b) && c',
  'a == 1 > 2',
  'a < b == true',
  "a === 'it\\'s' || a === \"two\\n\"",
  "a === 'a.b > c'",
  'user.profile.email',
  'user?.profile.email',
  'user?.profile?.email === null',
  'user.profile?.email && a',
  '(user.profile).email',
  '$x > _y',
  'a\n  && b',
]

describe('a condition as text', () => {
  for (const text of SAME)
    it(`is what the compiler writes: ${JSON.stringify(text)}`, () =>
      expect(parseCondition(text, vars)).toEqual(compiled(text) as any))

  for (const [text, near] of [
    ['a @ b', '@ b'],
    ['a = 1', '= 1'],
    ['a & b', '& b'],
    ['a ? b : c', '? b : c'],
    ['a[0]', '[0]'],
    ['f(a)', '(a)'],
    ['a b', 'b'],
    ['a and b', 'and b'],
    ['(a > 1', ''],
    ['a > 1)', ')'],
    ['a >', ''],
    ['', ''],
    ['a.', ''],
    ['a.1', '1'],
    ['a?.', ''],
    ["a == 'b", "'b"],
    ["a == '\\q'", "\\q'"],
    ['1.2.3 > a', '1.2.3 > a'],
    ['1x > a', '1x > a'],
    ['a ?? b', '?? b'],
  ])
    it(`refuses ${JSON.stringify(text)}, and says where`, () =>
      expect(() => parseCondition(text, vars)).toThrow(
        `Unsupported condition syntax near '${near}' in: ${text}`
      ))

  it('a name stands for the path its vars give', () => {
    expect(parseCondition('n.size > 1', { n: 'counter.value' })).toEqual(
      parseCondition('counter.value.size > 1', { counter: 'counter' })
    )
  })

  it('warns of a name nobody gave, and not of an item or a text', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      parseCondition("item.price > 1 && a == 'nobody'", vars, ['item'])
      parseCondition('a === undefined || a > -Infinity || a == NaN', vars)
      expect(warn).not.toHaveBeenCalled()
      parseCondition('nobody > 1 || constructor', vars)
      expect(String(warn.mock.calls[0]?.[0])).toContain('nobody, constructor')
    } finally {
      warn.mockRestore()
    }
  })

  it('in a program: ?. finds nothing where there is nothing', async () => {
    const vm = new AgentVM({}, { coreAtoms: 'all' })
    const run = (condition: string, u: unknown) =>
      vm.run(
        (vm.Agent as any)
          .varsImport(['u'])
          .if(
            condition,
            { u: 'u' },
            (b: any) => b.varSet({ key: 'x', value: 1 }),
            (b: any) => b.varSet({ key: 'x', value: 0 })
          )
          .return(s.object({ x: s.number }))
          .toJSON(),
        { u }
      )
    expect((await run('u.profile?.email', {})).result).toEqual({ x: 0 })
    expect(
      (await run('u?.profile.email', { profile: { email: 'a@b' } })).result
    ).toEqual({ x: 1 })
    expect((await run('u.profile.email', {})).error?.message).toMatch(
      /Cannot read 'email'/
    )
  })
})
