/**
 * A step costs the same at any scope depth, and nesting never reaches the host stack (0.14.4
 * security review M12).
 *
 * Each scope forwarded `error` to its parent, so a read walked the nesting: O(depth) per step,
 * 0.6 ms per fuel at 8 KB of nesting. Now each forwards straight to the context that owns it.
 * Made fast, the steps stopped yielding, and a descent through 600 nested blocks overflowed
 * Node's stack (the old slowness had hidden it); an await every STACK_BREAK_EVERY levels now
 * unwinds the chain. The compiler takes 100 levels at most, so the rest are put in by hand, up to what
 * a program may have: 1,000 levels, and a block is two.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from '../ajs/core'
import { AgentVM } from './ast'

const nested = (d: number) => {
  const { ast } = transpile(
    'function f(x) { let i = 0\n while (i < 1000) { i = i + 1\n { } }\n return { i } }'
  )
  const loop: any = (ast.steps as any[]).find((step) => step.op === 'while')
  const inner = loop.body.at(-1)
  expect(inner.op).toBe('scope')
  let block = inner
  for (let i = 1; i < d; i++) block = { ...inner, steps: [block] }
  loop.body[loop.body.length - 1] = block
  return ast
}

const msPerFuel = async (d: number) => {
  const ast = nested(d)
  const t = performance.now()
  const r = await new AgentVM().run(
    ast,
    { x: 1 },
    { fuel: 3000, timeoutMs: 60_000 }
  )
  expect(r.error?.message).toBe('Out of Fuel')
  return (performance.now() - t) / r.fuelUsed
}

describe('scope depth', () => {
  it('a step costs the same at depth 490 as at depth 50', async () => {
    await msPerFuel(50) // warm
    const shallow = await msPerFuel(50)
    const deep = await msPerFuel(490)
    // measured: equal within noise; on 0.14.4 the deep run was ~25 times slower per fuel
    expect(deep).toBeLessThan(Math.max(shallow * 4, 0.05))
  })

  it('490 nested blocks in a loop neither overflow the host stack nor are refused', async () => {
    const r = await new AgentVM().run(
      nested(490),
      { x: 1 },
      { fuel: 3000, timeoutMs: 60_000 }
    )
    expect(r.error?.message).toBe('Out of Fuel')
  })
})
