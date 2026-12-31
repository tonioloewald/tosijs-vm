/**
 * What JavaScript refuses before a program runs, and a grammar can't say: a name declared twice in one place,
 * and a `break` or `continue` with nothing to leave.
 *
 * One walk over the tree; each name is looked up where it is declared and in the function around it.
 */

interface Scope {
  /** by `let`, `const`, a parameter, `catch`, or a function in a block */
  own: Set<string>
  /** by a `var` here or in a block of this one, or a function of the function's own body */
  shared: Set<string>
  isFunction: boolean
}

/** Every name a pattern binds. */
function bound(pattern: any, out: any[] = []): any[] {
  if (!pattern) return out
  switch (pattern.type) {
    case 'Identifier':
      out.push(pattern)
      break
    case 'ObjectPattern':
      for (const each of pattern.properties) bound(each.value ?? each, out)
      break
    case 'ArrayPattern':
      for (const each of pattern.elements) bound(each, out)
      break
    case 'AssignmentPattern':
      bound(pattern.left, out)
      break
    case 'RestElement':
      bound(pattern.argument, out)
  }
  return out
}

export function checkScopes(
  program: any,
  fail: (at: number, message: string) => never
): void {
  const scopes: Scope[] = []
  let loops = 0
  let switches = 0

  const twice = (id: any): never =>
    fail(
      id.start,
      `'${id.name.slice(
        0,
        40
      )}' is declared already: use another name, or assign to it`
    )
  const declare = (id: any, isShared: boolean) => {
    const here = scopes[scopes.length - 1]
    if (!isShared) {
      if (here.own.has(id.name) || here.shared.has(id.name)) twice(id)
      here.own.add(id.name)
      return
    }
    for (let i = scopes.length - 1; i >= 0; i--) {
      const scope = scopes[i]
      if (scope.own.has(id.name)) twice(id)
      // (a second `var` has said it to every scope from here out)
      if (scope.shared.has(id.name)) return
      scope.shared.add(id.name)
      if (scope.isFunction) return
    }
  }
  const scoped = (isFunction: boolean, inner: () => void) => {
    scopes.push({ own: new Set(), shared: new Set(), isFunction })
    inner()
    scopes.pop()
  }

  const functionOf = (node: any) => {
    const outer = [loops, switches]
    loops = switches = 0
    scoped(true, () => {
      const names = new Set<string>()
      for (const param of node.params)
        for (const id of bound(param)) {
          if (names.has(id.name)) twice(id)
          names.add(id.name)
        }
      node.params.forEach(visit)
      if (node.body.type !== 'BlockStatement') return visit(node.body)
      const here = scopes[scopes.length - 1]
      statements(node.body.body, true, () => {
        for (const id of node.params.flatMap((each: any) => bound(each)))
          if (here.own.has(id.name)) twice(lexical(node.body.body, id.name))
      })
    })
    ;[loops, switches] = outer
  }
  /** The declaration that repeats a parameter: the one to point at. */
  const lexical = (body: any[], name: string): any =>
    body
      .filter((s) => s.type === 'VariableDeclaration')
      .flatMap((s) => s.declarations.flatMap((d: any) => bound(d.id)))
      .find((id) => id.name === name)

  const statements = (
    body: any[],
    isFunctionBody: boolean,
    after?: () => void
  ) => {
    for (const each of body)
      if (each.type === 'FunctionDeclaration') declare(each.id, isFunctionBody)
    body.forEach(visit)
    after?.()
  }

  const visit = (node: any): void => {
    if (!node) return
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return functionOf(node)
      case 'BlockStatement':
        return scoped(false, () => statements(node.body, false))
      case 'VariableDeclaration':
        for (const each of node.declarations) {
          for (const id of bound(each.id)) declare(id, node.kind === 'var')
          visit(each.id)
          visit(each.init)
        }
        return
      case 'ForStatement':
      case 'ForOfStatement':
      case 'ForInStatement':
        return scoped(false, () => {
          visit(node.init ?? node.left)
          visit(node.test ?? node.right)
          visit(node.update)
          loops++
          visit(node.body)
          loops--
        })
      case 'WhileStatement':
      case 'DoWhileStatement':
        visit(node.test)
        loops++
        visit(node.body)
        loops--
        return
      case 'SwitchStatement':
        visit(node.discriminant)
        switches++
        scoped(false, () =>
          statements(
            node.cases.flatMap((each: any) => each.consequent),
            false,
            () => node.cases.forEach((each: any) => visit(each.test))
          )
        )
        switches--
        return
      case 'CatchClause':
        return scoped(false, () => {
          for (const id of bound(node.param)) declare(id, false)
          visit(node.param)
          // its body is one scope with what is caught, for `let`; a `var` may repeat a plain name
          const caught = scopes[scopes.length - 1]
          if (node.param?.type === 'Identifier') {
            const repeated = node.body.body
              .filter(
                (s: any) =>
                  (s.type === 'VariableDeclaration' && s.kind !== 'var') ||
                  s.type === 'FunctionDeclaration'
              )
              .flatMap((s: any) =>
                s.id ? [s.id] : s.declarations.flatMap((d: any) => bound(d.id))
              )
              .find((id: any) => id.name === node.param.name)
            if (repeated) twice(repeated)
            caught.own.clear()
          }
          statements(node.body.body, false)
        })
      case 'BreakStatement':
      case 'ContinueStatement': {
        const isBreak = node.type === 'BreakStatement'
        if (node.label) fail(node.start, 'A label is not supported')
        if (!loops && !(isBreak && switches))
          fail(
            node.start,
            isBreak
              ? "'break' stands outside a loop"
              : "'continue' stands outside a loop"
          )
        return
      }
    }
    for (const key in node) {
      if (key === 'loc' || key === 'typeAnnotation' || key === 'returnType')
        continue
      const child = node[key]
      if (Array.isArray(child)) child.forEach(visit)
      else if (child && typeof child === 'object' && child.type) visit(child)
    }
  }

  scoped(true, () => statements(program.body, false))
}
