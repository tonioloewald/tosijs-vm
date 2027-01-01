/**
 * Common forms, written as the simpler ones the emitter takes. A form is rewritten only where the result does
 * exactly what JavaScript does; anywhere else the tree is left as it was, and the emitter refuses it, saying
 * what to write. What is compiled is what an author who wrote the simpler form would have got.
 *
 *   { n: xs.map(f), p: price({ id }) }      each on a `const` before the statement, in the order they ran
 *   xs.some(f), every, flatMap, forEach     filter, map and for...of
 *   xs.map((x, i) => …)                     a counter
 *   const { a, b = 1 } = o, ({ a }) => …    a read for each name
 *   for (;;), break, continue, switch       while and if
 *   o.a = v, xs[i] += 1, { [k]: v }         Object.assign, which changes its first argument
 *   xs.push(...ys), Math.max(...xs)         a loop, and reduce
 *   throw new Error(m), new Set(xs)         Error(m), Set(xs)
 *   const RATE = 2 before the functions     in each function that reads it
 */
import { addAll } from './add-all'

type Node = any

/** Calls that change what they are called on, or may (a helper, an atom, a method we don't know). */
const READS_ONLY = new Set([
  ...['at', 'charAt', 'charCodeAt', 'codePointAt', 'concat', 'endsWith'],
  ...['entries', 'filter', 'find', 'flat', 'flatMap', 'every', 'some', 'has'],
  ...['includes', 'indexOf', 'join', 'keys', 'lastIndexOf', 'map', 'padEnd'],
  ...['padStart', 'reduce', 'repeat', 'replaceAll', 'slice', 'split'],
  ...['startsWith', 'substring', 'toFixed', 'toLowerCase', 'toReversed'],
  ...['toSorted', 'toString', 'toUpperCase', 'trim', 'trimEnd', 'trimStart'],
  ...['values', 'with'],
])
const PURE_NAMESPACES = new Set(['Math', 'JSON', 'Number', 'String'])
const PURE_CALLS = new Set([
  ...['Number', 'String', 'Boolean', 'parseInt', 'parseFloat', 'Set', 'isNaN'],
])
const WITH_CALLBACK = new Set([
  ...['map', 'filter', 'find', 'reduce', 'some', 'every', 'flatMap'],
  ...['sort', 'toSorted'],
])
/** Functions of the language's own: every other name called is a helper, or an atom of the host's. */
const OWN_CALLS = new Set([
  ...['parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Number', 'String'],
  ...['Boolean', 'encodeURI', 'decodeURI', 'encodeURIComponent'],
  ...['decodeURIComponent', 'Set', 'Date', 'Error', 'filter'],
])
const CONVERSIONS = new Set(['String', 'Number', 'Boolean'])
const ERRORS = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError'])
const FUNCTIONS = new Set([
  'ArrowFunctionExpression',
  'FunctionExpression',
  'FunctionDeclaration',
])
const LOOPS = new Set([
  ...['ForStatement', 'ForOfStatement', 'ForInStatement'],
  ...['WhileStatement', 'DoWhileStatement'],
])

/** Nodes that copies of the top-level constants may add to a program. */
const MAX_COPIED = 10_000
const LOGICAL_ASSIGNMENT = new Set(['??=', '||=', '&&='])

/**
 * Looks at a node that one `lower` may take, for each node of the program. Each is lowered once, and what is
 * asked of it is asked a few times, so this is never met. It is here so that a mistake in that is refused, and
 * can't hold a host: nothing limits a compiler from outside.
 */
const MAX_LOOKS = 100
let looks = 0
let looksLeft = Infinity

const childrenOf = (node: Node): Node[] => {
  looks++
  if (--looksLeft < 0) throw new RangeError('Too much to work out')
  const out: Node[] = []
  for (const key in node) {
    if (key === 'loc' || key === 'typeAnnotation' || key === 'returnType')
      continue
    const child = node[key]
    if (Array.isArray(child)) {
      for (const each of child) if (each?.type) out.push(each)
    } else if (child && typeof child === 'object' && child.type) out.push(child)
  }
  return out
}

/** Does `found` hold of any node here, not looking inside those `skip` says? */
const holds = (
  node: Node,
  found: (n: Node) => boolean,
  skip: (n: Node) => boolean = () => false
): boolean =>
  !!node &&
  (found(node) ||
    (!skip(node) && childrenOf(node).some((each) => holds(each, found, skip))))

/**
 * Does it hold of any node here, outside the functions in it? Asked of a node and then of the one around it, so
 * each answer is kept.
 */
const remembered = (found: (n: Node) => boolean) => {
  const known = new WeakMap<Node, boolean>()
  const ask = (n: Node): boolean => {
    let is = known.get(n)
    if (is === undefined) {
      is = found(n) || (!FUNCTIONS.has(n.type) && childrenOf(n).some(ask))
      known.set(n, is)
    }
    return is
  }
  return ask
}
const hasVar = remembered(
  (n) => n.type === 'VariableDeclaration' && n.kind === 'var'
)
const hasReturn = remembered((n) => n.type === 'ReturnStatement')

const at = (from: Node, node: Node): Node => ({
  start: from.start,
  end: from.end,
  loc: from.loc,
  ...node,
})
const id = (from: Node, name: string) => at(from, { type: 'Identifier', name })
const literal = (from: Node, value: unknown) =>
  at(from, { type: 'Literal', value, raw: String(value) })
const member = (from: Node, object: Node, name: string) =>
  at(from, {
    type: 'MemberExpression',
    object,
    property: id(from, name),
    computed: false,
    optional: false,
  })
const itemAt = (from: Node, object: Node, index: number) =>
  at(from, {
    type: 'MemberExpression',
    object,
    property: literal(from, index),
    computed: true,
    optional: false,
  })
const call = (from: Node, callee: Node, args: Node[]) =>
  at(from, {
    type: 'CallExpression',
    callee,
    arguments: args,
    optional: false,
  })
const binary = (from: Node, operator: string, left: Node, right: Node) =>
  at(from, { type: 'BinaryExpression', operator, left, right })
const not = (from: Node, argument: Node) =>
  at(from, { type: 'UnaryExpression', operator: '!', prefix: true, argument })
const block = (from: Node, body: Node[]) =>
  at(from, { type: 'BlockStatement', body })
const declare = (from: Node, kind: string, name: string, init: Node) =>
  at(from, {
    type: 'VariableDeclaration',
    kind,
    declarations: [
      at(from, { type: 'VariableDeclarator', id: id(from, name), init }),
    ],
  })
const assign = (from: Node, name: string, right: Node) =>
  at(from, {
    type: 'ExpressionStatement',
    expression: at(from, {
      type: 'AssignmentExpression',
      operator: '=',
      left: id(from, name),
      right,
    }),
  })
/** `namespace.method(…)`, of the language's own */
const own = (from: Node, namespace: string, method: string, args: Node[]) =>
  call(from, member(from, id(from, namespace), method), args)
/** `{ [key]: value }` */
const keyed = (from: Node, key: Node, value: Node) =>
  own(from, 'Object', 'fromEntries', [
    at(from, {
      type: 'ArrayExpression',
      elements: [at(from, { type: 'ArrayExpression', elements: [key, value] })],
    }),
  ])
const when = (from: Node, test: Node, then: Node[], otherwise?: Node[]) =>
  at(from, {
    type: 'IfStatement',
    test,
    consequent: block(from, then),
    alternate: otherwise?.length ? block(from, otherwise) : null,
  })

const isFunction = (node: Node) =>
  node?.type === 'ArrowFunctionExpression' ||
  node?.type === 'FunctionExpression'
const methodOf = (node: Node): string | undefined =>
  node?.type === 'CallExpression' &&
  !node.optional &&
  node.callee.type === 'MemberExpression' &&
  !node.callee.computed &&
  !node.callee.optional
    ? node.callee.property.name
    : undefined

/** Every name a pattern binds. */
const boundBy = (pattern: Node, out: string[] = []): string[] => {
  if (pattern?.type === 'Identifier') out.push(pattern.name)
  else if (pattern?.type === 'AssignmentPattern') boundBy(pattern.left, out)
  else if (pattern?.type === 'RestElement') boundBy(pattern.argument, out)
  else if (pattern?.type === 'ArrayPattern')
    pattern.elements.forEach((each: Node) => boundBy(each, out))
  else if (pattern?.type === 'ObjectPattern')
    pattern.properties.forEach((each: Node) => boundBy(each.value ?? each, out))
  return out
}
/** The names `statements` declare for their own block. */
const declaredIn = (statements: Node[]): Set<string> =>
  new Set(
    statements
      .filter((s) => s.type === 'VariableDeclaration')
      .flatMap((s) => s.declarations.flatMap((d: Node) => boundBy(d.id)))
  )

