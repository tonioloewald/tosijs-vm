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
 * The immediate fix (0.13.7) was a third gate. The real one (2026-09-03) is that AJS no longer
 * shares `parse()` at all: it has its own parser, `parseAgentSource()` in `parser-agent.ts`,
 * containing only the four transforms AJS actually has. `vmTarget` is gone. A gate fails OPEN
 * — it has to be remembered, once per transform, forever. Layering fails CLOSED.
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
import { maskLiterals } from '../strip-comments'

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
  // These are all REJECTED now that AJS parses through its own core (`parser-agent.ts`), but
  // the rows stay: rejection is the mechanism today, and this table asserts the weaker,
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
    for (const must of ['ajs/parser-agent.ts', 'ajs/emit.ts', 'vm/runtime.ts'])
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

  it('the AJS parse pipeline is exactly the steps AJS has', () => {
    // The behavioural ratchet below can only cover constructs somebody thought to list. This
    // is the structural claim underneath it, asserted against the SOURCE — the same technique
    // as `atom-effects-scan.test.ts`, and for the same reason.
    //
    // A source transform reaches AJS only by being imported into `parser-agent.ts`. Pinning
    // that import set means a new step cannot arrive quietly: adding one turns this red, and
    // whoever added it has to answer the only question that matters — does AJS *have* this
    // construct? Inertness is not an answer; all seven historical leaks were inert.
    // PARSED, not matched with a regex: the first version saw only brace-form named imports, so
    // a namespace import, or the default, could have brought a whole module in unseen.
    const src = readFileSync(join(import.meta.dir, 'parser-agent.ts'), 'utf8')
    const imported = new Set<string>()
    for (const node of ts.createSourceFile(
      'parser-agent.ts',
      src,
      ts.ScriptTarget.Latest,
      true
    ).statements) {
      if (!ts.isImportDeclaration(node)) continue
      const from = (node.moduleSpecifier as ts.StringLiteral).text
      const clause = node.importClause
      if (clause?.isTypeOnly) continue
      if (!clause) imported.add(`${from}:<side-effect>`)
      if (clause?.name) imported.add(`${from}:default`)
      const named = clause?.namedBindings
      if (named && ts.isNamespaceImport(named))
        imported.add(`${from}:* as ${named.name.text}`)
      if (named && ts.isNamedImports(named))
        for (const s of named.elements)
          imported.add(`${from}:${(s.propertyName ?? s.name).text}`)
    }
    expect([...imported].sort()).toEqual(
      [
        // acorn — the parse itself. AJS is a JavaScript subset, so acorn IS its grammar.
        // Now actually pinned, and on its own entry rather than commenting the one below it.
        'acorn:* as acorn',
        './types:SyntaxError',
        // TJS doc comments. Added 2026-09-12, and it had to clear the bar this list exists
        // to enforce — "does AJS HAVE this construct", never "is it harmless", which is what
        // all seven historical leaks were until one executed submitted source.
        //
        // It clears it: AJS source deserves to carry its own documentation exactly as TJS
        // source does, so this is AJS gaining a construct rather than a TJS transform leaking
        // in. And it is LEXICAL — blank a comment — not a semantic rewrite, which is the same
        // class as the two entries below it.
        //
        // Subset direction is the safe one: `PRINCIPLES.md` requires TJS ⊇ AJS, and giving
        // AJS something TJS already has cannot violate that. Withholding it would have — a
        // documented `.ajs` file would be legal TJS and illegal AJS.
        '../strip-comments:blankDocComments',
        // A hashbang is ES2023, therefore inside the subset. Blanked, not sliced, so
        // diagnostic offsets survive.
        '../strip-comments:hashbangOf',
        // Comments are comments in every language here.
        '../strip-comments:stripLineComments',
        // Colon shorthand — the one thing AJS has that JavaScript does not, and load-bearing:
        // the entry function's parameter examples are the agent's input contract.
        // NOTE: `parser-params.ts` is SHARED with TJS's parser. It is the one shared source
        // surface, and m-1 of the 0.13.10 review found TJS safety markers leaking across it —
        // so "absent by construction" is true of the transform LIST, not of every byte of
        // behaviour reachable through it. Tightening that is tracked in TODO.md.
        './parser-params:transformParenExpressions',
        './parser-params:extractParamMarkers',
        // A CONSTANT: the nesting bound AJS passes to the transform above (untrusted code
        // only — TJS passes none, since JS ⊆ TJS). Enforced by the recursion itself; a
        // separate pre-scan over another lexical view was bypassable (0.14.0 re-review 5).
        './parser-params:MAX_PAREN_DEPTH',
        // A BUDGET, not a transform: the work meter AJS hands the transform above (untrusted
        // code only; TJS passes none). It rewrites nothing and adds no construct.
        './parser-params:transformWorkFor',
      ].sort()
    )
  })
})

