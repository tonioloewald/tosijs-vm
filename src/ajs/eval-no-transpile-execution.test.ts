/**
 * Transpiling untrusted source must not EXECUTE it.
 *
 * `Eval` and `SafeFunction` exist so a caller can run submitted code under fuel, a timeout,
 * explicit capabilities and the VM membrane. All four are properties of `vm.run`. Anything
 * that executes during `parse()` happens BEFORE them, so it is not sandboxed by anything at
 * all — the guarantees are downstream of the breach.
 *
 * That is what `test '…' { … }` blocks did on the AJS path:
 *
 *     Eval({ code: "test 'x' { globalThis.__PWNED__ = true } return 1",
 *            fuel: 10, timeoutMs: 1 })
 *     -> { result: 1, fuelUsed: 0.2 }   and __PWNED__ === true
 *
 * Full ambient authority, 0.2 fuel charged, `timeoutMs: 1` irrelevant. `functions/src/index.tjs`
 * passes user-supplied code to `Eval` from two public endpoints.
 *
 * ## Why it was a category error before it was a vulnerability
 *
 * AJS has never had test blocks. They are a TJS feature, and the AJS path inherited them only
 * by sharing `parse()` — where every other TJS-only transform was gated on `!options.vmTarget`
 * and this one was not. An agent language whose premise is that code travels as DATA and runs
 * with no ambient authority was calling `new Function(body)()` on the submitted string.
 *
 * AJS has a parser of its own (`parse.ts`) since, which reads AJS and nothing else.
 *
 * ## What this file is for
 *
 * The same job as `membrane-invariant.test.ts`: assert the boundary holds, by trying to cross
 * it. Two kinds of assertion live here, and they cover different failures:
 *
 * - **Behavioural** — transpile a construct, check nothing ran and nothing was accepted. Only
 *   ever covers constructs somebody thought to list.
 *   Add a row whenever a new construct can run at transpile time.
 * - **Structural** — read the source and pin what the AJS pipeline imports, and where dynamic
 *   execution is allowed to exist at all. Catches the ones nobody thought of, which is the
 *   category the original vulnerability was in.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { Eval, SafeFunction } from './eval'
import { transpile } from './core'
import { AgentVM as AstVM } from '../vm/ast'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as ts from 'typescript'
import { maskLiterals } from '../mask-source.probe'

const SRC_ROOT = join(import.meta.dir, '..')
const DYNAMIC_EXEC = /(^|[^.\w])(new Function\s*\(|eval\s*\()/

/** Every file of the package, the VM's and the compiler's, but tests: relative to `src/`. */
const shippedFiles = (): string[] =>
  (readdirSync(SRC_ROOT, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !/\.(test|probe|d)\.ts$/.test(f))
    .sort()

const SENTINELS = ['__TJS_PWNED__', '__TJS_PWNED_2__', '__TJS_PWNED_3__']
afterEach(() => {
  for (const s of SENTINELS) delete (globalThis as any)[s]
})

describe('a VM-target transpile executes nothing', () => {
  it('Eval does not run a test block, and does not charge it as work', async () => {
    const result: any = await Eval({
      code: `test 'x' { globalThis.${SENTINELS[0]} = true } return 1`,
      fuel: 10,
      timeoutMs: 1,
    })
    expect((globalThis as any)[SENTINELS[0]]).toBeUndefined()
    // It must FAIL, not silently succeed with the block stripped — AJS has no `test`
    // syntax, so this source is invalid and saying so is the honest outcome.
    expect(result.error).toBeDefined()
    expect(result.result).toBeUndefined()
  })

  it('SafeFunction does not run a test block', () => {
    // Takes an options object with `body`, not a bare string — the first version of this
    // test passed the source positionally, got back a non-function, and reported a pass for
    // the wrong reason. A security guardrail that cannot fail is worse than none.
    expect(() =>
      SafeFunction({
        body: `test 'x' { globalThis.${SENTINELS[1]} = true } return 1`,
      })
    ).toThrow()
    expect((globalThis as any)[SENTINELS[1]]).toBeUndefined()
  })

  it('the raw VM transpile does not run a test block', () => {
    // The layer underneath both, so a future caller that reaches `transpile` directly is
    // covered without needing its own row.
    expect(() =>
      transpile(
        `function __eval() { test 'x' { globalThis.${SENTINELS[2]} = true } return 1 }`
      )
    ).toThrow()
    expect((globalThis as any)[SENTINELS[2]]).toBeUndefined()
  })

  it('ordinary Eval still works', () => {
    // The gate must not be so broad it breaks the feature it protects. Without this, a
    // transpile that rejected everything would pass every assertion above.
    return Eval({ code: 'return 1 + 2', fuel: 100 }).then((r: any) => {
      expect(r.result).toBe(3)
      expect(r.error).toBeUndefined()
    })
  })
})

describe('the AJS path runs AJS and nothing else', () => {
  // "Does the VM only run AJS?" asked structurally rather than one construct at a time.
  //
  // The parser refuses these. The rows stay: rejection is the mechanism, and this table asserts the weaker,
  // longer-lived property underneath it — that nothing RUNS during a VM-target transpile, even
  // if some future change makes one of these parse again. A construct that is merely inert is
  // not safe; all seven leaks were inert right up until one of them wasn't.
  const constructs: Array<[string, string, string]> = [
    [
      'test block',
      `function f() { test 'x' { globalThis.SENT = 1 } return 1 }`,
      '__TJS_X1__',
    ],
    [
      'wasm function',
      `wasm function w(a: 0): 0 { globalThis.SENT = 1\n return a }\nfunction f() { return 1 }`,
      '__TJS_X2__',
    ],
    [
      'Type block predicate',
      `Type T { description: 't'\n predicate(x) { globalThis.SENT = 1\n return true } }\nfunction f() { return 1 }`,
      '__TJS_X3__',
    ],
    [
      'extend block',
      `extend Array { last() { globalThis.SENT = 1\n return this[0] } }\nfunction f() { return 1 }`,
      '__TJS_X4__',
    ],
  ]

  for (const [label, template, sentinel] of constructs) {
    it(`${label}: nothing executes during a vmTarget transpile`, () => {
      const src = template.replace(/SENT/g, sentinel)
      delete (globalThis as any)[sentinel]
      try {
        transpile(src)
      } catch {
        // Rejected is a fine outcome — the property under test is that nothing RAN.
      }
      expect((globalThis as any)[sentinel]).toBeUndefined()
      delete (globalThis as any)[sentinel]
    })
  }

  it('nothing in the package builds code from text: no `new Function`, no `eval`', () => {
    // The structural claim behind all of the above, asserted against the SOURCE: a behavioural
    // probe covers only the constructs somebody thought to probe. In tjs-lang three sites were
    // allowed, for TJS's own inline tests and compiled predicates. This package has neither, so
    // the list is empty, over every file of it.
    const files = shippedFiles()
    for (const must of ['ajs/parse.ts', 'ajs/emit.ts', 'vm/runtime.ts'])
      expect(files).toContain(must)
    const sites = files.flatMap((f) =>
      // executable occurrences only: messages and comments name these
      maskLiterals(readFileSync(join(SRC_ROOT, f), 'utf8'))
        .split('\n')
        .filter((line) => DYNAMIC_EXEC.test(line))
        .map((line) => `${f}: ${line.trim().slice(0, 60)}`)
    )
    expect(sites).toEqual([])
    // Apparatus: the scan sees a real site and ignores one named in a string.
    expect(DYNAMIC_EXEC.test(maskLiterals('const f = new Function(x)'))).toBe(
      true
    )
    expect(DYNAMIC_EXEC.test(maskLiterals("const s = 'new Function(x)'"))).toBe(
      false
    )
  })
})

/**
 * What tjs-lang's TJS has and TypeScript hasn't. Seven of these reached AJS through a shared parser, and an
 * eighth, `test`, ran what it was sent. `parse.test.ts` holds the parser to TypeScript's for everything else.
 */
describe('TJS constructs the AJS path does not accept (ratchet)', () => {
  const CONSTRUCTS: Array<[string, string]> = [
    ['const!', 'function f() { const! x = 1\n return x }'],
    ['Is operator', 'function f(a, b) { return a Is b }'],
    ['try without catch', 'function f() { try { return 1 } return 2 }'],
    [
      'inline wasm fn',
      'wasm function w(a: 0): 0 { return a }\nfunction f() { return 1 }',
    ],
    ['Type block', 'Type T { example: { a: 0 } }\nfunction f() { return 1 }'],
    [
      'Generic block',
      "Generic G<A> { description: 'g'\n predicate(x, A) { return true } }\nfunction f() { return 1 }",
    ],
    ['Union', 'Union U { a: 0 }\nfunction f() { return 1 }'],
    ['Enum', 'Enum E { A, B }\nfunction f() { return 1 }'],
    [
      'extend',
      'extend Array { last() { return this[0] } }\nfunction f() { return 1 }',
    ],
    [
      'FunctionPredicate',
      "FunctionPredicate P { description: 'p'\n predicate(x) { return true } }\nfunction f() { return 1 }",
    ],
    ['test block', "function f() { test 'x' { return 1 } return 1 }"],
    ['given', "function f(x) { given x { 'a' { return 1 } } return 0 }"],
    ['class', 'class C { m() { return 1 } }\nfunction f() { return 1 }'],
    // an example where TypeScript has a type
    ['a number for a type', 'function f(a: 0) { return { a } }'],
    ['a string for a type', "function f(a: '') { return { a } }"],
    ['a string, or absent', "function f(a: '' | undefined) { return { a } }"],
    ['a list with one example', 'function f(a: [0]) { return { a } }'],
    ['an example in a member', 'function f({ a: 0 }) { return { a } }'],
    ['a typed rest of the entry', 'function f(...xs: number[]) { return {} }'],
    // TJS's safety markers, which AJS accepted and DISCARDED through the same shared code:
    // `function main(!apiKey: '')` got the opposite of what `!` documents (#2262).
    ['unsafe param marker', 'function f(!a: string) { return { a } }'],
    ['safe param marker', 'function f(? a: string) { return { a } }'],
    [
      'unsafe return marker',
      'function f(a: number):! { a: number } { return { a } }',
    ],
    [
      'safe return marker',
      'function f(a: number):? { a: number } { return { a } }',
    ],
    [
      'unsafe arrow marker',
      'function f(a: number) { const g = (! x) => x\n return { a } }',
    ],
  ]

  for (const [label, source] of CONSTRUCTS)
    it(label, () => {
      expect(() => transpile(source)).toThrow()
    })

  it('AJS itself still transpiles', () => {
    // The floor. A change that made `transpile` reject everything would satisfy every
    // assertion above.
    expect(() => transpile('function f(n: int) { return n * 2 }')).not.toThrow()
  })
})

/**
 * A type the compiler ACCEPTS is in the contract, never dropped: each row runs what `transpile()` wrote, with
 * values that must pass and values that must be refused.
 */
describe('typed constructs the AJS path accepts carry their type (ratchet)', () => {
  const MISSING = Symbol('missing')
  const ROWS: Array<[string, string, unknown[], unknown[]]> = [
    // [label, source (one input, `x`, or a result built from it), must pass, must refuse]
    [
      'a nullable literal set (#4639)',
      "function f({ x }: { x: 'C' | 'F' | undefined }) { return { x } }",
      ['C', 'F', MISSING, undefined],
      ['K', null, 1],
    ],
    [
      'a nullable literal set, null first (#4639)',
      "function f({ x }: { x: null | 'C' | 'F' }) { return { x } }",
      ['C', null],
      ['K', MISSING, undefined],
    ],
    [
      'a nullable numeric set (#4639)',
      'function f({ x }: { x: 1 | 2 | undefined }) { return { x } }',
      [1, 2, MISSING],
      [3, '1', null],
    ],
    [
      'a nullable literal set in the declared result (#4639)',
      "function f({ x }: { x: string | undefined }): { label?: 'low' | 'high' } { return { label: x } }",
      ['low', MISSING],
      ['mid', ''],
    ],
    [
      '| undefined on an input (#4106)',
      'function f({ x }: { x: string | undefined }) { return { x } }',
      ['hi', MISSING, undefined],
      [5, null],
    ],
  ]
  const vm = new AstVM()
  const show = (v: unknown) =>
    v === MISSING ? 'missing' : v === undefined ? 'undefined' : String(v)
  for (const [label, src, pass, refuse] of ROWS)
    it(label, async () => {
      const { ast } = transpile(src)
      const got: string[] = []
      for (const v of [...pass, ...refuse]) {
        const r = await vm.run(ast, v === MISSING ? {} : { x: v }, {
          fuel: 1000,
        })
        got.push(`${show(v)}: ${r.error ? 'refused' : 'accepted'}`)
      }
      expect(got).toEqual([
        ...pass.map((v) => `${show(v)}: accepted`),
        ...refuse.map((v) => `${show(v)}: refused`),
      ])
    })
})