/** The names these assign. */
const assignedIn = (nodes: Node[]): Set<string> => {
  const out = new Set<string>()
  const go = (n: Node): void => {
    if (n.type === 'AssignmentExpression')
      for (const name of boundBy(n.left)) out.add(name)
    else if (n.type === 'UpdateExpression') out.add(n.argument.name)
    childrenOf(n).forEach(go)
  }
  nodes.forEach(go)
  return out
}

/** Every name in it, whatever it names. */
const namesIn = (node: Node, out = new Set<string>()): Set<string> => {
  if (node.type === 'Identifier') out.add(node.name)
  for (const each of childrenOf(node)) namesIn(each, out)
  return out
}

/** `node` with each free read of a name in `reads` replaced by what it gives. Undefined if it is assigned. */
function substitute(
  node: Node,
  reads: Map<string, (from: Node) => Node>
): Node | undefined {
  let failed = false
  const go = (n: Node): Node => {
    if (n.type === 'Identifier') return reads.get(n.name)?.(n) ?? n
    // a scope inside may bind the name again: left to the author
    if (FUNCTIONS.has(n.type) || n.type === 'BlockStatement') {
      if (holds(n, (x) => x.type === 'Identifier' && reads.has(x.name)))
        failed = true
      return n
    }
    if (n.type === 'AssignmentExpression' || n.type === 'UpdateExpression')
      failed = true
    if (n.type === 'MemberExpression' && !n.computed)
      return { ...n, object: go(n.object) }
    if (n.type === 'Property')
      return {
        ...n,
        key: n.computed ? go(n.key) : n.key,
        value: go(n.value),
        shorthand: false,
      }
    const out = { ...n }
    for (const key in n) {
      if (key === 'loc' || key === 'typeAnnotation') continue
      const child = n[key]
      if (Array.isArray(child))
        out[key] = child.map((each) => (each?.type ? go(each) : each))
      else if (child && typeof child === 'object' && child.type)
        out[key] = go(child)
    }
    return out
  }
  const result = go(node)
  return failed ? undefined : result
}

/** Rewrites the functions' bodies. Gives how many nodes it looked at, for each that there was. */
export function lower(functions: Node[], constants: Node[] = []): number {
  try {
    return lowered(functions, constants)
  } finally {
    looksLeft = Infinity
  }
}

