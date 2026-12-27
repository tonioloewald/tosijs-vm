/**
 * The VM has no regex door.
 *
 * tjs-lang's VM ran a program's patterns on an engine of its own, and four review rounds in a
 * row found one more way to compile or run one outside its meters (a literal, a string given to
 * a method, a predicate). So regular expressions left (owner, 2026-12-09). A program searches
 * text with string methods, which take text; a host that wants regex builds its own atom, in a
 * worker. The claim that there is no door is held three ways:
 *
 * - STATICALLY, by parsing every shipped file of `src/vm`: nothing imports an engine or anything
 *   from the compiler (`src/ajs`), nothing calls one, nothing constructs a host `RegExp`. The
 *   VM's own regex LITERALS (a handful, on text it bounds) are listed and timed in
 *   `string-natives.test.ts`.
 * - BY THE TABLES: `match`, `matchAll` and `search`, which JavaScript defines as compiling their
 *   argument even when it is a string, are not guest methods; no argument position takes a
 *   pattern; there is no `regexMatch` atom.
 * - BY WHAT A STORED PROGRAM IS TOLD: one compiled by tjs-lang 0.14 may carry a `regex` node or a
 *   `regexMatch` step. Each is refused with the reason, and never given another meaning.
 *
 * `regex-doors-behaviour.test.ts` is the behavioural half: it runs guest programs with the host's
 * regex entry points instrumented. Parsed with TypeScript's parser, so a call inside a string or
 * comment cannot satisfy or fool it.
 */
import { describe, it, expect } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import ts from 'typescript'
import { transpile } from '../ajs/core'
import { AgentVM } from './vm'
import { AgentVM as AstVM } from './ast'
import { GUEST_METHODS } from './guest-methods'
import { coreAtoms, REGEX_LEFT } from './runtime'

const SRC = join(import.meta.dir, '..')

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* sources(p)
    else if (
      p.endsWith('.ts') &&
      !p.endsWith('.test.ts') &&
      !p.endsWith('.d.ts') &&
      // a probe is a script someone runs by hand, never shipped
      !p.endsWith('.probe.ts')
    )
      yield p
  }
}

function enclosingName(node: ts.Node): string {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (
      (ts.isFunctionDeclaration(n) ||
        ts.isMethodDeclaration(n) ||
        ts.isFunctionExpression(n)) &&
      n.name
    )
      return n.name.getText()
    if (
      (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
      (ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent))
    )
      return n.parent.name.getText()
  }
  return '<module>'
}

interface Found {
  /** every `compileRegex(…)` call in src, with its argument count */
  compiles: Array<{ site: string; args: number }>
  /** `execRegex(…)` calls, by file */
  execs: string[]
  /** `RegExp(…)` or `new RegExp(…)` in the VM or the predicate surface */
  hostRegExp: string[]
  /** what each file of src/vm imports from */
  vmImports: Array<{ file: string; from: string }>
}

function scan(): Found {
  const found: Found = {
    compiles: [],
    execs: [],
    hostRegExp: [],
    vmImports: [],
  }
  for (const path of sources(SRC)) {
    const file = relative(SRC, path)
    const inVm = file.startsWith('vm/')
    const sf = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true
    )
    const at = (n: ts.Node) =>
      `${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`
    const visit = (n: ts.Node) => {
      if (
        inVm &&
        (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) &&
        n.moduleSpecifier &&
        ts.isStringLiteral(n.moduleSpecifier)
      )
        found.vmImports.push({ file, from: n.moduleSpecifier.text })
      // a dynamic import, or a require, of anything
      if (
        inVm &&
        ts.isCallExpression(n) &&
        (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(n.expression) && n.expression.text === 'require')) &&
        n.arguments[0] &&
        ts.isStringLiteral(n.arguments[0])
      )
        found.vmImports.push({ file, from: n.arguments[0].text })
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        if (n.expression.text === 'compileRegex')
          found.compiles.push({
            site: `${file} › ${enclosingName(n)}`,
            args: n.arguments.length,
          })
        if (n.expression.text === 'execRegex') found.execs.push(file)
        if (n.expression.text === 'RegExp' && inVm) found.hostRegExp.push(at(n))
      }
      if (
        ts.isNewExpression(n) &&
        ts.isIdentifier(n.expression) &&
        n.expression.text === 'RegExp' &&
        inVm
      )
        found.hostRegExp.push(at(n))
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return found
}

