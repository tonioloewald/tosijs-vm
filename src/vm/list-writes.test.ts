/**
 * A list that is written far past its end stays a list.
 *
 * V8 keeps a list whose items stand far apart as a table, at 60 bytes an item where the VM counts 8, and turns the
 * whole of a long one into that when one item is written 1,024 places past the room it has. Then it turns it back at
 * the next write. So `Object.assign`, the one way a program writes past an end, sets the length first
 * (`chargeAssign`).
 *
 * The rows are paced in both engines. What such a list holds is measured by `engine-bytes.test.ts`.
 */
import { describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { transpile } from '../ajs/core'
import { AgentVM } from './ast'
import { PACE_TAG, withinPace } from './pace-verdict.probe'

const CEILING_US = 100
const LIST = `const x = []
  x[299999] = 0
  x.fill(1)
  let i = 0`
/** Each takes `n` turns over a list of 300,000. */
const ROWS: Record<string, string> = {
  'past the end, and back': `${LIST}
  while (i < n) { const end = x.length; x[end + 1100] = i; x[end + 2] = i; i++ }`,
  'many in one Object.assign': `${LIST}
  const far = {}
  while (i < n) { far[300000 + i * 2200 + 1100] = i; far[300000 + i * 2200 + 2] = i; i++ }
  Object.assign(x, far)`,
  'a push after each, onto a list that is mostly holes': `const x = []
  x[299999] = 0
  x.fill(1, 0, 25000)
  let i = 0
  while (i < n) { x.push(i); x[299000 - i] = i; i++ }`,
}
const programs = Object.fromEntries(
  Object.entries(ROWS).map(([row, body]) => [
    row,
    transpile(`function f(n: number) { ${body}\n return { n: x.length } }`).ast,
  ])
)
/** Microseconds a unit of fuel buys, for turns alone. Self-contained: `node` is sent its text. */
const MEASURE = `(async ({ AgentVM, programs }) => {
  const out = {}
  const vm = new AgentVM()
  for (const [row, ast] of Object.entries(programs)) {
    const at = async (n) => {
      const t = performance.now()
      const r = await vm.run(ast, { n }, { fuel: 1e6 })
      return { ms: performance.now() - t, fuel: r.fuelUsed, error: r.error?.message }
    }
    await at(5)
    // a pause of the machine is not a pace: the quickest of three readings counts
    let us = Infinity, error
    for (let i = 0; i < 3 && us >= ${CEILING_US}; i++) {
      const few = await at(5), more = await at(65)
      error = few.error ?? more.error
      us = Math.min(us, (Math.max(0, more.ms - few.ms) * 1000) / (more.fuel - few.fuel))
    }
    out[row] = { us, error }
  }
  return out
})`
function judge(read: Record<string, { us: number; error?: string }>) {
  expect(Object.keys(read)).toEqual(Object.keys(ROWS))
  if (process.env.LIST_PACE_STATS) console.log(read)
  expect(
    Object.entries(read).filter(
      ([, r]) => r.error || !withinPace(r.us, CEILING_US)
    )
  ).toEqual([])
}

describe(`a write past a list's end keeps to the pace of fuel${PACE_TAG}`, () => {
  it('on Bun', async () => {
    judge(await new Function(`return ${MEASURE}`)()({ AgentVM, programs }))
  }, 120_000)
  const dist = join(import.meta.dir, '../../dist/ast.js')
  it.skipIf(!existsSync(dist) && !process.env.CI)(
    'in a real node, against dist/',
    async () => {
      const proc = Bun.spawn(['node', '--input-type=module', '-'], {
        stdin: new Blob([
          `const { AgentVM } = await import(${JSON.stringify(dist)})
          console.log(JSON.stringify(await ${MEASURE}({ AgentVM, programs: ${JSON.stringify(
            programs
          )} })))`,
        ]),
        stdout: 'pipe',
        stderr: 'inherit',
      })
      judge(JSON.parse(await new Response(proc.stdout).text()))
    },
    120_000
  )
})

it('the list is what JavaScript would have', async () => {
  const body = `const x = [1, 2]
    x[2000] = 3
    Object.assign(x, { 5: 4 }, { 3000: 5 }, x)
    x[0] = 9
    return { n: x.length, keys: Object.keys(x), x: x.filter((v) => v) }`
  const { result } = await new AgentVM().run(
    transpile(`function f() { ${body} }`).ast,
    {}
  )
  expect(result).toEqual(new Function(body)())
})
it('a list that has no room for it is left as it was', async () => {
  const { ast } = transpile(`function f() {
    const x = [1]
    try { x[900000] = 1 } catch (e) {}
    return { n: x.length }
  }`)
  const { result, error } = await new AgentVM().run(
    ast,
    {},
    { maxHeapBytes: 1e6 }
  )
  expect(result?.n ?? error?.message).not.toBe(900_001)
})