/**
 * The AJS surface, as a RATCHET. **The list is empty, and that is the assertion.**
 *
 * History, because the empty list is only meaningful next to it: `parse()` applied ~30 source
 * transforms and exactly TWO consulted `options.vmTarget`, so the other ~28 ran for AJS whether
 * or not AJS had the construct. Seven TJS-only constructs were accepted that way, and an eighth
 * — `test` blocks — was the one that happened to call `new Function(body)()` on submitted
 * source. A gate fails OPEN: seventeen transforms, one missing guard, months unnoticed.
 *
 * The structural fix landed (`parser-agent.ts`): AJS parses through `parseAgentSource()`, a
 * four-step pipeline containing only transforms AJS has. `vmTarget` is gone — there is no flag
 * left to forget. Layering fails CLOSED, so all seven leaks closed at once, without any of them
 * being fixed individually.
 *
 * This still ratchets in BOTH directions, and the empty list is what makes the first direction
 * sharp: any construct below that starts being accepted means a TJS transform has found its way
 * onto the AJS path again, and it fails here by name.
 */
describe('TJS constructs the AJS path does not accept (ratchet)', () => {
  // Empty since the AJS core was split out (`parser-agent.ts`). Kept as a named constant
  // rather than inlined, so a re-leak reads as a list gaining an entry — the same shape the
  // seven-entry version had, which is what makes the two states comparable at a glance.
  const KNOWN_LEAKS: string[] = []

  const CONSTRUCTS: Array<[string, string]> = [
    ['const!', 'function f() { const! x = 1\n return x }'],
    ['bang access', 'function f(o) { return o!.a }'],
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
    // `name: Type = default` (#3596) reached AJS through the SHARED parser-params and was
    // accepted with the type DROPPED: `n: number = 5` admitted 'x' (rc.10 review). Refused
    // until the AST emitter can carry the type into the input schema.
    ['typed default', 'function f(n: 0 = 5) { return n }'],
    [
      'typed default, literal union',
      "function f(m: 'r' | 'w' = 'r') { return m }",
    ],
    // The TypeScript spelling of a destructured parameter's type. Its shape rides in a marker
    // only the JS emitter reads, so AJS accepted it with every member `any` (found 2026-12-12
    // while fixing #5184). Refused, naming the native form, which is checked.
    [
      'typed destructured parameter',
      'function f({ a }: { a: 0 }) { return { a } }',
    ],
    [
      'typed destructured parameter, a function member',
      "function f({ cb }: { cb: (m: '') => 0 }) { return { cb } }",
    ],
    ['typed array-pattern parameter', 'function f([a]: [0]) { return { a } }'],
    // An annotation holding `*/` used to be left unmarked, so it took another path through
    // the shared code (#5184). It reaches the same refusals now.
    [
      'typed destructured parameter, holding a comment terminator',
      "function f({ a }: { a: '*/' }) { return { a } }",
    ],
    [
      'typed default, holding a comment terminator',
      "function f(m: '*/' | 'w' = 'w') { return m }",
    ],
    // A rest parameter's type rides in a marker only the JS emitter reads too (0.14.7 review,
    // M5), and AJS has no rest parameters. The agent's own was refused by the AST emitter
    // (so the first row was refused before, by another layer); a callback's, a helper's and
    // one in a parameter's example were ACCEPTED with the annotation dropped. The parser
    // refuses them all now, wherever the parameter is.
    ['typed rest parameter', 'function f(...xs: [0]) { return { n: 1 } }'],
    [
      'typed rest parameter in a callback',
      "function f(a: [0]) { const g = a.map((...xs: ['']) => 1)\n return { g } }",
    ],
    [
      'typed rest parameter in a callback, after another parameter',
      "function f(a: [0]) { const g = a.map((x, ...xs: ['']) => x)\n return { g } }",
    ],
    [
      'typed rest parameter in a helper function',
      'function helper(...xs: [0]) { return 1 }\nfunction f(a: [0]) { return { a } }',
    ],
    [
      'typed rest parameter, the TypeScript spelling',
      'function f(a: [0]) { const g = a.map((...xs: number[]) => 1)\n return { g } }',
    ],
    [
      'typed rest parameter, holding a comment terminator',
      "function f(a: [0]) { const g = a.map((...xs: ['*/']) => 1)\n return { g } }",
    ],
    // a colon with nothing after it is not JavaScript either; it was stripped and accepted
    [
      'rest parameter with a colon and no type',
      'function f(a: [0]) { const g = a.map((...xs: ) => 1)\n return { g } }',
    ],
    // TJS's safety markers, which AJS accepted and DISCARDED through the same shared code:
    // `function main(!apiKey: '')` got the opposite of what `!` documents (#2262).
    ['unsafe param marker', "function f(!a: '') { return { a } }"],
    ['safe param marker', "function f(? a: '') { return { a } }"],
    ['unsafe return marker', 'function f(a: 0):! { a: 0 } { return { a } }'],
    ['safe return marker', 'function f(a: 0):? { a: 0 } { return { a } }'],
    [
      'unsafe arrow marker',
      'function f(a: 0) { const g = (! x) => x\n return { a } }',
    ],
    // #4741 reads `{ b: [c] }` as JavaScript's nested destructuring, behind an option
    // (`jsPatterns`) only the TJS preprocessor passes. AJS does not pass it, so the construct
    // is still refused here ('c' is not defined).
    [
      'nested destructuring in a parameter',
      'function f({ b: [c] }) { return c }',
    ],
    // A literal pattern nested past MAX_PAREN_DEPTH: the transform re-splits each level, so
    // depth is quadratic work before any fuel applies (0.14.4 security review L2). AJS refuses
    // it, as it refuses parens nested that deep; TJS (trusted) does not.
    [
      'parameter pattern nested past MAX_PAREN_DEPTH',
      `function f({ a: ${'{a:'.repeat(70)}0${'}'.repeat(70)} }) { return {} }`,
    ],
  ]

  it('accepts exactly the known leaks, and nothing more', () => {
    const accepted: string[] = []
    for (const [label, src] of CONSTRUCTS) {
      try {
        transpile(src)
        accepted.push(label)
      } catch {
        /* rejected — the correct outcome for a construct AJS does not have */
      }
    }
    // Both directions. A NEW leak is a regression; a leak that closes must be delisted, so a
    // fix cannot rot here unnoticed — the same rule as the compat and dogfood ratchets.
    expect(accepted.sort()).toEqual([...KNOWN_LEAKS].sort())
  })

  it('a typed rest parameter is refused by the parser, which names the fix', () => {
    // WHICH layer refuses matters: the AST emitter's "Unsupported parameter pattern" reaches
    // only the agent's own parameters, and a callback's rest is not a pattern it reads at
    // all. The last two sources reach the rest through the parameter list's own re-entry
    // into the transform, which has to carry the option.
    for (const src of [
      'function f(...xs: [0]) { return { n: 1 } }',
      "function f(a: [0]) { const g = a.map((...xs: ['']) => 1)\n return { g } }",
      'function helper(...xs: [0]) { return 1 }\nfunction f(a: [0]) { return { a } }',
      "function f(a: [0], cb: (...xs: ['']) => 1) { return { a } }",
      'function f(a: [0], cb = (...xs: [0]) => 1) { return { a } }',
    ]) {
      let message = 'accepted'
      try {
        transpile(src)
      } catch (e: any) {
        message = String(e?.message)
      }
      expect([src, message]).toEqual([
        src,
        expect.stringMatching(
          /^AJS does not support a type annotation on a rest parameter \(`\.\.\.xs: \[[^\]]*\]`\)[^]*Take the list as one parameter: {2}xs: \[/
        ),
      ])
    }
  })

  it('AJS itself still transpiles', () => {
    // The floor. A change that made `transpile` reject everything would satisfy every
    // assertion above.
    expect(() => transpile('function f(n: 0) { return n * 2 }')).not.toThrow()
  })
})

/**
 * The OTHER half of the shared-code rule (CLAUDE.md, `parser-params.ts`): a typed construct
 * the AJS path ACCEPTS must carry its type into the contract, never drop it. Both failures have
 * shipped: `name: Type = default` was accepted with the type dropped (#3596, rc.10), so a
 * declared contract checked nothing, and the TJS safety markers were accepted and discarded
 * (#2262).
 *
 * #4639 changed `inference.ts`, which AJS shares, so AJS contracts TIGHTENED with TJS's:
 * `{ unit: 'C' | 'F' | undefined }` accepted `{ unit: 'K' }` on 0.14.1 (the set widened to
 * "any string") and refuses it now; a declared result `{ label: 'low' | 'high' | undefined }`
 * holding 'mid' now ends the run. Intended (BREAKING towards correctness, CHANGELOG #4639).
 * Each row runs `transpile()` output on the VM, with values that must pass and values that
 * must be refused: a dropped type fails the second list, an over-strict one the first.
 */
describe('typed constructs the AJS path accepts carry their type (ratchet)', () => {
  const MISSING = Symbol('missing')
  const ROWS: Array<[string, string, unknown[], unknown[]]> = [
    // [label, source (one input, `x`, or a result built from it), must pass, must refuse]
    [
      'a nullable literal set (#4639)',
      "function f({ x: 'C' | 'F' | undefined }) { return { x } }",
      ['C', 'F', MISSING, undefined],
      ['K', null, 1],
    ],
    [
      'a nullable literal set, null first (#4639)',
      "function f({ x: null | 'C' | 'F' }) { return { x } }",
      ['C', null],
      ['K', MISSING, undefined],
    ],
    [
      'a nullable numeric set (#4639)',
      'function f({ x: 1 | 2 | undefined }) { return { x } }',
      [1, 2, MISSING],
      [3, '1', null],
    ],
    [
      'a nullable literal set in the declared result (#4639)',
      "function f({ x: '' | undefined }): { label: 'low' | 'high' | undefined } { return { label: x } }",
      ['low', MISSING],
      ['mid', ''],
    ],
    [
      '| undefined on an input (#4106)',
      "function f({ x: '' | undefined }) { return { x } }",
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