describe('nothing in the VM reaches a regex engine (parsed)', () => {
  const found = scan()

  it('apparatus: the scan reads the VM', () => {
    expect(found.vmImports.length).toBeGreaterThan(20)
    expect(
      found.vmImports.some(
        (i) => i.file === 'vm/runtime.ts' && i.from === './string-methods'
      )
    ).toBe(true)
  })

  it('apparatus: a probe file with each shape is caught', () => {
    // the same visitor's rules, on text that breaks each of them
    const probe = ts.createSourceFile(
      'probe.ts',
      [
        "import { compileRegex } from '../ajs/regex'",
        "const a = compileRegex('a', '')",
        "const b = new RegExp('a')",
        "const c = RegExp('a')",
        "const d = await import('../ajs/regex-string-methods')",
      ].join('\n'),
      ts.ScriptTarget.Latest,
      true
    )
    const seen: string[] = []
    const visit = (n: ts.Node) => {
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier))
        seen.push('import ' + n.moduleSpecifier.text)
      if (
        ts.isCallExpression(n) &&
        n.expression.kind === ts.SyntaxKind.ImportKeyword
      )
        seen.push('import() ' + (n.arguments[0] as ts.StringLiteral).text)
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression))
        seen.push('call ' + n.expression.text)
      if (ts.isNewExpression(n) && ts.isIdentifier(n.expression))
        seen.push('new ' + n.expression.text)
      ts.forEachChild(n, visit)
    }
    visit(probe)
    expect(seen).toEqual([
      'import ../ajs/regex',
      'call compileRegex',
      'new RegExp',
      'call RegExp',
      'import() ../ajs/regex-string-methods',
    ])
  })

  it('no file of the VM imports an engine, or anything from the compiler', () => {
    // Wider than its name on purpose: the VM is the layer below the compiler, and an import
    // upwards is how a parser or an engine comes back into the bundle.
    const upward = found.vmImports.filter(
      (i) => /(^|\/)ajs(\/|$)/.test(i.from) || /regex/i.test(i.from)
    )
    expect(upward).toEqual([])
  })

  it('no host RegExp is constructed in the VM, and nothing calls an engine', () => {
    expect(found.hostRegExp).toEqual([])
    expect(found.compiles).toEqual([])
    expect(found.execs).toEqual([])
  })
})

describe('the tables hold no pattern', () => {
  it('match, matchAll and search are not guest methods', () => {
    for (const name of ['match', 'matchAll', 'search'])
      expect([name, GUEST_METHODS.has(name)]).toEqual([name, false])
    // the methods that take text are still there
    for (const name of [
      'split',
      'replace',
      'replaceAll',
      'indexOf',
      'includes',
    ])
      expect([name, GUEST_METHODS.has(name)]).toEqual([name, true])
  })

  it('there is no regexMatch atom', () => {
    expect(Object.keys(coreAtoms)).not.toContain('regexMatch')
  })

  it('the transpiler refuses each of them where it is written, and says what to write', () => {
    const refused = (source: string) => {
      try {
        transpile(source)
        return 'compiled'
      } catch (e: any) {
        return String(e.message)
      }
    }
    for (const body of [
      'return { r: s.search(/a+/) }',
      "return { r: s.replace(/a/g, 'b') }",
      'const re = /a/\n return { r: 1 }',
      "return { r: s.match('a') }",
      "return { r: s.search('a') }",
      "return { r: s.matchAll('a') }",
      'return { r: /a+/.test(s) }',
      'const re = 1\n return { r: re.exec(s) }',
      "return { r: regexMatch({ pattern: 'a', value: s }) }",
    ]) {
      const message = refused(`function f({ s = '' }) { ${body} }`)
      expect([
        body,
        /Regular expressions are not part of AJS/.test(message),
      ]).toEqual([body, true])
      // the remedy is in the message: the string methods, and the pattern atoms
      expect([body, /replaceAll\('a', 'b'\)/.test(message)]).toEqual([
        body,
        true,
      ])
      expect([body, /patternFindAll/.test(message)]).toEqual([body, true])
    }
  })

  it('a string argument is text: split, replace and replaceAll search for it as written', async () => {
    const run = async (body: string, s: string) =>
      (
        await new AgentVM().run(
          transpile(`function f({ s = '' }) { ${body} }`).ast,
          { s }
        )
      ).result
    // each of these is a metacharacter that a pattern would read otherwise
    expect(await run("return { r: s.split('.') }", 'a.b.c')).toEqual({
      r: ['a', 'b', 'c'],
    })
    expect(await run("return { r: s.replace('a+', 'x') }", 'aaa a+')).toEqual({
      r: 'aaa x',
    })
    expect(
      await run("return { r: s.replaceAll('(a)', '[$&]') }", '(a)(a)')
    ).toEqual({ r: '[(a)][(a)]' })
    expect(await run("return { r: s.split('') }", 'ab')).toEqual({
      r: ['a', 'b'],
    })
  })
})

