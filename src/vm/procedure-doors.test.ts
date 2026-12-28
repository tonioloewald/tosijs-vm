/**
 * Every use of the host's procedure store goes through the same checks (#4955).
 *
 * The store is the host's, and a guest names what it wants from it. So a token is checked by
 * `admitProcedureToken` before the store sees it and when the store issues one, and a stored program
 * is checked by `checkAstVersion` when it comes back. The token check was written out three times, and
 * the scan that watched the doors was a pattern that a neighbour's check satisfied.
 *
 * This parses every shipped file of the VM. A store may only be used by calling a method on it, and:
 * - `get` and `delete` follow `if (!admitProcedureToken(t))` on the same token, which leaves;
 * - what `get` gives is passed to `checkAstVersion`, and what `put` gives to `admitProcedureToken`;
 * - only `procedureStoreOf` reads the capability, and only `admitProcedureToken` compares a length.
 *
 * What it cannot see: a store reached by a computed name, or a token changed between its check and its
 * use. It reads statements in order, not every path through them.
 */
import { describe, it, expect } from 'bun:test'
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FILES } from './capability-calls.probe'

interface Door {
  where: string
  problem?: string
}

function doors(file: string, source: string): Door[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: Door[] = []

  const bare = (e: ts.Node): ts.Node => {
    while (
      ts.isAsExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isParenthesizedExpression(e) ||
      ts.isAwaitExpression(e)
    )
      e = e.expression
    return e
  }
  /** The nearest parent that is not an `await`, a cast or a parenthesis. */
  const outer = (n: ts.Node): ts.Node => {
    let p = n.parent
    while (p !== bare(p)) p = p.parent
    return p
  }
  const functionOf = (n: ts.Node): ts.Node => {
    let p = n.parent
    while (p && !ts.isFunctionLike(p)) p = p.parent
    return p ?? sf
  }
  const all = (root: ts.Node, test: (n: ts.Node) => boolean): ts.Node[] => {
    const found: ts.Node[] = []
    const visit = (n: ts.Node) => {
      if (test(n)) found.push(n)
      ts.forEachChild(n, visit)
    }
    visit(root)
    return found
  }
  const callsTo = (root: ts.Node, name: string) =>
    all(
      root,
      (n) => ts.isCallExpression(n) && n.expression.getText(sf) === name
    ) as ts.CallExpression[]
  const leaves = (s: ts.Statement): boolean =>
    ts.isReturnStatement(s) ||
    ts.isThrowStatement(s) ||
    (ts.isBlock(s) && s.statements.length > 0 && leaves(s.statements.at(-1)!))
  const nameOf = (fn: ts.Node): string => {
    for (let p: ts.Node = fn; p; p = p.parent) {
      if (ts.isFunctionDeclaration(p) && p.name) return p.name.text
      if (ts.isVariableDeclaration(p)) return p.name.getText(sf)
    }
    return '<module>'
  }
  /** `if (!admitProcedureToken(<token>)) <leave>`, in `fn` itself, between two places. */
  const refusedUnlessAdmitted = (
    fn: ts.Node,
    token: string,
    from: number,
    to: number
  ) =>
    callsTo(fn, 'admitProcedureToken').some((c) => {
      const not = c.parent
      return (
        c.arguments[0]?.getText(sf) === token &&
        functionOf(c) === fn &&
        c.getStart(sf) > from &&
        c.getStart(sf) < to &&
        ts.isPrefixUnaryExpression(not) &&
        not.operator === ts.SyntaxKind.ExclamationToken &&
        ts.isIfStatement(not.parent) &&
        not.parent.expression === not &&
        leaves(not.parent.thenStatement)
      )
    })
  /** The variable a call's result is kept in. */
  const keptIn = (call: ts.Node): string | undefined => {
    const p = outer(call)
    return ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)
      ? p.name.text
      : undefined
  }

  /** One use of a store: it must be a method call, and the checks for that method. */
  const use = (store: ts.Node) => {
    const fn = functionOf(store)
    const member = store.parent
    const call = member?.parent
    const named = (what: string) => `${file} › ${nameOf(fn)} › ${what}`
    if (
      !ts.isPropertyAccessExpression(member) ||
      member.expression !== store ||
      !ts.isCallExpression(call) ||
      call.expression !== member
    ) {
      out.push({
        where: named(store.parent.getText(sf).slice(0, 60)),
        problem: 'a store is used by calling a method on it, and nothing else',
      })
      return
    }
    const method = member.name.text
    const problems: string[] = []
    const at = call.getStart(sf)
    const token = call.arguments[0]?.getText(sf) ?? ''
    const kept = keptIn(call)
    if (method === 'get' || method === 'delete') {
      if (!refusedUnlessAdmitted(fn, token, -1, at))
        problems.push('the token is not admitted first')
    } else if (method !== 'put' && method !== 'sweep')
      problems.push('a method this guard has no rule for')
    if (
      method === 'put' &&
      !(kept && refusedUnlessAdmitted(fn, kept, at, Infinity))
    )
      problems.push('the token it issued is not admitted')
    if (
      method === 'get' &&
      !(
        kept &&
        callsTo(fn, 'checkAstVersion').some(
          (c) =>
            c.arguments[0]?.getText(sf) === kept &&
            functionOf(c) === fn &&
            c.getStart(sf) > at &&
            ts.isExpressionStatement(c.parent) &&
            c.parent.parent === (fn as ts.FunctionDeclaration).body
        )
      )
    )
      problems.push('the program it returned is not version-checked')
    out.push({
      where: named(method),
      problem: problems.join('; ') || undefined,
    })
  }

  for (const accessor of callsTo(sf, 'procedureStoreOf')) {
    const p = outer(accessor)
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) {
      const name = p.name
      // a property of the same name is not the variable
      for (const n of all(
        functionOf(accessor),
        (n) => ts.isIdentifier(n) && n.text === name.text && n !== name
      ))
        if (!(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n))
          use(n)
    } else use(accessor)
  }
  for (const n of all(
    sf,
    (n) => ts.isPropertyAccessExpression(n) && n.name.text === 'procedures'
  ))
    if (nameOf(functionOf(n)) !== 'procedureStoreOf')
      out.push({
        where: `${file} › ${n.getText(sf)}`,
        problem: 'the capability is read by procedureStoreOf only',
      })
  for (const n of all(
    sf,
    (n) => ts.isIdentifier(n) && n.text === 'MAX_PROCEDURE_TOKEN'
  ))
    if (
      ts.isBinaryExpression(n.parent) &&
      nameOf(functionOf(n)) !== 'admitProcedureToken'
    )
      out.push({
        where: `${file} › ${n.parent.getText(sf)}`,
        problem: 'a token is measured by admitProcedureToken only',
      })
  return out
}

