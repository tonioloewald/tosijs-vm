/**
 * `Error(message)` keeps a computed message (#3982).
 *
 * The atom read `step.args[0]` without resolving it. A literal message survived only because v2
 * writes a literal as a bare string; `Error('bad ' + x)`, `Error(msg)` and a template arrived as
 * expression nodes, and `String(node)` is '[object Object]'. Now the argument is resolved. A
 * string, number or boolean is the message; anything else is refused by name rather than coerced,
 * because ToString on a guest object is an unbudgeted allocation the VM refuses everywhere else.
 *
 * Rows run transpile() output, as CLAUDE.md asks of VM tests.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from '../ajs/core'
import { AgentVM } from './ast'

const vm = new AgentVM()
const caught = async (raise: string, args: Record<string, unknown> = {}) => {
  const { ast } = transpile(`function f({ x = 'y', n = 0 }) {
  try {
    ${raise}
  } catch (e) {
    return { m: e }
  }
  return { m: 'not raised' }
}`)
  return (await vm.run(ast, args, { fuel: 200 })).result?.m
}

describe('Error() keeps its message', () => {
  it('a literal', async () => {
    expect(await caught(`Error('bad x')`)).toBe('bad x')
  })
  it('a concatenation', async () => {
    expect(await caught(`Error('bad ' + x)`, { x: 'input' })).toBe('bad input')
  })
  it('a template', async () => {
    expect(await caught('Error(`bad ${x}`)', { x: 'input' })).toBe('bad input')
  })
  it('a variable', async () => {
    expect(await caught(`const msg = 'from a variable'\n    Error(msg)`)).toBe(
      'from a variable'
    )
  })
  it('a number', async () => {
    expect(await caught(`Error(n)`, { n: 42 })).toBe('42')
  })
  it('no argument', async () => {
    expect(await caught(`Error()`)).toBe('Error')
  })
  it('an object is refused by name, not coerced', async () => {
    expect(await caught(`const o = { a: 1 }\n    Error(o)`)).toMatch(
      /Error\(\) takes a string/
    )
  })
  it('uncaught, the run reports the computed message', async () => {
    const { ast } = transpile(`function f({ x = 'y' }) { Error('bad ' + x) }`)
    const r = await vm.run(ast, { x: 'input' }, { fuel: 100 })
    expect(r.error?.message).toBe('bad input')
  })
})

/**
 * `Error()` inside an expression raises as the statement does (board #4098). It had a rule of its
 * own for the message (a number was 'Error'), and it recorded the error and went on evaluating:
 * the `return` around it then gave a result, a `try` never caught it, and the run reported none.
 */
describe('Error() inside an expression is the same Error()', () => {
  const both: Array<[string, Record<string, unknown>, string | RegExp]> = [
    [`Error('bad ' + x)`, { x: 'input' }, 'bad input'],
    [`Error(n)`, { n: 42 }, '42'],
    [`Error(n == 0)`, {}, 'true'],
    [`Error()`, {}, 'Error'],
    [`Error(null)`, {}, 'Error'],
    [`Error([n])`, {}, /Error\(\) takes a string message, not an array/],
    [`Error({ a: n })`, {}, /Error\(\) takes a string message, not an object/],
  ]
  for (const [call, args, message] of both)
    for (const [where, code] of [
      ['as a statement', call],
      ['in an operand', `const v = 1 + ${call}`],
      ['in a returned object', `return { m: 'returned', v: ${call} }`],
      ['in a branch', `const v = n == n ? ${call} : 1`],
      ['in a condition', `if (${call}) { return { m: 'ran on' } }`],
      ['in a callback', `const v = [1].map((i) => i + ${call})`],
    ])
      it(`${call} ${where}`, async () => {
        const m = await caught(code, args)
        if (typeof message === 'string') expect(m).toBe(message)
        else expect(m).toMatch(message)
      })

  it('uncaught in a return, it is the result and the error', async () => {
    const { ast } = transpile(`function f() { return { v: Error('x') } }`)
    const r = await vm.run(ast, {}, { fuel: 100 })
    expect(r.error?.message).toBe('x')
    expect(r.error?.op).toBe('Error')
    expect(r.result).toBe(r.error)
  })

  it('nothing after it in the expression is evaluated', async () => {
    const { ast } = transpile(`function f() {
  const xs = []
  try {
    const v = [Error('first'), xs.push(1)]
  } catch (e) {
    return { e, n: xs.length }
  }
  return { e: 'not raised' }
}`)
    expect((await vm.run(ast, {}, { fuel: 100 })).result).toEqual({
      e: 'first',
      n: 0,
    })
  })

  it('a branch not taken raises nothing', async () => {
    const { ast } = transpile(
      `function f({ n = 1 }) { return { v: n == 0 ? Error('zero') : n } }`
    )
    const r = await vm.run(ast, {}, { fuel: 100 })
    expect(r.error).toBeUndefined()
    expect(r.result).toEqual({ v: 1 })
  })

  it('in a helper, the caller catches it', async () => {
    const { ast } =
      transpile(`function half(n) { return n == 0 ? Error('zero') : n / 2 }
function f() {
  try {
    const v = half(0)
    return { v }
  } catch (e) {
    return { e }
  }
}`)
    expect((await vm.run(ast, {}, { fuel: 100 })).result).toEqual({ e: 'zero' })
  })
})