describe('a persisted AST that holds a regular expression is refused with the reason', () => {
  // HAND-BUILT, both: the transpiler cannot write either any more, and that is the point. An
  // AST is a persisted format (a host's procedure store, a queue), so one compiled by 0.14 can
  // reach a 0.15 VM.
  const VMS = [
    ['vm', AgentVM],
    ['vm-ast', AstVM],
  ] as const

  /** `function f({ s }) { return { r: <expr> } }`, with the expression given as a node. */
  const returning = (expr: unknown) => {
    const ast: any = transpile(
      `function f({ s = '' }) { return { r: 'SLOT' } }`
    ).ast
    let replaced = 0
    const walk = (node: any): any => {
      if (node === 'SLOT') {
        replaced++
        return expr
      }
      if (Array.isArray(node)) return node.map(walk)
      if (!node || typeof node !== 'object') return node
      return Object.fromEntries(
        Object.entries(node).map(([k, v]) => [k, walk(v)])
      )
    }
    const out = walk(ast)
    expect(replaced).toBe(1) // apparatus: the slot was there, once
    return out
  }
  /** A run that was refused: the result is the error (never a value), with this message. */
  const refusal = (r: any) => ({
    failed: r.error !== undefined && r.result === r.error,
    message: r.error?.message,
  })

  for (const [name, VM] of VMS) {
    it(`${name}: a regex node`, async () => {
      const r = await new VM().run(
        returning({ $expr: 'regex', pattern: '(a+)+$', flags: '' }),
        { s: 'aaa' },
        { fuel: 100 }
      )
      expect(refusal(r)).toEqual({ failed: true, message: REGEX_LEFT })
    })

    it(`${name}: a regex node as the argument of a method that used to take one`, async () => {
      const r = await new VM().run(
        returning({
          $expr: 'methodCall',
          object: { $expr: 'ident', name: 's' },
          method: 'replace',
          arguments: [
            { $expr: 'regex', pattern: 'a', flags: 'g' },
            { $expr: 'literal', value: 'b' },
          ],
        }),
        { s: 'aaa' },
        { fuel: 100 }
      )
      expect(refusal(r)).toEqual({ failed: true, message: REGEX_LEFT })
    })

    it(`${name}: match and search, called on a string`, async () => {
      for (const method of ['match', 'search', 'matchAll']) {
        const r = await new VM().run(
          returning({
            $expr: 'methodCall',
            object: { $expr: 'ident', name: 's' },
            method,
            arguments: [{ $expr: 'literal', value: '(a+)+$' }],
          }),
          { s: 'a'.repeat(30) + '!' },
          { fuel: 100, timeoutMs: 1000 }
        )
        // with the reason, and before anything ran
        expect([method, refusal(r)]).toEqual([
          method,
          { failed: true, message: REGEX_LEFT },
        ])
        expect(r.fuelUsed).toBeLessThan(2)
      }
    })

    it(`${name}: a regexMatch step`, async () => {
      const r = await new VM().run(
        {
          op: 'seq',
          steps: [
            { op: 'regexMatch', pattern: '(a+)+$', value: 'aaa', result: 'm' },
            { op: 'return', schema: { type: 'object' } },
          ],
        } as any,
        {},
        { fuel: 100 }
      )
      expect(refusal(r)).toEqual({
        failed: true,
        message: `Unknown Atom: regexMatch (${REGEX_LEFT})`,
      })
    })
  }

  it("a host's own regexMatch atom is the host's: the reason is only for a VM without one", async () => {
    // a host that wants regex builds its own atom (the hardening guide says how, in a worker)
    const { defineAtom } = await import('./runtime')
    const mine = defineAtom(
      'regexMatch',
      {
        type: 'object',
        properties: { pattern: { type: 'string' }, value: { type: 'string' } },
        required: ['pattern', 'value'],
      } as any,
      { type: 'boolean' } as any,
      async ({ pattern, value }: any) => value.includes(pattern),
      { effects: 'pure', cost: 1 }
    )
    const vm = new AgentVM({ regexMatch: mine })
    const ast = transpile(
      `function f({ s = '' }) { const m = regexMatch({ pattern: 'a', value: s })\n return { m } }`,
      { atoms: vm.atoms as any }
    ).ast
    expect((await vm.run(ast, { s: 'cat' })).result).toEqual({ m: true })
  })

  it('the reason says what happened and nothing about the program', () => {
    expect(REGEX_LEFT).toMatch(/left the VM in 0\.15/)
    expect(REGEX_LEFT).toMatch(/compiled before/)
    expect(REGEX_LEFT.length).toBeLessThan(160)
  })
})
