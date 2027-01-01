/**
 * A refusal costs a small constant, whatever the source (#4952).
 *
 * A host may expose `transpile` to anyone who can send a program, and a message is built before any
 * budget. In 0.14.4 a suggested rewrite was quadratic in the source: 8 KB made a 16 MB message. That
 * builder is pinned in `ajs-write-rewrites.test.ts`; this drives EVERY place `emit.ts` refuses
 * something, with names, chains, patterns and nesting as long as a program may hold.
 *
 * The places are found by parsing `emit.ts`, and one is reached when an error's stack says so. A new
 * refusal that no row reaches fails here until a row does, or it is listed with why none can.
 *
 * What it cannot see: a refusal from the parser (`parser-*.ts`), except where a row meets one on the
 * way; and a compile that is slow and then succeeds.
 */
import { describe, it, expect } from 'bun:test'
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { transpile } from './core'
import { AgentVM } from '../vm/ast'
import { PACE_TAG, withinPace } from '../vm/pace-verdict.probe'
import { s } from 'tosijs-schema'

const EMIT = join(import.meta.dir, 'emit.ts')
/** What a program may hold by default (admission.ts). */
const SOURCE_BYTES = 8 * 1024
const MESSAGE_CHARS = 1_000

const upTo = (n: number, piece: string) =>
  piece.repeat(Math.floor(n / piece.length))

/** Long things, each as an expression of about `n` characters, and as a name where it can be one. */
const EXPRESSIONS: Record<string, (n: number) => string> = {
  short: () => 'o',
  // (a name of more is refused where it is read)
  'a long name': (n) => 'k'.repeat(Math.min(n, 500)),
  'a long chain': (n) => `o${upTo(n, '.a')}`,
  'a chain of long names': (n) => `o${upTo(n, '.' + 'k'.repeat(50))}`,
  'a computed chain': (n) => `o${upTo(n, '[o]')}`,
  'a chain of calls': (n) => `o${upTo(n, '.a()')}`,
  'long text': (n) => `'${'x'.repeat(n)}'`,
  'a long number': (n) => '1'.repeat(n),
  'a long sum': (n) => `1${upTo(n, ' + o')}`,
  'a wide list': (n) => `[${upTo(n, 'o,')}]`,
  'a wide object': (n) => `{ ${upTo(n, 'a: 1, ')} }`,
  'a long template': (n) => '`' + upTo(n, '${o}') + '`',
}
const NAMES: Record<string, (n: number) => string> = {
  short: () => 'q',
  long: (n) => 'k'.repeat(Math.min(n, 500)),
}
const PATTERNS: Record<string, (n: number) => string> = {
  wide: (n) =>
    `{ ${Array.from({ length: n / 6 }, (_, i) => 'p' + i).join(', ')} }`,
  'a wide list': (n) =>
    `[${Array.from({ length: n / 6 }, (_, i) => 'p' + i).join(', ')}]`,
  'of long names': (n) =>
    `{ ${'k'.repeat(Math.min(n / 2, 500))}: ${'j'.repeat(
      Math.min(n / 2, 500)
    )} }`,
  deep: () => `{ ${'a: { '.repeat(60)}b${' }'.repeat(60)} }`,
  'with a rest': (n) => `{ ${'k'.repeat(Math.min(n, 500))}, ...rest }`,
  'with a default': (n) => `{ a = '${'x'.repeat(n)}' }`,
}

