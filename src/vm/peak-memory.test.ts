/**
 * WHAT ONE CALL USES BEFORE IT IS REFUSED.
 *
 * A call is refused by what it would build, worked out from its arguments. That working out is ours,
 * and nothing counts it: a list for each `{` of a text took half a gigabyte to price a `JSON.parse`,
 * at no fuel, as often as the program cared to catch the refusal. `engine-bytes` and `memory-search`
 * look at what a run HOLDS, and can't see this.
 *
 * So each row runs in a process of its own, twice: at 64 MB, where these were found, with a heap of
 * 250 MB on Node; and at the default ceiling, its text cut in proportion, with the 96 MB that a host of
 * 128 MB leaves. Node dies if it needs more; Bun can't be given one, so its peak is compared with that of the same program
 * over plain text. Node reads `dist/`: build first. Not timed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { transpile } from '../ajs/core'
import { MAX_HEAP_BYTES } from './runtime'
import { ownPeak } from './own-peak.probe'

const DIST = join(import.meta.dir, '..', '..', 'dist', 'ast.js')

const PARSE = `function f({ text, times }) {
  let refused = 0
  for (const t of times) {
    try { const o = JSON.parse(text) } catch (e) { refused = refused + 1 }
  }
  return { refused }
}`
/**
 * A program, the `text` it is given (a JavaScript expression, where `share` is the ceiling's share of
 * 64 MB), and how often it does it.
 */
const ROWS: Record<string, [source: string, text: string, times: number]> = {
  'JSON.parse of braces, refused by length': [
    PARSE,
    "'{'.repeat(8e6 * share)",
    5,
  ],
  'JSON.parse of braces that fit': [PARSE, "'{'.repeat(3.5e6 * share)", 5],
  'JSON.parse of number-like names, never closed': [
    PARSE,
    `'{"1":'.repeat(8e5 * share)`,
    5,
  ],
  'JSON.parse of number-like names in one object': [
    PARSE,
    `'{' + '"1":1,'.repeat(6e5 * share)`,
    5,
  ],
  'JSON.parse of escaped quotes': [
    PARSE,
    `'"' + '\\\\"'.repeat(1.7e6 * share)`,
    5,
  ],
  'Object.assign from one object, two hundred times': [
    `function f({ times }) {
      const pairs = times.map((i) => [i, i])
      const from = Object.fromEntries(pairs)
      try { Object.assign({}, ${'from, '.repeat(
        200
      )} {}) } catch (e) { return { refused: 1 } }
      return { refused: 0 }
    }`,
    "''",
    50_000,
  ],
}
/** Each ceiling, and the heap Node gets with it, in MB. */
const CEILINGS: [name: string, ceiling: number, nodeHeap: number][] = [
  ['at 64 MB', 64 * 2 ** 20, 250],
  ['at the default', MAX_HEAP_BYTES, 96],
]

const PROBE = `
const [vmFile, astText, text, times, ceiling] = process.argv.slice(2)
const share = +ceiling / 2 ** 26
const { AgentVM } = await import(vmFile)
const args = { text: new Function('share', 'return ' + text)(share), times: Array.from({ length: +times }, (_, i) => i) }
const r = await new AgentVM().run(JSON.parse(astText), args, { fuel: 1e6, timeoutMs: 60000, argsMaxBytes: 1e8, maxHeapBytes: +ceiling })
const peak = (${ownPeak.toString()})()
console.log(JSON.stringify({ result: r.result, error: r.error?.message, peak }))
`
let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'peak-memory-'))
  writeFileSync(join(dir, 'probe.mjs'), PROBE)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

async function reading(
  command: string[],
  row: [string, string, number],
  ceiling: number
) {
  const { ast } = transpile(row[0]) as any
  ast.inputSchema = undefined
  const proc = Bun.spawn(
    [
      ...command,
      join(dir, 'probe.mjs'),
      DIST,
      JSON.stringify(ast),
      row[1],
      // a list of many times is the size of what it builds; a few are how often
      String(row[2] > 5 ? Math.floor((row[2] * ceiling) / 2 ** 26) : row[2]),
      String(ceiling),
    ],
    { stdout: 'pipe', stderr: 'pipe', timeout: 60_000 }
  )
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  if (!out.trim()) throw new Error(`it died: ${err.slice(0, 600)}`)
  return JSON.parse(out) as { result: any; error?: string; peak: number }
}

describe('a call uses little before it is refused', () => {
  for (const engine of ['node', process.execPath])
    it(`the reading sees what a process holds (${
      engine === 'node' ? 'node' : 'Bun'
    }, apparatus)`, async () => {
      const peakOf = async (mb: number) => {
        const p = Bun.spawn(
          [
            engine,
            '-e',
            `const held = new Uint8Array(${mb} * 2 ** 20).fill(1); console.log((${ownPeak.toString()})(), held.length)`,
          ],
          { stdout: 'pipe' }
        )
        return Number((await new Response(p.stdout).text()).split(' ')[0])
      }
      // this process is larger than the child that holds nothing, so a child given its peak shows here
      const here = new Uint8Array(400 * 2 ** 20).fill(1)
      const more = (await peakOf(300)) - (await peakOf(0))
      expect(here.length).toBeGreaterThan(0)
      expect(more).toBeGreaterThan(250 * 2 ** 20)
      expect(more).toBeLessThan(350 * 2 ** 20)
    }, 30_000)

  for (const [name, row] of Object.entries(ROWS))
    for (const [where, ceiling, nodeHeap] of CEILINGS) {
      const here = () => {
        if (existsSync(DIST)) return true
        expect(process.env.CI).toBeUndefined()
        return false
      }
      it(`${name}, ${where} (node)`, async () => {
        if (!here()) return
        const r = await reading(
          ['node', `--max-old-space-size=${nodeHeap}`],
          row,
          ceiling
        )
        expect(r.error).toBeUndefined()
      }, 90_000)
      it(`${name}, ${where} (Bun)`, async () => {
        if (!here()) return
        // A process's peak has noise that only adds (Bun's threads, when it collects), so the lowest of
        // up to three is judged. What a call really uses is there every time.
        let over = Infinity
        for (let i = 0; i < 3 && over >= 2.5 * ceiling; i++) {
          const r = await reading([process.execPath], row, ceiling)
          const plain = await reading(
            [process.execPath],
            [PARSE, `(${row[1]}).replace(/[^]/g, 'x')`, row[2]],
            ceiling
          )
          expect(r.error).toBeUndefined()
          over = Math.min(over, r.peak - plain.peak)
        }
        // two and a half times the ceiling
        expect(over).toBeLessThan(2.5 * ceiling)
      }, 90_000)
    }
})
