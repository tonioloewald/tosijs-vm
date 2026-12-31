/**
 * The VM contains no parser: asserted structurally.
 *
 * Its value here is a negative claim, *there is no parser in this bundle*, so no parser defect is
 * reachable from guest input. A negative claim needs a guard that fails when it stops being true.
 * Three checks, because each can pass while another fails: the import graph, PARSED (a regex
 * looking for `from '../ajs/core'` sees neither `import(…)` nor a re-export); the behaviour, that
 * source is refused with a message that teaches the fix; and the built file.
 *
 * And the controls, since each of those is satisfied by a walker that finds nothing and a VM that
 * does nothing: the same walk FINDS the parser from `ajs/eval.ts`, the eval bundle DOES contain it, and the
 * VM still runs a program. The compiler reaches no package either: the parser is our own.
 */
import { describe, it, expect } from 'bun:test'
import ts from 'typescript'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname, resolve, relative } from 'node:path'

const VM_DIR = import.meta.dir
const ROOT = join(VM_DIR, '..', '..')

/** Every module of ours reachable from `entry`, and every package named along the way. */
function importGraph(entry: string): { files: string[]; bare: string[] } {
  const files = new Set<string>()
  const bare = new Set<string>()
  const queue = [entry]
  while (queue.length) {
    const file = queue.pop()!
    if (files.has(file)) continue
    files.add(file)
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true
    )
    const reach = (spec: string) => {
      if (!spec.startsWith('.')) return void bare.add(spec)
      const path = resolve(dirname(file), spec)
      queue.push(existsSync(path) ? path : `${path}.ts`) // a file that is not there throws
    }
    const visit = (n: ts.Node): void => {
      // `import type` is erased, and cannot pull code into a bundle
      const erased =
        (ts.isImportDeclaration(n) && n.importClause?.isTypeOnly) ||
        (ts.isExportDeclaration(n) && n.isTypeOnly)
      if (
        (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) &&
        !erased &&
        n.moduleSpecifier &&
        ts.isStringLiteral(n.moduleSpecifier)
      )
        reach(n.moduleSpecifier.text)
      if (
        ts.isCallExpression(n) &&
        (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(n.expression) && n.expression.text === 'require')) &&
        n.arguments[0]
      )
        reach(
          ts.isStringLiteral(n.arguments[0])
            ? n.arguments[0].text
            : '<a computed import>'
        )
      ts.forEachChild(n, visit)
    }
    visit(source)
  }
  return {
    files: [...files].map((f) => relative(ROOT, f)).sort(),
    bare: [...bare].sort(),
  }
}

describe('the VM reaches no parser, and no package', () => {
  const { files, bare } = importGraph(join(VM_DIR, 'ast.ts'))

  it('imports nothing of the compiler', () => {
    expect(files.filter((f) => f.startsWith('src/ajs/'))).toEqual([])
  })

  it('imports no package at all, in any form', () => {
    expect(bare).toEqual([])
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    expect(pkg.dependencies).toBeUndefined()
  })

  it('CONTROL: the walk saw the VM, and finds a parser where there is one', () => {
    expect(files).toContain('src/vm/vm.ts')
    expect(files).toContain('src/vm/runtime.ts')
    const compiler = importGraph(join(ROOT, 'src', 'ajs', 'eval.ts'))
    expect(compiler.files).toContain('src/ajs/core.ts')
    expect(compiler.files).toContain('src/vm/vm.ts')
    expect(compiler.files).toContain('src/ajs/parse.ts')
    expect(compiler.bare).toEqual([])
  })
})

describe('a program runs, and source is refused with what to do instead', () => {
  it('source', () => {
    // In a SUBPROCESS, where only this entry is loaded: the claim is about what the entry brings
    // with it, and another test file's imports are no part of that.
    const proc = Bun.spawnSync([
      'bun',
      '-e',
      `import { AgentVM } from '${join(VM_DIR, 'ast.ts')}'
       try {
         await new AgentVM().run('function f() { return { a: 1 } }', {})
         console.log('NO_ERROR')
       } catch (e) { console.log(JSON.stringify(String(e.message))) }`,
    ])
    const message = new TextDecoder().decode(proc.stdout).trim()
    expect(message).toContain('AgentVM runs an AST, not source')
    expect(message).toContain('transpile')
  })

  it('a program', async () => {
    const { AgentVM } = await import('./ast')
    const r = await new AgentVM().run(
      { op: 'seq', steps: [{ op: 'return', value: { answer: 42 } }] } as any,
      {}
    )
    expect(r.error).toBeFalsy()
    expect(r.result).toEqual({ answer: 42 })
  })
})

describe('the built file', () => {
  const dist = (...n: string[]) => join(ROOT, 'dist', ...n)
  const built = existsSync(dist('ast.js'))

  it('exists in CI, which builds before it tests', () => {
    if (process.env.CI) expect(built).toBe(true)
  })

  it.skipIf(!built)('holds no parser and imports nothing', () => {
    // the entry, and the chunk of the VM it shares with `tosijs-vm`
    const entry = readFileSync(dist('ast.js'), 'utf8')
    const chunks = [...entry.matchAll(/from"\.\/(vm-\w+\.js)"/g)].map(
      (m) => m[1]
    )
    expect(chunks.length).toBe(1)
    const vm = readFileSync(dist(chunks[0]), 'utf8')
    const withParser = readFileSync(dist('test', 'eval.js'), 'utf8')
    // (what the tokenizer says of a string with no end)
    const PARSER = 'is never closed'
    expect(vm.includes(PARSER)).toBe(false)
    // its statements, not a scan of its text: an error message quotes an import
    const imports = ts
      .createSourceFile('ast.js', vm, ts.ScriptTarget.Latest)
      .statements.filter(
        (s) =>
          ts.isImportDeclaration(s) ||
          (ts.isExportDeclaration(s) && s.moduleSpecifier)
      )
    expect(imports.length).toBe(0)
    // the controls: the other bundle has one, and is much the larger for it
    expect(withParser.includes(PARSER)).toBe(true)
    expect(vm.length).toBeLessThan(withParser.length * 0.8)
  })
})