/** `E` is an expression, `N` a name, `P` a pattern. */
const STATEMENTS = `
E = 1
E.a = E
E[E] = E
E.a += E
E.a ??= E
[o] = [E]
E.a++
delete E
delete E.a
Math.max(${'o, '.repeat(33)})
void E
throw E
throw new Error(E)
new N(E)
const x = new N(E)
const x = [new N(E)]
const x = E
const x = N
const x = N(E)
const x = N(E, E)
N(E)
N(E, E)
N({ a: E }, E)
N(...E)
const N = 1; const y = N; N = 2
let P = E
const P = E
P = E
const x = (P) => E
const x = o.map((P) => E)
const x = o.map((x, N) => E)
const x = o.map((x, P) => E)
const x = o.map(N)
const x = o.sort(E)
const x = o.sort((a, b) => E > E)
const x = o.toSorted((a, b) => E)
const x = o.sort((a, b, N) => E)
const x = o.map(E)
const x = o.filter(E)
const x = o.reduce(N, E)
const x = o.reduce((a, b, N) => E, E)
const x = [o.map((x) => E)]
const x = o.map((x) => E).length
const x = o.map((x) => E).filter((x) => E)
const x = o.N((x) => E)
const x = o.N(E)
o.N((x) => E)
const x = E.N(E)
const x = Math.N(E)
const x = Object.N(E)
const x = JSON.N(E)
const x = Math.max(...E)
const x = o.push(...E)
const x = [...E]
const x = { ...E }
const x = { [E]: E }
const x = { N() { return E } }
const x = { get N() { return E } }
const x = { N }
const x = (E, E)
const x = E ? E : N
const x = N = E
const x = o.a = E
const x = i++
const x = await E
await E
const x = class N {}
class N {}
const x = function N() { return E }
function N() { return E }
const x = N\`E\`
const x = /E/
const x = E.replace(/a/g, E)
const x = this
const x = this.N
const x = N.N
const x = typeof N
const x = o?.a[o.some((x) => E)]
const x = [o.forEach((x) => E)]
const x = E instanceof N
const x = E in E
const x = import(E)
const x = yield
const x = helper
const x = helper(E, E, E)
helper(E, E, E)
const x = [helper(E)]
const x = 1 + storeGet({ key: E })
const x = [storeSet({ key: E, value: E })]
const x = o.map((x) => { return })
const x = [1].map((x) => { while (E) {} return E })
for (;;) { E }
for (const x in E) {}
for (const P of E) {}
for (N of E) {}
for (let i = 0; i < 1; i++) {}
do { E } while (E)
switch (E) { case E: E }
while (true) { break }
while (true) { continue }
N: while (true) { break N }
with (E) {}
debugger
try { E } finally { E }
try { E } catch (P) { E }
try { E } catch { E }
try { E } catch (e) { const x = e.stack }
try { E } catch (e) { let N = e; N = E; const x = N.message }
try { E } catch (e) { e = E; const x = e.message }
try { E } catch (e) { const x = tells(e) }
while ({ [E]: E }) {}
while (o.map((x) => E)) {}
while (helper(E)) {}
while (storeGet({ key: E })) {}
while (regexMatch(E)) {}
const x = o.filter((x) => { while (E) { return E } return E })
const x = o.find((x) => { while (E) { return E } return E })
var N = E
let N
const x = null; x.N(E)
return E
return N
return [E]
if (E) return E
Error(E)
Error(E, E)
const x = Error(E)
const x = [Error(E, E)]
Error({ a: E })
Error()
const x = o?.N(E)
const x = o?.[E]
const x = !E
const x = ~E
const x = E ** E
const x = E & E
const x = 1n
const x = new.target
const x = super.N
export const N = E
import N from 'E'
Set(E, E)
const x = Date(E, E, E)
const x = parseInt(...E)
const x = Schema.N(E)
Object.assign(E, E)
const x = { __proto__: E }
var P = E
const x = Symbol(E)
const x = [Symbol(E)]
const x = o[E](E)
o[E](E)
const x = (() => E)()
(E)(E)
const x = [(() => E)()]
const x = [o.a(E)(E)]
const x = o.filter((x) => { return E })
const x = o.find((x) => { return E })
const x = o.match(E)
const x = o.test(E)
const N = Set([]); N.push(E)
const N = Set([]); const x = [N.includes(E)]
const x = Schema.isValid({ type: 'string' }, E)
const x = [Schema.isValid({ type: 'string' }, N)]
const x = [regexMatch(E)]
regexMatch({ a: E })
const x = regexMatch({ a: E })
storeSet({ op: E })
storeSet({ N: E })
storeSet({ key: E })
storeSet({ ...E })
const x = [await E]
const x = { a: await E }
return { a: await E }
storeSet({ key: await E, value: 1 })
httpFetch({ url: E })
B.N(E)
const x = B.string.N(E)
const x = B.object({ a: E })
const N = B.string; const x = N.min(E)
const x = [new N(E)]
return { a: [new N(E)] }
const x = 1 + new N(E)
const x = Schema.isValid(Schema.string, E)`
  .trim()
  .split('\n')

