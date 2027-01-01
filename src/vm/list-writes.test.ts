/**
 * No list the VM holds has an empty slot: each item up to its length is there, and is `undefined` if nothing else.
 *
 * V8 may keep a list with many empty slots as a table, at up to 60 bytes an item where the VM counts 8, and turn the
 * one into the other at a write past its end, a `push` or a `concat`. Three reviews each found another way to it, for
 * a program to hold four times its limit or to stop the host for half a minute. With no such list there is no way.
 * `fillTo` in the runtime fills what a program's write passes over, and the membrane what a host's list leaves out.
 *
 * The rows are paced in both engines. What such a list holds is measured by `engine-bytes.test.ts`.
 */
import { describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { transpile } from '../ajs/core'
import { AgentVM, defineAtom } from './ast'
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
  'a push after each, onto a list that was given its length first': `const x = []
  x[299999] = 0
  x.fill(1, 0, 25000)
  let i = 0
  while (i < n) { x.push(i); x[299000 - i] = i; i++ }`,
  'an item at the end, a pop, and one inside': `const x = []
  x[393211] = 0
  x.fill(1, 0, 25000)
  let i = 0
  while (i < n) { x[x.length] = i; x.pop(); x[30000 + i] = 0; i++ }`,
  'a push, a pop, and one inside': `const x = []
  x[393211] = 0
  x.fill(1, 0, 25000)
  let i = 0
  while (i < n) { x.push(i); x.pop(); x[30000 + i] = 0; i++ }`,
  'one pop after another': `const x = []
  x[999999] = 0
  x.fill(1, 0, 70000)
  let i = 0
  while (i < n) { x.pop(); x.pop(); x.pop(); x.pop(); i++ }`,
  'an item at the end of a long list': `const x = []
  x[999999] = 0
  let i = 0
  while (i < n) { x[x.length] = i; i++ }`,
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

/** What a program makes, seen by the host as the VM holds it: `look` gets the list, before it crosses out. */
async function held(body: string, args: object = { given: [] }) {
  const look = defineAtom(
    'look',
    { type: 'object', properties: {} } as any,
    { type: 'object', properties: {} } as any,
    async () => ({ 2: 'from an atom', length: 3 }),
    { docs: 'a host atom' }
  )
  const { ast } = transpile(`function f({ given }) { ${body} }`)
  return new AgentVM({ look }).run(ast, args)
}
const keysOf = (v: unknown[]) => Object.keys(v).length

describe('a list has every item up to its length', () => {
  const sparse = (n: number) => {
    const list: unknown[] = []
    list[n] = { a: 1 }
    return list
  }
  for (const [row, body] of Object.entries({
    'written by index': 'const x = [1]\n x[9] = 2\n const y = x',
    'written far away': 'const x = [1]\n x[5000] = 2\n const y = x',
    'by Object.assign': "const y = Object.assign([], { '7': 1, '3': 2 })",
    'by Object.assign, far away':
      "const y = Object.assign([1], { '7000': 1, '3': 2 })",
    "a host's": 'const y = given',
    "a host's, copied": 'const y = given.slice(1)',
    "a host's, assigned": 'const y = Object.assign([], given)',
    'an empty place in a literal': 'const y = [1, , 3, ,]',
  }))
    for (const n of [5, 4000])
      it(`${row} (${n})`, async () => {
        // the number of names is taken inside too, where no membrane has filled it
        const r = await held(
          `${body}\n return { y, n: Object.keys(y).length }`,
          { given: sparse(n) }
        )
        expect(r.error).toBeUndefined()
        const { y, n: inside } = r.result as any
        expect(y.length).toBeGreaterThan(2)
        expect([inside, keysOf(y)]).toEqual([y.length, y.length])
      })
  it('with what JavaScript has in the places that were written', async () => {
    const body = `const x = [1, 2]
      x[2000] = 3
      Object.assign(x, { 5: 4 }, { 3000: 5 }, x)
      x[0] = 9
      return { n: x.length, x: x.filter((v) => v), at: x.indexOf(5), gap: x[1000] === undefined }`
    const r = await held(body)
    expect(r.error?.message).toBeUndefined()
    expect(r.result).toEqual(new Function(body)())
  })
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