describe('the procedure store', () => {
  it('is used only through its checks', () => {
    const found = FILES.flatMap((f) =>
      doors(f, readFileSync(join(import.meta.dir, f), 'utf8'))
    )
    expect(found.filter((d) => d.problem)).toEqual([])
    // exact: a new door is looked at, checked or not
    expect(found.map((d) => d.where).sort()).toEqual([
      'runtime.ts › clearExpiredProcedures › sweep',
      'runtime.ts › releaseProcedure › delete',
      'runtime.ts › resolveProcedureToken › get',
      'runtime.ts › storeProcedure › put',
    ])
  })

  const GOOD = {
    get: `async function f(t) { if (!admitProcedureToken(t)) throw 1; const ast = await procedureStoreOf(c, 'f').get(t); checkAstVersion(ast, 'f'); return ast }`,
    delete: `async function f(t) { const s = procedureStoreOf(c, 'f'); if (!admitProcedureToken(t)) return false; return s.delete(t) }`,
    put: `async function f(a) { const s = procedureStoreOf(c, 'f'); const t: unknown = await s.put(a); if (!admitProcedureToken(t)) { throw 1 } return t }`,
  }
  for (const [name, source] of Object.entries(GOOD))
    it(`accepts a checked ${name}`, () => {
      expect(doors('x.ts', source)).toEqual([
        { where: `x.ts › f › ${name}`, problem: undefined },
      ])
    })

  const BAD: Record<string, string> = {
    'a get with no token check': `async function f(t) { const ast = await procedureStoreOf(c, 'f').get(t); checkAstVersion(ast, 'f') }`,
    'a get that checks another token': `async function f(t, u) { if (!admitProcedureToken(u)) throw 1; const ast = await procedureStoreOf(c, 'f').get(t); checkAstVersion(ast, 'f') }`,
    'a check that does not leave': `async function f(t) { if (!admitProcedureToken(t)) log(t); const ast = await procedureStoreOf(c, 'f').get(t); checkAstVersion(ast, 'f') }`,
    'a check after the call': `async function f(t) { const ast = await procedureStoreOf(c, 'f').get(t); if (!admitProcedureToken(t)) throw 1; checkAstVersion(ast, 'f') }`,
    'half the check': `async function f(t) { if (!isProcedureToken(t)) throw 1; const ast = await procedureStoreOf(c, 'f').get(t); checkAstVersion(ast, 'f') }`,
    "a neighbour's check": `function g(t) { if (!admitProcedureToken(t)) throw 1 }\nasync function f(t) { return procedureStoreOf(c, 'f').delete(t) }`,
    'a get with no version check': `async function f(t) { if (!admitProcedureToken(t)) throw 1; return procedureStoreOf(c, 'f').get(t) }`,
    'a version check on some paths': `async function f(t) { if (!admitProcedureToken(t)) throw 1; const ast = await procedureStoreOf(c, 'f').get(t); if (x) { checkAstVersion(ast, 'f') } return ast }`,
    'a put whose token is not checked': `async function f(a) { return procedureStoreOf(c, 'f').put(a) }`,
    'a store handed on': `function f(t) { const s = procedureStoreOf(c, 'f'); return other(s, t) }`,
    'a method taken off the store': `function f(t) { const { get } = procedureStoreOf(c, 'f'); return get(t) }`,
    'the capability read directly': `function f(ctx, t) { return ctx.capabilities.procedures.get(t) }`,
    'a length compared by hand': `function f(t) { return t.length > MAX_PROCEDURE_TOKEN }`,
  }
  for (const [name, source] of Object.entries(BAD))
    it(`refuses ${name}`, () => {
      expect(doors('x.ts', source).filter((d) => d.problem)).not.toEqual([])
    })
})