/** Whole programs, for what is refused outside a statement. */
const PROGRAMS = `
const N = E; function f(o) { return { a: N } }
E; function f(o) { return { a: 1 } }
function f(o) { return { a: 1 } } function f(o) { return { a: 1 } }
function N(a) { return a } function N(b) { return b } function f(o) { return { a: 1 } }
function N(P) { return 1 } function f(o) { return { a: N(o) } }
function N(...a) { return 1 } function f(o) { return { a: N(o) } }
function N(a = E) { return a } function f(o) { return { a: N(o) } }
function N(a) { return N(a) } function f(o) { const x = N; return { x } }
function f(P) { return { a: 1 } }
function f(...N) { return { a: 1 } }
function f(o): N { return { a: 1 } }
function f(o): E { return { a: 1 } }
function f(o): { N: number } { return { a: 1 } }
function f(o): { a: number } { return E }
function N(o): number { return 1 }
function f(o): { a: number } { const x = 1 }
function f(o): { a: number } { return N }
function* f(o) { return { a: 1 } }
const f = (o) => E
function f(o) { }
function f({ a: '' || null }) { return { a: 1 } }
function f(a: E || null) { return { a: 1 } }
function f(a = /E/) { return { a: 1 } }
function f(a: /x/) { return { a: 1 } }
function f(a: { __proto__: E }) { return { a: 1 } }
function f({ a = { __proto__: E } }) { return { a: 1 } }
function f(o): (E { return { a: 1 } }
function N(a): (E { return a } function f(o) { return { a: N(o) } }
function N(a): number { return a } function f(o) { return { a: N(o) } }
function N(a): (x) => 1 { return a } function f(o) { const x = N(o); return { x } }
function N(P) { return 1 } function f(o) { const x = N(o); return { x } }
function f(o): { N: string[] } { return { a: 1 } }
function N(a): { N: string[] } { return a } function f(o) { const x = N(o); return { x } }
function N(a): { a: 1n } { return a } function f(o) { const x = N(o); return { x } }
function f(N = 1n) { return { a: 1 } }`
  .trim()
  .split('\n')

/** Refusals nothing here can reach, by the text at the site, and why. */
const UNREACHED: Record<string, string> = {
  'A computed key ([…]) is not supported':
    '`lower.ts` writes one as Object.fromEntries before the emitter sees it',
  "'const declarations must be initialized'": 'the parser refuses it first',
  'Internal: cannot compile this assignment':
    'a check on the compiler itself: a step that binds nothing',
  AWAIT: 'the parser refuses every `await` first, with the same words',
}

const source = readFileSync(EMIT, 'utf8')
/** Each `throw new TranspileError(…)` in emit.ts: its first line and last, and its text. */
const SITES = (() => {
  const file = ts.createSourceFile(EMIT, source, ts.ScriptTarget.Latest, true)
  const out: Array<{ from: number; to: number; text: string }> = []
  const visit = (n: ts.Node) => {
    if (ts.isNewExpression(n) && n.expression.getText() === 'TranspileError')
      out.push({
        from: file.getLineAndCharacterOfPosition(n.getStart()).line + 1,
        to: file.getLineAndCharacterOfPosition(n.getEnd()).line + 1,
        text: n.arguments![0].getText().replace(/\s+/g, ' ').slice(0, 70),
      })
    ts.forEachChild(n, visit)
  }
  visit(file)
  return out
})()

interface Refusal {
  row: string
  program: string
  options: any
  message: string
  ms: number
}
const refusals: Refusal[] = []
const reached = new Set<number>()

function drive(row: string, program: string): void {
  if (program.length > SOURCE_BYTES * 1.5) return
  for (const options of OPTIONS) attempt(row, program, options)
}

