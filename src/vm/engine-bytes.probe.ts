/**
 * Runs one program to its heap limit, and prints how many times the limit the engine then holds.
 * A probe for `engine-bytes.test.ts`, run in a process of its own on Node and on Bun:
 * `node --expose-gc probe.js <ast.js> <programs.json> <name>`.
 */
import { readFileSync } from 'node:fs'

const [vmFile, programs, name, limit] = process.argv.slice(2)
const bun = (globalThis as any).Bun
const heap = bun ? await import('bun:jsc' as string) : undefined
const used = () => {
  for (let i = 0; i < 3; i++) bun ? bun.gc(true) : (globalThis as any).gc()
  return heap ? heap.heapStats().heapSize : process.memoryUsage().heapUsed
}

const { AgentVM, defineAtom } = await import(vmFile)
const LIMIT = Number(limit)
const input = { type: 'object', properties: { i: { type: 'number' } } }
let turns = 0
let held = 0
const tick = defineAtom(
  'tick',
  input,
  undefined,
  async ({ i }: any) => void (turns = i),
  { cost: 0 }
)
const measure = defineAtom(
  'measure',
  input,
  undefined,
  async () => void (held = used()),
  { cost: 0 }
)
const vm = new AgentVM({ tick, measure }, { coreAtoms: 'all' })
const ast = JSON.parse(readFileSync(programs, 'utf8'))[name]
const run = (n: number) =>
  vm.run(
    ast,
    { n, text: '{"1000":1}', nums: Array.from({ length: 1000 }, (_, i) => i) },
    {
      fuel: 1e9,
      maxHeapBytes: LIMIT,
      timeoutMs: 60_000,
      capabilities: { random: { next: Math.random } },
    }
  )

// to the limit, for how many turns that is, and again to just short of it, where it is measured
await run(50)
const full = await run(1e9)
const most = turns
// The middle of three: an engine now and then keeps megabytes of finished work through a collection,
// which counts against one reading, before the run or in it. What the run holds is there every time.
const readings: number[] = []
let error: string | undefined
for (let i = 0; i < 3; i++) {
  await new Promise((f) => setTimeout(f, 20))
  const before = used()
  const again = await run(Math.floor(most * 0.95))
  error ??= again.error?.message
  readings.push((held - before) / (LIMIT * 0.95))
}
console.log(
  JSON.stringify({
    turns: most,
    stopped: full.error?.message.slice(0, 19),
    error,
    times: readings.sort((a, b) => a - b)[1],
  })
)
