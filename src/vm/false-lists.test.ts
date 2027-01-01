/**
 * A program's lists are claims until they are looked at.
 *
 * A program may be JSON from a model or an object from a worker, and where a list should be it can have
 * `{ "length": 1e15 }`, a text (each character of a long one was listed), nothing, or a list of 60 million places with nothing in them. One `for` up to such a
 * length, in a step that had charged nothing yet, ran for ever: no timeout stops a loop that never waits. So each
 * list field of many programs, and each input of every atom, gets each of these in turn. The run must end at once, and
 * hold next to nothing. What it answers does not matter here.
 *
 * In a process of its own, on both engines, as what this is about would hang the test. Node reads `dist/`.
 */
import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { transpile } from '../ajs/core'
import corpus from '../ajs/corpus/tjs-lang-docs.json'
import { CORE_ATOM_INPUTS } from './core-atom-inputs'

const MOST_MS = 400
const MOST_MB = 400
const stored = ['v1.json', 'v2.json'].flatMap((f) =>
  JSON.parse(readFileSync(join(import.meta.dir, 'ast-fixtures', f), 'utf8'))
)
const compiled = [
  ...(corpus as any[]).map((p) => (typeof p === 'string' ? p : p.source)),
  `function h(a, b = [1]) { return [a, b, Math.max(a, 1), String(a)] }
   function f(x: number) { return { r: h(x), s: [...[x], { a: [x] }], e: parseInt('1') } }`,
].flatMap((source) => {
  try {
    return [{ ast: transpile(source).ast, args: {} }]
  } catch {
    return [] // one of those AJS refuses
  }
})
/** Each atom, with something in each of its inputs: `null` is where a claim goes. */
const atoms = Object.entries(CORE_ATOM_INPUTS).flatMap(([op, { keys }]) =>
  [1, 2].map(($ajs) => ({
    args: {},
    ast: {
      $ajs,
      op: 'seq',
      steps: [{ op, ...Object.fromEntries((keys ?? []).map((k) => [k, [1]])) }],
    },
  }))
)

/** Self-contained: each engine is sent its text. */
const PROBE = `
const { writeSync } = await import('node:fs')
const say = (line) => writeSync(1, line + '\\n')
const long = (first) => { const list = first; list.length = 6e7; return list }
const CLAIMS = {
  'a length of 1e15': () => ({ length: 1e15 }),
  'a length of 3e7': () => ({ length: 3e7 }),
  'a text': () => 'xxxxx',
  'a long text': () => 'x'.repeat(3e6),
  nothing: () => null,
  'places with nothing in them': () => long([]),
  'one item, and places with nothing': () => long([{ $expr: 'literal', value: 1 }]),
}
const paths = (v, at = []) =>
  v && typeof v === 'object'
    ? [...(Array.isArray(v) ? [at] : []), ...Object.keys(v).flatMap((k) => paths(v[k], [...at, k]))]
    : []
const at = (ast, path) => path.slice(0, -1).reduce((o, k) => o[k], ast)
const seen = new Set()
let cases = 0
const start = process.memoryUsage().rss
for (const { ast: whole, args } of programs)
  for (const path of paths(whole)) {
    const holder = at(whole, path)
    const kind = [holder.$expr ?? holder.op ?? (Array.isArray(holder) ? 'list' : 'object'), path.at(-1),
      holder.callee ?? (holder.$expr ? holder.method : '') ?? '', whole.$ajs ?? 1].join(' ')
    if (path.length === 0 || seen.has(kind)) continue
    seen.add(kind)
    for (const [claim, make] of Object.entries(CLAIMS)) {
      say('> ' + kind + ': ' + claim)
      let ms = Infinity
      for (let i = 0; i < 3 && ms > MOST_MS; i++) {
        const ast = structuredClone(whole)
        at(ast, path)[path.at(-1)] = make()
        const t = performance.now()
        try {
          await new AgentVM({}, { coreAtoms: 'all' }).run(ast, args ?? {}, { timeoutMs: 1000 })
        } catch {} // refused before it ran
        ms = Math.min(ms, performance.now() - t)
      }
      cases++
      const megabytes = (process.memoryUsage().rss - start) / 2 ** 20
      if (ms > MOST_MS || megabytes > MOST_MB)
        say('! ' + kind + ': ' + claim + ': ' + Math.round(ms) + ' ms, ' + Math.round(megabytes) + ' MB')
    }
  }
say('done ' + cases + ' ' + seen.size)
process.exit(0)`

const dist = join(import.meta.dir, '../../dist/ast.js')
describe('a false list in a program ends it at once', () => {
  for (const [engine, command, from] of [
    ['bun', ['bun', 'run', '-'], join(import.meta.dir, 'ast.ts')],
    ['node', ['node', '--input-type=module', '-'], dist],
  ] as const)
    it.skipIf(engine === 'node' && !existsSync(dist) && !process.env.CI)(
      engine,
      async () => {
        const text = `const { AgentVM } = await import(${JSON.stringify(from)})
const MOST_MS = ${MOST_MS}, MOST_MB = ${MOST_MB}
const programs = ${JSON.stringify([...stored, ...compiled, ...atoms])}
${PROBE}`
        const proc = Bun.spawn([...command], {
          stdin: new Blob([text]),
          stdout: 'pipe',
          stderr: 'inherit',
        })
        const hung = setTimeout(() => proc.kill('SIGKILL'), 150_000)
        const lines = (await new Response(proc.stdout).text())
          .trim()
          .split('\n')
        clearTimeout(hung)
        if (process.env.FALSE_LISTS_STATS) console.log(engine, lines.at(-1))
        expect(lines.filter((l) => l.startsWith('!'))).toEqual([])
        // the last line is the case it hung at, if it did
        const [done, cases, kinds] = lines.at(-1)!.split(' ')
        expect(done === 'done' ? done : lines.at(-1)).toBe('done')
        // apparatus
        expect(Number(kinds)).toBeGreaterThan(80)
        expect(Number(cases)).toBe(7 * Number(kinds))
      },
      180_000
    )
})