function lowered(functions: Node[], constants: Node[]): number {
  const names = new Set<string>()
  looks = 0
  for (const each of [...functions, ...constants]) namesIn(each, names)
  const size = looks
  looksLeft = MAX_LOOKS * (size + 100)
  const helpers = new Map<string, Node>(
    functions.map((fn) => [fn.id?.name, fn])
  )
  const defined = new Set(helpers.keys())
  /** The names made here: what happens to one is no one else's business. */
  const ours = new Set<string>()
  /** By base, the number to try next: those before it are taken. */
  const numbers = new Map<string, number>()
  /** A name nothing in the program uses. */
  const fresh = (base: string): string => {
    let name = base
    let n = numbers.get(base) ?? 2
    while (names.has(name)) name = `${base}${n++}`
    numbers.set(base, n)
    names.add(name)
    ours.add(name)
    return name
  }

  // A helper takes plain names, and is given every one: a default, and what is taken apart, is said in its body.
  // (the last function is the program's own, and what it takes is a contract)
  for (const fn of functions.slice(0, -1)) {
    const first: Node[] = []
    fn.params = fn.params.map((param: Node) => {
      const isGiven = param.type === 'AssignmentPattern'
      const target = isGiven ? param.left : param
      if (
        (!isGiven && target.type === 'Identifier') ||
        param.type === 'RestElement'
      )
        return param
      const name =
        target.type === 'Identifier' ? target : id(target, fresh('value'))
      const isLeftOut = () =>
        binary(param, '===', id(param, name.name), id(param, 'undefined'))
      if (target.type !== 'Identifier')
        first.push(
          at(param, {
            type: 'VariableDeclaration',
            kind: 'let',
            declarations: [
              at(param, {
                type: 'VariableDeclarator',
                id: target,
                init: isGiven
                  ? at(param, {
                      type: 'ConditionalExpression',
                      test: isLeftOut(),
                      consequent: param.right,
                      alternate: id(param, name.name),
                    })
                  : id(param, name.name),
              }),
            ],
          })
        )
      else
        first.push(
          when(param, isLeftOut(), [
            at(param, {
              type: 'ExpressionStatement',
              expression: at(param, {
                type: 'AssignmentExpression',
                operator: '=',
                left: id(param, name.name),
                right: param.right,
              }),
            }),
          ])
        )
      return { ...name, optional: isGiven || target.optional }
    })
    if (first.length)
      fn.body = { ...fn.body, body: [...first, ...fn.body.body] }
  }
  /** Names that are assigned somewhere: any other holds what it was given first. */
  const assigned = assignedIn(functions)

  const answers = {
    any: new WeakMap<Node, boolean>(),
    others: new WeakMap<Node, boolean>(),
    things: new WeakMap<Node, boolean>(),
  }
  /**
   * Does evaluating this do anything a later or an earlier part could notice? `others`: to what isn't one of
   * ours. `things`: to a list or an object, not only to a variable. Asked of a node and then of the one around
   * it, so what it was is kept.
   */
  const mayChange = (n: Node, what: keyof typeof answers = 'any'): boolean => {
    if (!n) return false
    let is = answers[what].get(n)
    if (is === undefined) {
      is = does(n, what) || childrenOf(n).some((each) => mayChange(each, what))
      answers[what].set(n, is)
    }
    return is
  }
  const does = (n: Node, what: keyof typeof answers): boolean => {
    if (n.type === 'AssignmentExpression' || n.type === 'UpdateExpression') {
      const target = n.left ?? n.argument
      return what === 'things'
        ? target.type !== 'Identifier'
        : !(what === 'others' && ours.has(target.name))
    }
    if (n.type === 'NewExpression' || n.type === 'ThrowStatement') return true
    if (n.type !== 'CallExpression') return false
    const callee = n.callee
    if (callee.type === 'Identifier')
      return helpers.has(callee.name) || !PURE_CALLS.has(callee.name)
    if (callee.type !== 'MemberExpression' || callee.computed) return true
    if (
      callee.object.type === 'Identifier' &&
      PURE_NAMESPACES.has(callee.object.name)
    )
      return false
    if (what === 'others' && ours.has(callee.object.name)) return false
    return !READS_ONLY.has(callee.property.name)
  }

  // ---- patterns ----

  /** A read of a member, no more than a few deep: cheap to write out wherever its name was used. */
  const isShort = (node: Node, depth = 0): boolean =>
    (node.type === 'Identifier' && node.name.length < 50) ||
    (node.type === 'MemberExpression' &&
      depth < 3 &&
      String(node.property.name ?? node.property.value).length < 50 &&
      isShort(node.object, depth + 1))

  /**
   * The declarations that read what `pattern` names out of `from`. False for one we don't take.
   * What is compiled stays in proportion to the source: a path that grows long is given a name.
   */
  const unpack = (
    pattern: Node,
    from: Node,
    kind: string,
    out: Node[]
  ): boolean => {
    if (pattern.type === 'Identifier') {
      out.push(declare(pattern, kind, pattern.name, from))
      return true
    }
    if (pattern.type === 'AssignmentPattern') {
      let source = from
      const name =
        pattern.left.type === 'Identifier' ? pattern.left.name : undefined
      // `const a = o.a === undefined ? 1 : o.a`
      const value = at(pattern, {
        type: 'ConditionalExpression',
        test: binary(pattern, '===', source, id(pattern, 'undefined')),
        consequent: pattern.right,
        alternate: source,
      })
      if (name) {
        out.push(declare(pattern, kind, name, value))
        return true
      }
      source = id(pattern, fresh('value'))
      out.push(declare(pattern, 'const', source.name, value))
      return unpack(pattern.left, source, kind, out)
    }
    if (!isShort(from)) {
      const name = fresh('value')
      out.push(declare(pattern, 'const', name, from))
      from = id(pattern, name)
    }
    if (pattern.type === 'ArrayPattern')
      return pattern.elements.every((each: Node, i: number) =>
        !each
          ? true
          : each.type === 'RestElement'
          ? unpack(
              each.argument,
              // a list, of a string too
              own(each, 'Array', 'from', [
                call(each, member(each, from, 'slice'), [literal(each, i)]),
              ]),
              kind,
              out
            )
          : unpack(each, itemAt(each, from, i), kind, out)
      )
    if (pattern.type !== 'ObjectPattern') return false
    return pattern.properties.every((each: Node) => {
      if (each.type === 'RestElement') return false
      if (each.computed) return false
      return unpack(
        each.value,
        each.key.type === 'Identifier'
          ? member(each, from, each.key.name)
          : at(each, {
              type: 'MemberExpression',
              object: from,
              property: each.key,
              computed: true,
              optional: false,
            }),
        kind,
        out
      )
    })
  }

  // ---- expressions ----

  /** `init` on a `const` of its own, and a read of it. */
  const keep = (base: string, init: Node, before: Node[]): Node => {
    const name = fresh(base)
    before.push(declare(init, 'const', name, init))
    return id(init, name)
  }

  /**
   * Parts evaluated one after another. Where one needs statements before it, those before it that could tell
   * are put on a `const` first, so that everything happens in the order it was written.
   *
   * A spread reads what is in a thing, and not only which thing it is: what is kept of it is a copy, `within` a
   * list or an object.
   */
  const inOrder = (
    nodes: Node[],
    before: Node[],
    held: boolean,
    within: 'ArrayExpression' | 'ObjectExpression' = 'ArrayExpression'
  ): Node[] => {
    const out: Node[] = []
    // Those not yet on a `const`, by what could tell: any statement, one that changes something, and for a
    // variable, which holds what it held whatever happens to its value, one that assigns it.
    let first: number[] = []
    let second: number[] = []
    const reads = new Map<string, number[]>()
    for (const node of nodes) {
      const isSettled = !first.length && !second.length && !reads.size
      const own: Node[] = isSettled ? before : []
      const isSpread = node?.type === 'SpreadElement'
      const made = value(isSpread ? node.argument : node, own, false, held)
      if (!isSettled && own.length) {
        const told = first
        // what was read before one that changes something is read before it still
        const last = first[first.length - 1] ?? -1
        addAll(
          told,
          second.filter((i) => i < last)
        )
        second = second.filter((i) => i > last)
        first = []
        if (second.length && own.some((each) => mayChange(each, 'others'))) {
          addAll(told, second)
          second = []
        }
        if (reads.size)
          for (const name of assignedIn(own)) {
            addAll(told, reads.get(name) ?? [])
            reads.delete(name)
          }
        for (const i of told.sort((a, b) => a - b)) {
          const earlier = out[i]
          if (earlier.type !== 'SpreadElement')
            out[i] = keep('value', earlier, before)
          else {
            const copy = at(earlier, {
              type: within,
              [within === 'ArrayExpression' ? 'elements' : 'properties']: [
                earlier,
              ],
            })
            out[i] = { ...earlier, argument: keep('value', copy, before) }
          }
        }
        for (const each of own) before.push(each)
      }
      const i = out.push(isSpread ? { ...node, argument: made } : made) - 1
      if (!made || made.type === 'Literal' || isFunction(made)) continue
      if (isSpread || made.type !== 'Identifier')
        (mayChange(made) ? first : second).push(i)
      else if (reads.has(made.name)) reads.get(made.name)!.push(i)
      else if (assigned.has(made.name)) reads.set(made.name, [i])
    }
    return out
  }

  /**
   * `node` with its callbacks and its calls of helpers and atoms taken out to `before`. `root` is one that
   * stands where the emitter takes one. Nothing is taken out of a part that is `held`: one that may be
   * evaluated again, or that we can't say when it is.
   */
  const value = (
    node: Node,
    before: Node[],
    root = false,
    held = false
  ): Node => {
    if (!node) return node
    switch (node.type) {
      case 'Literal':
      case 'Identifier':
        return node
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        return callback(node)
      case 'LogicalExpression': {
        const left = value(node.left, before, false, held)
        const own: Node[] = []
        const right = value(node.right, own, true, held)
        if (!own.length && right === node.right) return { ...node, left }
        if (held || (!own.length && !needsRoot(right)))
          return { ...node, left, right }
        const name = fresh('value')
        const so = id(node, name)
        const test =
          node.operator === '&&'
            ? so
            : node.operator === '||'
            ? not(node, so)
            : at(node, {
                type: 'LogicalExpression',
                operator: '||',
                left: binary(node, '===', so, literal(node, null)),
                right: binary(node, '===', so, id(node, 'undefined')),
              })
        before.push(
          declare(node, 'let', name, left),
          when(node, test, [...own, assign(node, name, right)])
        )
        return so
      }
      case 'ConditionalExpression': {
        const test = value(node.test, before, false, held)
        const [ifSo, ifNot]: Node[][] = [[], []]
        const consequent = value(node.consequent, ifSo, true, held)
        const alternate = value(node.alternate, ifNot, true, held)
        if (
          held ||
          (!ifSo.length &&
            !ifNot.length &&
            !needsRoot(consequent) &&
            !needsRoot(alternate))
        )
          return { ...node, test, consequent, alternate }
        const name = fresh('value')
        before.push(
          declare(node, 'let', name, null),
          when(
            node,
            test,
            [...ifSo, assign(node, name, consequent)],
            [...ifNot, assign(node, name, alternate)]
          )
        )
        return id(node, name)
      }
      case 'ChainExpression':
        return {
          ...node,
          expression: value(node.expression, before, false, true),
        }
      case 'MemberExpression': {
        const [object, property] = inOrder(
          node.computed ? [node.object, node.property] : [node.object],
          before,
          held
        )
        return { ...node, object, property: property ?? node.property }
      }
      case 'NewExpression':
        if (node.callee.type === 'Identifier' && node.callee.name === 'Set')
          return value(
            call(node, node.callee, node.arguments),
            before,
            root,
            held
          )
        return node
      case 'CallExpression':
        return calling(node, before, root, held)
      case 'BinaryExpression': {
        const [left, right] = inOrder([node.left, node.right], before, held)
        return { ...node, left, right }
      }
      case 'UnaryExpression':
        return { ...node, argument: value(node.argument, before, false, held) }
      case 'TemplateLiteral':
        return { ...node, expressions: inOrder(node.expressions, before, held) }
      case 'ArrayExpression':
        return { ...node, elements: inOrder(node.elements, before, held) }
      case 'ObjectExpression': {
        const isKeyed = (p: Node) => p.computed && p.key.type !== 'Literal'
        if (node.properties.some(isKeyed)) {
          // one object after another, into a new one
          const parts: Node[] = []
          let group: Node[] = []
          const close = () => {
            if (group.length)
              parts.push(
                at(node, { type: 'ObjectExpression', properties: group })
              )
            group = []
          }
          for (const each of node.properties)
            if (isKeyed(each)) {
              close()
              parts.push(keyed(each, each.key, each.value))
            } else group.push(each)
          close()
          return value(
            at(node, {
              type: 'ObjectExpression',
              properties: parts.map((part) =>
                at(part, { type: 'SpreadElement', argument: part })
              ),
            }),
            before,
            false,
            held
          )
        }
        const parts = node.properties.flatMap((p: Node) =>
          p.type === 'SpreadElement'
            ? [p]
            : p.computed
            ? [p.key, p.value]
            : [p.value]
        )
        const made = inOrder(parts, before, held, 'ObjectExpression')
        let i = 0
        return {
          ...node,
          properties: node.properties.map((p: Node) => {
            if (p.type === 'SpreadElement') return made[i++]
            const key = p.computed ? made[i++] : p.key
            const own = made[i++]
            return {
              ...p,
              key,
              value: own,
              shorthand: p.shorthand && own === p.value,
            }
          }),
        }
      }
    }
    return node
  }
  /** One the emitter takes only as a statement, or as all of what is assigned. */
  const needsRoot = (node: Node): boolean =>
    node?.type === 'CallExpression' &&
    ((node.callee.type === 'Identifier' &&
      (!OWN_CALLS.has(node.callee.name) || defined.has(node.callee.name))) ||
      (WITH_CALLBACK.has(methodOf(node) ?? '') &&
        isFunction(node.arguments[0])))

  /** `String(x)`, `Number(x)` and `Boolean(x)`, as the operators that do the same. */
  const converted = (node: Node, to: string, of: Node): Node => {
    if (to === 'String')
      return at(node, {
        type: 'TemplateLiteral',
        quasis: ['', ''].map((text, i) =>
          at(node, {
            type: 'TemplateElement',
            value: { raw: text, cooked: text },
            tail: i === 1,
          })
        ),
        expressions: [of],
      })
    if (to === 'Boolean') return not(node, not(node, of))
    return at(node, {
      type: 'UnaryExpression',
      operator: '+',
      prefix: true,
      argument: of,
    })
  }

  /**
   * `xs.map(price)` as `xs.map((x) => price(x))`, for a helper that takes no more than the method passes it. One
   * that takes two of `map` gets the index, as in JavaScript.
   */
  const inPlace = (
    node: Node,
    method: string | undefined
  ): Node | undefined => {
    const [named] = node.arguments
    if (
      named?.type !== 'Identifier' ||
      !(WITH_CALLBACK.has(method ?? '') || method === 'forEach')
    )
      return undefined
    const helper = helpers.get(named.name)
    if (
      !helper ||
      !helper.params.length ||
      helper.params.length > 2 ||
      helper.params.some((p: Node) => p.type === 'RestElement')
    )
      return undefined
    const params = helper.params.map(() => id(named, fresh('item')))
    const fn = at(named, {
      type: 'ArrowFunctionExpression',
      params,
      body: call(named, named, params),
      expression: true,
    })
    return { ...node, arguments: [fn, ...node.arguments.slice(1)] }
  }

  const calling = (
    node: Node,
    before: Node[],
    root: boolean,
    held: boolean
  ): Node => {
    const { callee } = node
    const method = methodOf(node)
    const [only] = node.arguments
    if (
      callee.type === 'Identifier' &&
      CONVERSIONS.has(callee.name) &&
      !defined.has(callee.name) &&
      node.arguments.length === 1 &&
      only.type !== 'SpreadElement'
    )
      return value(converted(node, callee.name, only), before, root, held)
    if (
      WITH_CALLBACK.has(method ?? '') &&
      only?.type === 'Identifier' &&
      CONVERSIONS.has(only.name) &&
      !defined.has(only.name) &&
      node.arguments.length === 1
    ) {
      // `xs.filter(Boolean)`
      const item = id(only, fresh('item'))
      const fn = at(only, {
        type: 'ArrowFunctionExpression',
        params: [item],
        body: converted(only, only.name, item),
        expression: true,
      })
      return value({ ...node, arguments: [fn] }, before, root, held)
    }
    const written = inPlace(node, method)
    if (written) return value(written, before, root, held)
    if (
      (method === 'max' || method === 'min') &&
      callee.object.name === 'Math' &&
      node.arguments.some((a: Node) => a.type === 'SpreadElement')
    ) {
      const [a, b] = [id(node, fresh('a')), id(node, fresh('b'))]
      const all =
        node.arguments.length === 1
          ? node.arguments[0].argument
          : at(node, { type: 'ArrayExpression', elements: node.arguments })
      return value(
        call(node, member(node, all, 'reduce'), [
          at(node, {
            type: 'ArrowFunctionExpression',
            params: [a, b],
            body: own(node, 'Math', method, [a, b]),
            expression: true,
          }),
          member(
            node,
            id(node, 'Number'),
            method === 'max' ? 'NEGATIVE_INFINITY' : 'POSITIVE_INFINITY'
          ),
        ]),
        before,
        root,
        held
      )
    }
    if (
      !method ||
      !WITH_CALLBACK.has(method) ||
      !isFunction(node.arguments[0])
    ) {
      if (callee.type !== 'MemberExpression') {
        const made = {
          ...node,
          arguments: inOrder(node.arguments, before, held),
        }
        return root || held || !needsRoot(made)
          ? made
          : keep('result', made, before)
      }
      const [object, ...rest] = inOrder(
        [
          callee.object,
          ...(callee.computed ? [callee.property] : []),
          ...node.arguments,
        ],
        before,
        held
      )
      const property = callee.computed ? rest.shift() : callee.property
      return {
        ...node,
        callee: { ...callee, object, property },
        arguments: rest,
      }
    }
    // (a call may be all of what `map`'s callback is)
    const f = callback(
      node.arguments[0],
      method === 'map' || method === 'flatMap'
    )
    if (held) return { ...node, arguments: [f, ...node.arguments.slice(1)] }
    const [object, ...rest] = inOrder(
      [callee.object, ...node.arguments.slice(1)],
      before,
      false
    )
    const made = (name: string, fn: Node) =>
      call(node, member(callee, object, name), [fn, ...rest])
    const give = (base: string, init: Node) =>
      root ? init : keep(base, init, before)

    if (
      method === 'some' ||
      method === 'every' ||
      (method === 'find' &&
        (f.body.type === 'BlockStatement' || f.params.length > 1))
    )
      return (
        (!rest.length &&
          search(node, method, object, f, node.arguments[0], before)) ||
        node
      )
    if (method === 'filter' && f.body.type === 'BlockStatement') {
      const init = kept(node, object, f)
      if (init) return give('filtered', init)
    }
    if (method === 'flatMap') {
      const written = node.arguments[0]
      const list =
        !rest.length && (f.params.length > 1 || mayChange(written, 'things'))
          ? listOf(node, object, f, written, before)
          : keep('mapped', made('map', f), before)
      return list ? call(node, member(node, list, 'flat'), []) : node
    }
    if (
      method === 'map' &&
      f.params.length === 2 &&
      f.params.every((p: Node) => p.type === 'Identifier')
    ) {
      const [item, index] = f.params
      const counter = fresh('index')
      before.push(declare(node, 'let', counter, literal(node, -1)))
      const body =
        f.body.type === 'BlockStatement'
          ? f.body.body
          : [at(f.body, { type: 'ReturnStatement', argument: f.body })]
      return give(
        'mapped',
        made('map', {
          ...f,
          params: [item],
          body: block(f.body, [...counted(node, counter, index), ...body]),
        })
      )
    }
    return give(NAMES[method], made(method, f))
  }
  /** `item`, and the statement that gives a callback its own copy of it, where the callback assigns it. */
  const ownItem = (item: Node, body: Node): [Node, Node[]] => {
    if (!assigned.has(item.name) || !assignedIn([body]).has(item.name))
      return [item, []]
    const name = id(item, fresh('item'))
    return [name, [declare(item, 'let', item.name, name)]]
  }

  /** A new array of what `f` keeps of `object`, for a callback that is a block, which `filter` can't take. */
  const kept = (node: Node, object: Node, f: Node): Node | undefined => {
    if (f.params.length !== 1 || f.params[0].type !== 'Identifier')
      return undefined
    const answer = fresh('keep')
    const list = fresh('kept')
    const body = answered(f.body.body, answer)
    if (!body) return undefined
    const [item, opening] = ownItem(f.params[0], f.body)
    return call(node, member(node, object, 'reduce'), [
      {
        ...f,
        params: [id(node, list), item],
        body: block(f.body, [
          ...opening,
          declare(node, 'let', answer, null),
          ...body,
          when(node, id(node, answer), [
            at(node, {
              type: 'ExpressionStatement',
              expression: call(node, member(node, id(node, list), 'push'), [
                item,
              ]),
            }),
          ]),
          at(node, { type: 'ReturnStatement', argument: id(node, list) }),
        ]),
      },
      at(node, { type: 'ArrayExpression', elements: [] }),
    ])
  }

  /**
   * `some`, `every` and `find` as a loop that asks nothing more once it has its answer: what the callback would
   * do with a later item, or fail to do, doesn't happen.
   */
  const search = (
    node: Node,
    method: string,
    object: Node,
    f: Node,
    asWritten: Node,
    before: Node[]
  ): Node | undefined => {
    const [param, index] = f.params
    if (
      !f.params.length ||
      f.params.length > 2 ||
      !f.params.every((p: Node) => p.type === 'Identifier') ||
      hasVar(f.body)
    )
      return undefined
    const isBlock = f.body.type === 'BlockStatement'
    const answer = isBlock ? fresh('keep') : ''
    const body = isBlock ? answered(f.body.body, answer) : []
    if (!body) return undefined
    const [item, opening] = ownItem(param, f.body)
    const test = isBlock ? id(node, answer) : f.body
    const found = fresh('found')
    const looking = method === 'find' ? fresh('looking') : found
    const isOn =
      method === 'some' ? not(node, id(node, found)) : id(node, looking)
    before.push(
      declare(
        node,
        'let',
        found,
        method === 'find'
          ? id(node, 'undefined')
          : literal(node, method === 'every')
      ),
      ...(method === 'find'
        ? [declare(node, 'let', looking, literal(node, true))]
        : []),
      ...turns(node, method, object, item, index, asWritten, isOn, [
        ...opening,
        ...(isBlock ? [declare(node, 'let', answer, null)] : []),
        ...body,
        when(node, method === 'every' ? not(node, test) : test, [
          ...(method === 'find' ? [assign(node, found, item)] : []),
          assign(node, looking, literal(node, method === 'some')),
        ]),
      ])
    )
    return id(node, found)
  }

  /** A list of what `f` gives for each item, for a callback that may change the list it goes through. */
  const listOf = (
    node: Node,
    object: Node,
    f: Node,
    asWritten: Node,
    before: Node[]
  ): Node | undefined => {
    const [item, index] = f.params
    if (
      !f.params.length ||
      f.params.length > 2 ||
      !f.params.every((p: Node) => p.type === 'Identifier') ||
      hasVar(f.body)
    )
      return undefined
    const isBlock = f.body.type === 'BlockStatement'
    const answer = isBlock ? fresh('keep') : ''
    const body = isBlock ? answered(f.body.body, answer) : []
    if (!body) return undefined
    const list = fresh('mapped')
    // (a call the emitter takes only as all of what is assigned)
    const made = needsRoot(f.body) ? fresh('result') : ''
    before.push(
      declare(
        node,
        'const',
        list,
        at(node, { type: 'ArrayExpression', elements: [] })
      ),
      ...turns(node, 'flatMap', object, item, index, asWritten, undefined, [
        ...(isBlock
          ? [declare(node, 'let', answer, id(node, 'undefined'))]
          : []),
        ...body,
        ...(made ? [declare(node, 'const', made, f.body)] : []),
        at(node, {
          type: 'ExpressionStatement',
          expression: call(node, member(node, id(node, list), 'push'), [
            isBlock ? id(node, answer) : made ? id(node, made) : f.body,
          ]),
        }),
      ])
    )
    return id(node, list)
  }

  /**
   * A loop that takes a turn for each item there was when it began, as the callbacks of `forEach`, `some`,
   * `every`, `find` and `flatMap` are called: not for one that is added, and with the item that stands there at
   * its turn. `isOn`: whether anything is still asked.
   */
  const turns = (
    node: Node,
    method: string,
    object: Node,
    item: Node,
    index: Node | undefined,
    asWritten: Node,
    isOn: Node | undefined,
    body: Node[]
  ): Node[] => {
    const isPlain = !mayChange(asWritten, 'things')
    const counter = index || !isPlain ? fresh('index') : ''
    const given = (kind: string, init: Node | null) =>
      at(item, {
        type: 'VariableDeclaration',
        kind,
        declarations: [
          at(item, { type: 'VariableDeclarator', id: item, init }),
        ],
      })
    const each = (left: Node, right: Node, inner: Node[]) =>
      at(node, {
        type: 'ForOfStatement',
        await: false,
        left,
        right,
        body: block(node, isOn ? [when(node, isOn, inner)] : inner),
      })
    const start = counter
      ? [declare(node, 'let', counter, literal(node, -1))]
      : []
    const next = () =>
      assign(
        node,
        counter,
        binary(node, '+', id(node, counter), literal(node, 1))
      )
    const own = index
      ? [declare(index, 'let', index.name, id(index, counter))]
      : []
    if (isPlain)
      return [
        ...start,
        each(given('let', null), object, [
          ...(counter ? [next()] : []),
          ...own,
          ...body,
        ]),
      ]
    const list = fresh('list')
    const turn = fresh('turn')
    const length = () => member(node, id(node, list), 'length')
    const isSet = () => binary(node, '===', length(), id(node, 'undefined'))
    const isThere = binary(node, '<', id(node, counter), length())
    const there = at(node, {
      type: 'MemberExpression',
      object: id(node, list),
      property: id(node, counter),
      computed: true,
      optional: false,
    })
    // only `forEach` is a Set's too, whose items have no places
    const isEach = method === 'forEach'
    const inner = [
      given(
        'let',
        isEach
          ? at(node, {
              type: 'ConditionalExpression',
              test: isSet(),
              consequent: id(node, turn),
              alternate: there,
            })
          : there
      ),
      ...own,
      ...body,
    ]
    return [
      declare(node, 'const', list, object),
      ...start,
      each(
        declare(node, 'const', turn, null),
        at(node, {
          type: 'ArrayExpression',
          elements: [
            at(node, { type: 'SpreadElement', argument: id(node, list) }),
          ],
        }),
        [
          next(),
          // (`find` is asked of one that is gone, as undefined; the others pass over it)
          ...(method === 'find'
            ? inner
            : [
                when(
                  node,
                  isEach
                    ? at(node, {
                        type: 'LogicalExpression',
                        operator: '||',
                        left: isSet(),
                        right: isThere,
                      })
                    : isThere,
                  inner
                ),
              ]),
        ]
      ),
    ]
  }
  /** A count of the turns, and the callback's own copy of it, which it may assign. */
  const counted = (node: Node, counter: string, index: Node): Node[] => [
    assign(
      node,
      counter,
      binary(node, '+', id(node, counter), literal(node, 1))
    ),
    declare(index, 'let', index.name, id(index, counter)),
  ]
  /** `a.b.c` as a text, of what is only that. */
  const pathOf = (node: Node): string | undefined => {
    if (node.type === 'Identifier') return node.name
    if (node.type !== 'MemberExpression' || node.computed) return undefined
    const of = pathOf(node.object)
    return of === undefined ? undefined : `${of}.${node.property.name}`
  }

  /** A callback's statements with each `return x` as `answer = x`, and nothing after it. */
  const answered = (body: Node[], answer: string): Node[] | undefined => {
    let odd = false
    const go = (n: Node): Node => {
      if (FUNCTIONS.has(n.type)) return n
      if (
        LOOPS.has(n.type) ||
        n.type === 'SwitchStatement' ||
        n.type === 'TryStatement'
      ) {
        if (hasReturn(n)) odd = true
        return n
      }
      if (n.type === 'ReturnStatement')
        return block(n, [
          assign(n, answer, n.argument ?? id(n, 'undefined')),
          at(n, { type: 'ContinueStatement', label: null }),
        ])
      if (n.type === 'BlockStatement') return { ...n, body: n.body.map(go) }
      if (n.type === 'IfStatement')
        return {
          ...n,
          consequent: go(n.consequent),
          alternate: n.alternate && go(n.alternate),
        }
      return n
    }
    const all = body.map(go)
    return odd
      ? undefined
      : structured(
          all.flatMap((n) =>
            n.type === 'BlockStatement' && !declaredIn(n.body).size
              ? n.body
              : [n]
          ),
          ''
        )
  }
  const NAMES: Record<string, string> = {
    map: 'mapped',
    filter: 'filtered',
    find: 'found',
    reduce: 'total',
    sort: 'sorted',
    toSorted: 'sorted',
  }

  /** A callback whose parameters are names, and whose body is lowered. */
  const callback = (fn: Node, root = false): Node => {
    let { params, body } = fn
    const opening: Node[] = []
    params = params.map((param: Node) => {
      if (param.type !== 'ObjectPattern' && param.type !== 'ArrayPattern')
        return param
      const name = fresh('item')
      const reads: Node[] = []
      if (!unpack(param, id(param, name), 'let', reads)) return param
      // read as it starts, and not where a name is used: the body may change the item
      addAll(opening, reads)
      return id(param, name)
    })
    if (body.type === 'BlockStatement') {
      const own = statements([...opening, ...body.body])
      // `{ return x }` is an expression, which every callback may be
      if (
        own.length === 1 &&
        own[0].type === 'ReturnStatement' &&
        own[0].argument
      )
        return { ...fn, params, body: own[0].argument, expression: true }
      return { ...fn, params, body: block(body, own), expression: false }
    }
    const before: Node[] = statements(opening)
    const result = value(body, before, root)
    if (!before.length) return { ...fn, params, body: result }
    return {
      ...fn,
      params,
      body: block(body, [
        ...before,
        at(body, { type: 'ReturnStatement', argument: result }),
      ]),
      expression: false,
    }
  }

  // ---- statements ----

  const statements = (body: Node[]): Node[] => body.flatMap(statement)
  const blockOf = (node: Node): Node =>
    node.type === 'BlockStatement'
      ? { ...node, body: statements(node.body) }
      : single(node)
  /** One statement where several may have come of it. */
  const single = (node: Node): Node => {
    const all = statement(node)
    return all.length === 1 && all[0].type !== 'VariableDeclaration'
      ? all[0]
      : block(node, all)
  }

  const statement = (node: Node): Node[] => {
    const before: Node[] = []
    switch (node.type) {
      case 'VariableDeclaration': {
        const out: Node[] = []
        for (const each of node.declarations) {
          const own: Node[] = []
          const init = value(each.init, own, each.id.type === 'Identifier')
          const reads: Node[] = []
          let source = init
          if (each.id.type !== 'Identifier' && init && node.kind !== 'var') {
            if (init.type !== 'Identifier') {
              source = id(each.id, fresh('value'))
              own.push(declare(each, 'const', source.name, init))
            }
            // (`init` is lowered, and not to be again)
            if (unpack(each.id, source, node.kind, reads)) {
              addAll(out, own)
              addAll(out, reads.flatMap(statement))
              continue
            }
          }
          if (source !== init) own.pop()
          addAll(out, own)
          out.push({
            ...node,
            declarations: [{ ...each, init }],
          })
        }
        return out
      }
      case 'ExpressionStatement': {
        let { expression } = node
        if (methodOf(expression) === 'forEach')
          expression = inPlace(expression, 'forEach') ?? expression
        if (
          methodOf(expression) === 'forEach' &&
          isFunction(expression.arguments[0])
        ) {
          const loop = forEach(expression)
          if (loop) return statements(loop)
        }
        const write = memberWrite(expression)
        if (write) return statement({ ...node, expression: write })
        if (
          methodOf(expression) === 'push' &&
          expression.arguments.some((a: Node) => a.type === 'SpreadElement')
        ) {
          // read before any is added, which may be to the same list
          const item = fresh('item')
          const { object } = expression.callee
          const onto =
            object.type === 'Identifier'
              ? []
              : [declare(node, 'const', fresh('list'), object)]
          const list = onto.length ? onto[0].declarations[0].id : object
          return [
            ...onto,
            at(node, {
              type: 'ForOfStatement',
              await: false,
              left: declare(node, 'const', item, null),
              right: at(node, {
                type: 'ArrayExpression',
                elements: expression.arguments,
              }),
              body: block(node, [
                at(node, {
                  type: 'ExpressionStatement',
                  expression: call(node, member(node, list, 'push'), [
                    id(node, item),
                  ]),
                }),
              ]),
            }),
          ].flatMap(statement)
        }
        if (expression.type === 'AssignmentExpression') {
          const { operator, left } = expression
          // a variable may be read twice: `x = x ?? f()`
          if (LOGICAL_ASSIGNMENT.has(operator) && left.type === 'Identifier')
            return statement({
              ...node,
              expression: {
                ...expression,
                operator: '=',
                right: at(expression, {
                  type: 'LogicalExpression',
                  operator: operator.slice(0, -1),
                  left,
                  right: expression.right,
                }),
              },
            })
          const right = value(
            expression.right,
            before,
            operator === '=',
            LOGICAL_ASSIGNMENT.has(operator)
          )
          if (operator !== '=' && assignedIn(before).has(left.name)) {
            // `x += f()` reads x, and then calls
            const name = fresh('value')
            return [
              declare(left, 'const', name, left),
              ...before,
              assign(
                node,
                left.name,
                binary(node, operator.slice(0, -1), id(left, name), right)
              ),
            ]
          }
          return [...before, { ...node, expression: { ...expression, right } }]
        }
        if (holds(expression, (n) => n.type === 'CallExpression', isFunction)) {
          const does = (n: Node) =>
            n.type === 'Literal'
              ? []
              : [at(n, { type: 'ExpressionStatement', expression: n })]
          if (expression.type === 'ConditionalExpression')
            return statement(
              when(
                node,
                expression.test,
                does(expression.consequent),
                does(expression.alternate)
              )
            )
          if (
            expression.type === 'LogicalExpression' &&
            expression.operator !== '??'
          )
            return statement(
              when(
                node,
                expression.operator === '&&'
                  ? expression.left
                  : not(expression.left, expression.left),
                does(expression.right)
              )
            )
        }
        const changed = value(expression, before, true)
        return [...before, { ...node, expression: changed }]
      }
      case 'ReturnStatement': {
        const argument = value(node.argument, before, true)
        return [...before, { ...node, argument }]
      }
      case 'ThrowStatement':
        return thrown(node)
      case 'IfStatement': {
        const test = value(node.test, before)
        return [
          ...before,
          {
            ...node,
            test,
            consequent: blockOf(node.consequent),
            alternate: node.alternate && blockOf(node.alternate),
          },
        ]
      }
      case 'BlockStatement':
        return [blockOf(node)]
      case 'TryStatement':
        return [
          {
            ...node,
            block: blockOf(node.block),
            handler: node.handler && {
              ...node.handler,
              body: blockOf(node.handler.body),
            },
            finalizer: node.finalizer && blockOf(node.finalizer),
          },
        ]
      case 'WhileStatement':
      case 'ForStatement':
      case 'ForOfStatement':
        return loop(node)
      case 'SwitchStatement':
        return switched(node)
    }
    return [node]
  }

  /** `o.a = v` is `Object.assign(o, { a: v })`. Undefined for what isn't a write, or isn't one we take. */
  const memberWrite = (node: Node): Node | undefined => {
    const isStep = node.type === 'UpdateExpression'
    if (!isStep && node.type !== 'AssignmentExpression') return undefined
    const target = isStep ? node.argument : node.left
    if (target.type !== 'MemberExpression') return undefined
    const { object, property, computed } = target
    const fixed = !computed
      ? property.name
      : property.type === 'Literal'
      ? property.value
      : undefined
    // a list's length is not a member it can be given
    if (fixed === 'length' || LOGICAL_ASSIGNMENT.has(node.operator))
      return undefined
    const isPlain = (n: Node): boolean =>
      n.type === 'Identifier' ||
      n.type === 'Literal' ||
      (n.type === 'MemberExpression' &&
        isPlain(n.object) &&
        (!n.computed || isPlain(n.property))) ||
      (n.type === 'BinaryExpression' && isPlain(n.left) && isPlain(n.right)) ||
      (n.type === 'TemplateLiteral' && n.expressions.every(isPlain))
    // read, and then written: naming them twice must be naming the same thing
    if (
      node.operator !== '=' &&
      !(isPlain(object) && (!computed || isPlain(property)))
    )
      return undefined
    const given = isStep
      ? binary(node, node.operator[0], target, literal(node, 1))
      : node.operator === '='
      ? node.right
      : binary(node, node.operator.slice(0, -1), target, node.right)
    return own(node, 'Object', 'assign', [
      object,
      fixed === undefined
        ? keyed(target, property, given)
        : at(target, {
            type: 'ObjectExpression',
            properties: [
              at(target, {
                type: 'Property',
                kind: 'init',
                method: false,
                shorthand: false,
                computed: false,
                key: computed ? literal(property, fixed) : property,
                value: given,
              }),
            ],
          }),
    ])
  }

  /** `throw new Error(m)` is `Error(m)`: what stops the program is a message. */
  const thrown = (node: Node): Node[] => {
    const { argument } = node
    const isError =
      (argument.type === 'NewExpression' ||
        argument.type === 'CallExpression') &&
      argument.callee.type === 'Identifier' &&
      ERRORS.has(argument.callee.name) &&
      argument.arguments.length < 2
    const text = isError
      ? argument.arguments[0] ?? literal(argument, '')
      : argument.type === 'TemplateLiteral' ||
        (argument.type === 'Literal' && typeof argument.value === 'string')
      ? argument
      : undefined
    if (!text) return [node]
    return statement(
      at(node, {
        type: 'ExpressionStatement',
        expression: call(argument, id(argument, 'Error'), [text]),
      })
    )
  }

  const forEach = (node: Node): Node[] | undefined => {
    const [fn, ...rest] = node.arguments
    const [item = id(fn, fresh('item')), index] = fn.params
    if (rest.length || fn.params.length > 2) return undefined
    if (index && index.type !== 'Identifier') return undefined
    const inFunction = (n: Node) => FUNCTIONS.has(n.type)
    // `return` goes on to the next item: `continue`, where no loop of its own is between
    let odd = false
    const go = (n: Node, looped: boolean): Node => {
      if (inFunction(n)) return n
      if (n.type === 'ReturnStatement') {
        if (
          looped ||
          (n.argument &&
            n.argument.type !== 'Identifier' &&
            n.argument.type !== 'Literal')
        )
          odd = true
        return at(n, { type: 'ContinueStatement', label: null })
      }
      const inner = looped || LOOPS.has(n.type)
      const out = { ...n }
      for (const key in n) {
        if (key === 'loc' || key === 'typeAnnotation') continue
        const child = n[key]
        if (Array.isArray(child))
          out[key] = child.map((c) => (c?.type ? go(c, inner) : c))
        else if (child && typeof child === 'object' && child.type)
          out[key] = go(child, inner)
      }
      return out
    }
    if (hasVar(fn.body)) return undefined
    const body =
      fn.body.type === 'BlockStatement'
        ? go(fn.body, false)
        : block(fn.body, [
            at(fn.body, { type: 'ExpressionStatement', expression: fn.body }),
          ])
    if (odd) return undefined
    // a Set goes on to what is added to it, and past what is taken out, which a loop here would not
    const { object } = node.callee
    const path = pathOf(object)
    const isOfSet = (n: Node) =>
      ['add', 'delete', 'clear'].includes(methodOf(n) ?? '') &&
      pathOf(n.callee.object) === path
    if (path && mayChange(fn, 'things') && holds(fn, isOfSet)) return undefined
    return turns(node, 'forEach', object, item, index, fn, undefined, body.body)
  }

  /** `break` and `continue` that leave THIS loop. */
  const leaves = (node: Node, type: string): boolean =>
    holds(
      node,
      (n) => n.type === type,
      (n) =>
        FUNCTIONS.has(n.type) ||
        LOOPS.has(n.type) ||
        (type === 'BreakStatement' && n.type === 'SwitchStatement')
    )

  const listed = (n: Node): Node[] =>
    !n ? [] : n.type === 'BlockStatement' ? n.body : [n]
  /** Do these always leave the loop, or go on to its next turn? */
  const ends = (body: Node[]): boolean =>
    body.some(
      (n) =>
        n.type === 'ContinueStatement' ||
        n.type === 'BreakStatement' ||
        (n.type === 'BlockStatement' && ends(n.body)) ||
        (n.type === 'IfStatement' &&
          !!n.alternate &&
          ends(listed(n.consequent)) &&
          ends(listed(n.alternate)))
    )

  /**
   * A loop's body with `continue` and `break` written as `if`: what follows one goes in the other branch.
   *
   * Where a branch only sometimes leaves, what follows asks: `stopped` says that a `break` was met, and
   * `skipped` that a `continue` was in this turn. Without a `skipped`, one that needs it gives undefined.
   */
  const structured = (
    body: Node[],
    stopped: string,
    skipped?: string
  ): Node[] | undefined => {
    const out: Node[] = []
    for (let i = 0; i < body.length; i++) {
      const each = body[i]
      if (each.type === 'ContinueStatement')
        return skipped
          ? [...out, assign(each, skipped, literal(each, true))]
          : out
      if (each.type === 'BreakStatement')
        return [...out, assign(each, stopped, literal(each, true))]
      const breaks = leaves(each, 'BreakStatement')
      const continues = leaves(each, 'ContinueStatement')
      if (!breaks && !continues) {
        out.push(each)
        continue
      }
      const rest = body.slice(i + 1)
      /** what follows, unless this one left */
      const guarded = (): Node[] | undefined => {
        if (!rest.length) return []
        if (continues && !skipped) return undefined
        const left = [
          ...(breaks ? [stopped] : []),
          ...(continues ? [skipped!] : []),
        ]
          .map((name) => not(each, id(each, name)))
          .reduce((a, b) =>
            at(each, {
              type: 'LogicalExpression',
              operator: '&&',
              left: a,
              right: b,
            })
          )
        const after = structured(rest, stopped, skipped)
        return after && [when(each, left, after)]
      }
      if (each.type === 'BlockStatement') {
        const inner = structured(each.body, stopped, skipped)
        const after = ends(each.body) ? [] : guarded()
        return inner && after && [...out, block(each, inner), ...after]
      }
      if (each.type === 'TryStatement') {
        // `finally` runs after either, as it should. One that leaves is not taken
        if (
          each.finalizer &&
          (leaves(each.finalizer, 'BreakStatement') ||
            leaves(each.finalizer, 'ContinueStatement'))
        )
          return undefined
        const tried = structured(each.block.body, stopped, skipped)
        const caught =
          each.handler && structured(each.handler.body.body, stopped, skipped)
        const after = guarded()
        if (!tried || (each.handler && !caught) || !after) return undefined
        return [
          ...out,
          {
            ...each,
            block: block(each.block, tried),
            handler: each.handler && {
              ...each.handler,
              body: block(each.handler.body, caught!),
            },
          },
          ...after,
        ]
      }
      if (each.type !== 'IfStatement') return undefined
      let then = listed(each.consequent)
      let other = listed(each.alternate)
      const [thenEnds, otherEnds] = [ends(then), ends(other)]
      /** what follows, at the end of a branch, whose own names it must not be given */
      const followed = (branch: Node[]): Node[] | undefined => {
        const own = declaredIn(branch)
        const isClear =
          !own.size ||
          !holds(
            block(each, rest),
            (n) => n.type === 'Identifier' && own.has(n.name)
          )
        if (isClear) return [...branch, ...rest]
        const inner = block(each, branch)
        return leaves(inner, 'BreakStatement') ||
          leaves(inner, 'ContinueStatement')
          ? undefined
          : [inner, ...rest]
      }
      let after: Node[] | undefined = []
      if (rest.length && !(thenEnds && otherEnds)) {
        const joined = thenEnds
          ? followed(other)
          : otherEnds
          ? followed(then)
          : undefined
        if (!joined) after = guarded()
        else if (thenEnds) other = joined
        else then = joined
      }
      const first = structured(then, stopped, skipped)
      const second = structured(other, stopped, skipped)
      if (!first || !second || !after) return undefined
      return [
        ...out,
        first.length || !second.length
          ? when(each, each.test, first, second)
          : when(each, not(each.test, each.test), second),
        ...after,
      ]
    }
    return out
  }

  const loop = (node: Node): Node[] => {
    // whatever is refused in it is refused as it was written
    const refused = [node]
    const before: Node[] = []
    let body: Node[] =
      node.body.type === 'BlockStatement' ? node.body.body : [node.body]
    const breaks = leaves(node.body, 'BreakStatement')
    const stopped = breaks ? fresh('stopped') : ''
    // a switch's own `break`s are gone before the loop's are looked for
    body = body.flatMap((s) =>
      s.type === 'SwitchStatement' ? switched(s, true) : [s]
    )
    if (breaks || leaves(block(node, body), 'ContinueStatement')) {
      let result = structured(body, stopped)
      if (!result) {
        const skipped = fresh('skipped')
        const again = structured(body, stopped, skipped)
        result = again && [
          declare(node, 'let', skipped, literal(node, false)),
          ...again,
        ]
      }
      if (!result) return refused
      body = result
    }
    if (breaks) before.push(declare(node, 'let', stopped, literal(node, false)))
    const going = (test: Node | null): Node => {
      const isAlways = !test || (test.type === 'Literal' && test.value === true)
      if (!breaks) return test ?? literal(node, true)
      const on = not(node, id(node, stopped))
      return isAlways
        ? on
        : at(node, {
            type: 'LogicalExpression',
            operator: '&&',
            left: on,
            right: test,
          })
    }
    /** what comes before the body, which may name the same thing again */
    const opened = (first: Node[]): Node[] => {
      const taken = declaredIn(body)
      return first.some((d) => taken.has(d.declarations[0].id.name))
        ? [...first, block(node, body)]
        : [...first, ...body]
    }

    if (node.type === 'WhileStatement')
      return [
        ...before,
        {
          ...node,
          test: going(value(node.test, [], false, true)),
          body: block(node.body, statements(body)),
        },
      ]

    if (node.type === 'ForOfStatement') {
      if (node.left.type !== 'VariableDeclaration') return refused
      const right = value(node.right, before)
      let { left } = node
      const [{ id: item }] = left.declarations
      if (item.type !== 'Identifier') {
        const name = fresh('item')
        const reads: Node[] = []
        if (
          left.kind === 'var' ||
          !unpack(item, id(item, name), left.kind, reads)
        )
          return refused
        body = opened(reads)
        left = {
          ...left,
          declarations: [{ ...left.declarations[0], id: id(item, name) }],
        }
      }
      if (breaks) body = [when(node, not(node, id(node, stopped)), body)]
      return [
        ...before,
        { ...node, left, right, body: block(node.body, statements(body)) },
      ]
    }

    // for (init; test; update)
    if (node.init?.type === 'VariableDeclaration' && node.init.kind === 'var')
      return refused
    // each turn of a `let` loop has its own copy, which no callback here can keep
    const update =
      node.update &&
      at(node.update, { type: 'ExpressionStatement', expression: node.update })
    if (
      update &&
      (node.update.type === 'SequenceExpression' || !mayChange(node.update))
    )
      return refused
    const init = !node.init
      ? []
      : [
          node.init.type === 'VariableDeclaration'
            ? node.init
            : at(node.init, {
                type: 'ExpressionStatement',
                expression: node.init,
              }),
        ]
    const counted = declaredIn(init)
    const own =
      update &&
      [...declaredIn(body)].some(
        (name) =>
          counted.has(name) ||
          holds(update, (n) => n.type === 'Identifier' && n.name === name)
      )
    const turn = own ? [block(node.body, body)] : body
    const last = !update
      ? []
      : breaks
      ? [when(update, not(update, id(update, stopped)), [update])]
      : [update]
    return [
      ...before,
      block(node, [
        ...statements(init),
        at(node, {
          type: 'WhileStatement',
          test: going(node.test && value(node.test, [], false, true)),
          body: block(node.body, statements([...turn, ...last])),
        }),
      ]),
    ]
  }

  /** An `if` for each group of cases, where every group leaves the switch at its end and nowhere else. */
  const switched = (node: Node, raw = false): Node[] => {
    const refused = [node]
    const groups: Array<{ tests: Node[]; isDefault: boolean; body: Node[] }> =
      []
    let tests: Node[] = []
    let isDefault = false
    for (const [i, each] of node.cases.entries()) {
      if (each.test) tests.push(each.test)
      else isDefault = true
      const isLast = i === node.cases.length - 1
      if (!each.consequent.length && !isLast) continue
      let body: Node[] =
        each.consequent.length === 1 &&
        each.consequent[0].type === 'BlockStatement'
          ? each.consequent[0].body
          : each.consequent
      const end = body[body.length - 1]
      if (end?.type === 'BreakStatement') body = body.slice(0, -1)
      else if (
        !isLast &&
        !['ReturnStatement', 'ThrowStatement', 'ContinueStatement'].includes(
          end?.type
        )
      )
        return refused
      if (leaves(block(each, body), 'BreakStatement')) return refused
      groups.push({ tests, isDefault, body })
      tests = []
      isDefault = false
    }
    // the tests are values, so which is looked at first shows only in which matches first
    const isValue = (n: Node): boolean =>
      n.type === 'Literal' ||
      (n.type === 'UnaryExpression' &&
        n.operator === '-' &&
        n.argument.type === 'Literal')
    if (node.cases.some((c: Node) => c.test && !isValue(c.test))) return refused
    const before: Node[] = []
    let on = node.discriminant
    if (on.type !== 'Literal' && !(on.type === 'Identifier' && isShort(on))) {
      const name = fresh('on')
      before.push(declare(node.discriminant, 'const', name, on))
      on = id(node.discriminant, name)
    }
    const otherwise = groups.find((g) => g.isDefault)
    let chain: Node[] = otherwise?.body ?? []
    for (const group of groups.filter((g) => !g.isDefault).reverse()) {
      const test = group.tests
        .map((t) => binary(t, '===', on, t))
        .reduce((left, right) =>
          at(left, { type: 'LogicalExpression', operator: '||', left, right })
        )
      chain = [when(node, test, group.body, chain)]
    }
    if (otherwise && groups.length === 1) chain = [block(node, chain)]
    // `raw`: the loop it stands in lowers what it is made of. Each is lowered once
    const all = [...before, ...chain]
    return raw ? all : all.flatMap(statement)
  }

  // ---- the program ----

  const byName = new Map(
    constants.map((each) => [each.declarations[0].id.name, each])
  )
  for (const fn of functions) {
    const own = declaredIn(fn.body.body)
    for (const name of fn.params.flatMap((p: Node) => boundBy(p))) own.add(name)
    const needed = new Set<Node>()
    const need = (names: Iterable<string>): void => {
      for (const name of names) {
        const each = byName.get(name)
        if (!each || needed.has(each)) continue
        needed.add(each)
        need(namesIn(each.declarations[0].init))
      }
    }
    if (byName.size)
      need([...namesIn(fn.body)].filter((name) => !own.has(name)))
    // One that another is made of, and that the function has a name of its own like, goes by a name made here
    const renamed = new Map<string, (from: Node) => Node>()
    for (const name of byName.keys())
      if (own.has(name) && needed.has(byName.get(name)!)) {
        const other = fresh(name)
        renamed.set(name, (from) => id(from, other))
      }
    const copies = constants
      .filter((each) => needed.has(each))
      .map((each) => {
        const [{ id: name, init }] = each.declarations
        return declare(
          each,
          'const',
          renamed.get(name.name)?.(name).name ?? name.name,
          renamed.size ? substitute(init, renamed) : init
        )
      })
    fn.body = {
      ...fn.body,
      body: statements([...copies, ...fn.body.body]),
    }
  }
  return looks / size
}

