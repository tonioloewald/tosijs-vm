/**
 * Fills runs with random programs to their heap limit, and prints what the engine holds against it.
 * A probe for `memory-search.test.ts`, in a process of its own on Node and on Bun:
 * `node --expose-gc probe.mjs <ast.js> <programs.json> <part> <parts>`.
 */
import { readFileSync } from 'node:fs'

const [vmFile, programs, part, parts] = process.argv.slice(2)
const bun = (globalThis as any).Bun
const heap = bun ? await import('bun:jsc' as string) : undefined
const used = () => {
  for (let i = 0; i < 2; i++) bun ? bun.gc(true) : (globalThis as any).gc()
  return heap ? heap.heapStats().heapSize : process.memoryUsage().heapUsed
}

const { AgentVM, defineAtom } = await import(vmFile)
const LIMIT = 1 << 20
const input = { type: 'object', properties: { i: { type: 'number' } } }
let turns = 0
let held = 0
const atom = (name: string, does: (i: number) => void) =>
  defineAtom(name, input, undefined, async ({ i }: any) => does(i), { cost: 0 })
const vm = new AgentVM(
  {
    tick: atom('tick', (i) => void (turns = i)),
    measure: atom('measure', () => void (held = used())),
  },
  { coreAtoms: 'all' }
)
const all = JSON.parse(readFileSync(programs, 'utf8'))
const args = {
  text: 'lorem ipsum dolor '.repeat(20),
  text2: '{"1000":1,"b":[1.5,{"77":2}]}',
  nums: Array.from({ length: 200 }, (_, i) => i),
}
// fuel for the programs that reach the limit, which most do in a tenth of it
const run = (ast: any, n: number) =>
  vm.run(
    ast,
    { ...args, n },
    { fuel: 2e4, maxHeapBytes: LIMIT, timeoutMs: 20_000 }
  )

const readings: Array<{ seed: string; times: number }> = []
for (const seed of Object.keys(all).filter((_, i) => i % +parts === +part)) {
  const ast = all[seed]
  await run(ast, 5)
  turns = 0
  const full = await run(ast, 1e9)
  const most = turns
  // a program that spends its fuel first, or whose one value is most of the limit, says nothing
  if (!/^Heap limit/.test(full.error?.message ?? '') || most < 20) continue
  const read = async () => {
    await new Promise((f) => setTimeout(f, 5))
    const before = used()
    await run(ast, Math.floor(most * 0.95))
    return (held - before) / (LIMIT * 0.95)
  }
  let times = await read()
  // an engine now and then keeps finished work through a collection: the middle of three
  if (times > 1.7 || times < 0)
    times = [times, await read(), await read()].sort((a, b) => a - b)[1]
  readings.push({ seed, times })
}
console.log(JSON.stringify(readings))