/** As `transpile` is called alone, and as a host calls it with its VM's atoms and its builders. */
const OPTIONS: any[] = [{}, { atoms: new AgentVM().atoms, builders: { B: s } }]

function attempt(row: string, program: string, options: any): void {
  const started = performance.now()
  try {
    transpile(program, options)
  } catch (e: any) {
    refusals.push({
      row,
      program,
      options,
      message: String(e.message),
      ms: performance.now() - started,
    })
    const line = Number(/emit\.ts:(\d+)/.exec(e.stack ?? '')?.[1])
    const at = SITES.findIndex((s) => line >= s.from && line <= s.to)
    if (at >= 0) reached.add(at)
  }
}

const body = (statement: string) =>
  `function helper(a) { return a }\nfunction tells(e) { return e.message }\nfunction f(o) {\n  let i = 0\n  ${statement}\n  return { i }\n}`

for (const [kind, lines] of [
  ['statement', STATEMENTS],
  ['program', PROGRAMS],
] as const)
  for (const line of lines) {
    // the long things share the source between the places that hold one
    const holes = (letter: string) =>
      line.match(new RegExp(`\\b${letter}\\b`, 'g'))?.length ?? 0
    const n = Math.floor(
      (SOURCE_BYTES * 0.9) / Math.max(1, holes('E') + holes('N') + holes('P'))
    )
    const fill = (e: string, name: string, p: string) =>
      line
        .replace(/\bP\b/g, () => p)
        .replace(/\bN\b/g, () => name)
        .replace(/\bE\b/g, () => e)
    const wrap = kind === 'statement' ? body : (s: string) => s
    for (const [ek, e] of Object.entries(EXPRESSIONS))
      for (const [nk, name] of holes('N')
        ? Object.entries(NAMES)
        : ([['', () => '']] as any))
        for (const [pk, p] of holes('P')
          ? Object.entries(PATTERNS)
          : ([['', () => '']] as any)) {
          if (!holes('E') && ek !== 'short') continue
          drive(`${line} | ${ek} ${nk} ${pk}`, wrap(fill(e(n), name(n), p(n))))
        }
  }

describe('every refusal in emit.ts', () => {
  it('is reached by a row, or is listed with why none can', () => {
    expect(SITES.length).toBeGreaterThan(50)
    expect(
      SITES.filter((_, i) => !reached.has(i))
        .map((s) => `${s.from}: ${s.text}`)
        .filter((s) => !Object.keys(UNREACHED).some((u) => s.includes(u)))
    ).toEqual([])
    // and nothing listed is reached, or gone
    expect(
      Object.keys(UNREACHED).filter(
        (u) => !SITES.some((s, i) => s.text.includes(u) && !reached.has(i))
      )
    ).toEqual([])
  })

  it(`says it in ${MESSAGE_CHARS} characters`, () => {
    expect(refusals.length).toBeGreaterThan(1_000)
    expect(
      refusals
        .filter((r) => r.message.length > MESSAGE_CHARS)
        .map((r) => `${r.row}: ${r.message.length} (${r.message.slice(0, 60)})`)
    ).toEqual([])
  })

  // the message is cut short where it is made, so its length alone no longer shows a slow builder
  it(`takes about as long as compiling a program of that size${PACE_TAG}`, () => {
    const quickest = (program: string, options: any): number => {
      let ms = Infinity
      for (let i = 0; i < 5; i++) {
        const started = performance.now()
        try {
          transpile(program, options)
        } catch {}
        ms = Math.min(ms, performance.now() - started)
      }
      return ms
    }
    const plain = quickest(body(upTo(SOURCE_BYTES * 0.9, 'i = i + 1\n')), {})
    const slow = refusals
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 25)
      .map((r) => ({ ...r, ms: quickest(r.program, r.options) }))
      .filter((r) => !withinPace(r.ms / plain, 10))
    expect(
      slow.map(
        (r) => `${r.row}: ${r.ms.toFixed(1)} ms, not ${plain.toFixed(1)}`
      )
    ).toEqual([])
  })
})
