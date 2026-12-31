/**
 * An AJS helper's declared result is enforced, as the entry's is (decided 2026-11-14: "if you
 * define your function to emit X we should verify we do or emit an error"). `h(x): ''` was
 * accepted and ignored. A mismatch raises an Error naming the helper (catchable, like any
 * Error); a callback's own `return` inside the helper is not checked against it; a helper with
 * no annotation is unchanged. Rows run transpile() output.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from './core'
import { AgentVM } from '../vm/ast'

const run = async (src: string) => {
  const r = await new AgentVM().run(transpile(src).ast, {}, { fuel: 1000 })
  return r.error ? { error: r.error.message } : { result: r.result }
}

describe("a helper's declared result", () => {
  it('a matching value passes through', async () => {
    expect(
      await run(
        `function h(x): string { return x }
function f({}) { let a = h('ok')
 return { a } }`
      )
    ).toEqual({ result: { a: 'ok' } })
  })
  it('a mismatch is an error naming the helper', async () => {
    expect(
      (
        await run(
          `function h(x): string { return x }
function f({}) { let a = h(5)
 return { a } }`
        )
      ).error
    ).toMatch(
      /helper h returned a value that does not match its declared result/
    )
  })
  it('the error is catchable', async () => {
    expect(
      await run(
        `function h(x): string { return x }
function f({}) { try { let a = h(5) } catch (e) { return { caught: true } }
 return {} }`
      )
    ).toEqual({ result: { caught: true } })
  })
  it('an object result is checked member by member', async () => {
    const src = (v: string) =>
      `function h(): { n: int } { return ${v} }\nfunction f({}) { let r = h()\n return { r } }`
    expect((await run(src('{ n: 3 }'))).result).toEqual({ r: { n: 3 } })
    expect((await run(src("{ n: 'x' }"))).error).toMatch(/helper h/)
  })
})

describe('what is not checked (the other direction)', () => {
  it("a callback's return inside the helper is the callback's own", async () => {
    expect(
      await run(
        `function h(xs): int { let ys = xs.map((x) => { return x + 'a' })
 return ys.length }
function f({}) { let n = h([1, 2])
 return { n } }`
      )
    ).toEqual({ result: { n: 2 } })
  })
  it('a helper with no annotation returns anything', async () => {
    expect(
      await run(
        `function h(x) { return x }\nfunction f({}) { let a = h(5)\n return { a } }`
      )
    ).toEqual({ result: { a: 5 } })
  })
})

describe("a helper's declared result is compiled once, however many returns it has", () => {
  it('the AST grows with the source, not with returns × schema', () => {
    const size = (k: number) => {
      const type =
        '{ ' +
        Array.from({ length: k }, (_, i) => `k${i}: number`).join(', ') +
        ' }'
      const src = `function h(x: number): ${type} {\n${'  return 1\n'.repeat(
        k * 2
      )}}\nfunction g() { const r = h(1)\n return { r } }`
      return { src: src.length, ast: JSON.stringify(transpile(src).ast).length }
    }
    const small = size(25)
    const large = size(100)
    // Source ×4; the AST was ×14 (returns × schema). Linear now: about ×5.
    expect(large.ast / small.ast).toBeLessThan(8)
    expect(large.ast).toBeLessThan(large.src * 60)
  })

  it('still refuses a return that does not match', async () => {
    const { ast } = transpile(`function h(x: int): { n: int } {
  if (x > 1) { return { n: 'no' } }
  return { n: x }
}
function g(input: { x: int }) { const r = h(input.x)
 return { r } }`)
    const ok = await new AgentVM().run(ast, { input: { x: 1 } })
    expect(ok.result).toEqual({ r: { n: 1 } })
    const bad = await new AgentVM().run(ast, { input: { x: 2 } })
    expect(String(bad.error?.message)).toMatch(
      /does not match its declared result/
    )
  })
})

describe('a declared result that cannot be checked is refused, never read as any (0.14.4 security review L1)', () => {
  // Too deep to read, it silently became any, so the contract checked nothing.
  const deep = `{ v: ${'('.repeat(20000)}number${')'.repeat(20000)} }`
  it("the agent's declared result", () => {
    expect(() =>
      transpile(`function f(x: number): ${deep} { return { v: 1 } }`)
    ).toThrow(/Nested more than 100 deep/)
  })
  it("a helper's declared result", () => {
    expect(() =>
      transpile(`function h(x: number): ${deep} { return { v: 1 } }
function f() { const r = h(1)
 return { r } }`)
    ).toThrow(/Nested more than 100 deep/)
  })
  it('a helper that returns nothing may say so', async () => {
    const { ast } = transpile(`function h(x: number): void { console.log(x) }
function f() { h(1)
 return { done: true } }`)
    expect(ast.op).toBe('seq')
  })
})