/**
 * The top-level `const`s each function may have a copy of, because no one could tell: a value that can't be
 * changed, or a list or an object of such, that is only read where it is named. The rest are left.
 */
export function constantsOf(program: Node): {
  constants: Node[]
  statements: Set<unknown>
} {
  const out: Node[] = []
  const taken = new Set<unknown>()
  const known = new Set<string>()
  const isFixed = (node: Node): boolean =>
    node.type === 'Literal' ||
    node.type === 'TemplateLiteral' ||
    node.type === 'UnaryExpression' ||
    node.type === 'BinaryExpression' ||
    node.type === 'TemplateElement'
      ? childrenOf(node).every(isFixed)
      : node.type === 'Identifier' && known.has(node.name)
  /** Names with a mention that isn't a read of a member, a turn of a loop, or a method that only reads. */
  let others: Set<string> | undefined
  const isOnlyRead = (name: string): boolean => {
    if (others) return !others.has(name)
    const found = (others = new Set<string>())
    const go = (node: Node, by?: Node, above?: Node): void => {
      if (node.type === 'Identifier') {
        const isDeclared = by?.type === 'VariableDeclarator' && by.id === node
        const isKey =
          by?.type === 'Property' &&
          !by.computed &&
          !by.shorthand &&
          by.key === node
        const isName =
          by?.type === 'MemberExpression' &&
          !by.computed &&
          by.property === node
        const isRead =
          by?.type === 'MemberExpression' &&
          by.object === node &&
          (above?.type !== 'CallExpression' ||
            above.callee !== by ||
            (!by.computed && READS_ONLY.has(by.property.name))) &&
          (above?.type !== 'AssignmentExpression' || above.left !== by) &&
          above?.type !== 'UpdateExpression'
        const isLooped = by?.type === 'ForOfStatement' && by.right === node
        const isListed =
          by?.type === 'CallExpression' &&
          by.callee.type === 'MemberExpression' &&
          by.callee.object.name === 'Object' &&
          ['keys', 'values', 'entries'].includes(by.callee.property.name)
        if (
          !isDeclared &&
          !isKey &&
          !isName &&
          !isRead &&
          !isLooped &&
          !isListed
        )
          found.add(node.name)
      }
      for (const child of childrenOf(node)) go(child, node, by)
    }
    go(program)
    return !found.has(name)
  }
  for (const node of program.body) {
    if (node.type !== 'VariableDeclaration' || node.kind !== 'const') continue
    const fits = node.declarations.every(({ id: name, init }: Node) => {
      if (name.type !== 'Identifier' || !init) return false
      if (isFixed(init)) {
        known.add(name.name)
        return true
      }
      const parts =
        init.type === 'ArrayExpression'
          ? init.elements
          : init.type === 'ObjectExpression'
          ? init.properties.map((p: Node) =>
              p.type === 'Property' && !p.computed ? p.value : undefined
            )
          : [undefined]
      return (
        parts.every((each: Node) => each && isFixed(each)) &&
        isOnlyRead(name.name)
      )
    })
    if (!fits) continue
    taken.add(node)
    for (const each of node.declarations)
      out.push({ ...node, declarations: [each] })
  }
  // each function that reads one gets its own copy
  const sizeOf = (node: Node): number =>
    childrenOf(node).reduce(
      (n, each) => n + sizeOf(each),
      // (a long text or name is as many bytes as so many nodes)
      1 + String(node.value?.raw ?? node.value ?? node.name ?? '').length / 30
    )
  const functions = program.body.filter(
    (n: Node) => n.type === 'FunctionDeclaration'
  ).length
  const copied = functions * out.reduce((n, each) => n + sizeOf(each), 0)
  if (functions > 1 && copied > MAX_COPIED)
    return { constants: [], statements: new Set() }
  return { constants: out, statements: taken }
}
