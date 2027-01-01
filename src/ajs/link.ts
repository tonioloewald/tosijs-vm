/**
 * Libraries: `import { withVat } from 'money'`, where the host says what `money` is (`libraries`).
 *
 * What a program imports is copied into it, with what that uses, so a compiled program is whole: nothing is loaded
 * when it runs, and a library that changes doesn't change it. After this step the compiler has one program with
 * more helpers, and knows nothing of libraries.
 *
 * - Names are kept apart. What is copied in keeps its name unless another file uses that name for anything; then it
 *   gets one nobody uses. A name is changed only where it means the thing renamed: a parameter of that name hides it.
 * - A library sees what it declares and imports, the host's atoms and its types (`schemas`), and never what the
 *   program has.
 * - A place in a library is a line `LINES` times the file's number further on, so what comes after this step reports
 *   an error as in one file, and `placed` says which file it is in.
 */
import { addAll } from './add-all'
import { namedArrows } from './source'
import { TranspileError } from './types'
import { parse, type Parsed, type TypeNode } from './parse'

type Node = any

/** Past the last line of any file, and the last character. */
const LINES = 1e7
const CHARACTERS = 2 ** 40

interface File {
  index: number
  /** as it is imported; the program has none */
  name: string
  source: string
  parsed: Parsed
  /** its functions and top-level variables */
  values: Map<string, Node>
  /** local name → where it comes from */
  imports: Map<string, { file: File; name: string; start: number }>
  /** `import * as local` */
  all: Map<string, File>
  /** every name it uses, for whatever: of values, and of types */
  names: { value: Set<string>; type: Set<string> }
}
type Space = 'value' | 'type'
/** A function, a constant or a type of one file. */
interface Item {
  file: File
  space: Space
  name: string
  node: Node
  /** the names it uses, each with what has to be called otherwise when that is */
  uses: Array<[Item, (final: string) => void]>
  /** what it is called in the program that is compiled */
  final?: string
}

export interface Linked {
  parsed: Parsed
  /** An error, with the file and the line it is in. */
  placed: (e: unknown) => unknown
}

export interface Surroundings {
  libraries?: Record<string, string>
  /** names the host gives the program: a library has no access to them */
  globals?: readonly string[]
  atoms?: object
  schemas?: object
}

const shown = (name: string) =>
  `'${name.length > 40 ? name.slice(0, 40) + '…' : name}'`
const listed = (names: Iterable<string>) => {
  const all = [...names]
  return all.length
    ? `There ${all.length > 1 ? 'are' : 'is'}: ${all
        .slice(0, 12)
        .map(shown)
        .join(', ')}${all.length > 12 ? ', …' : ''}`
    : 'There are none'
}

/** The program with what it imports copied in, in front of it. */
export function link(
  program: Parsed,
  source: string,
  around: Surroundings
): Linked {
  if (!program.imports.length) return { parsed: program, placed: (e) => e }
  const libraries = around.libraries ?? {}

  // ---------------------------------------------------------------- the files

  const files: File[] = []
  const open = (name: string, text: string, parsed: Parsed): File => {
    const file: File = {
      index: files.length,
      name,
      source: text,
      parsed,
      values: new Map(),
      imports: new Map(),
      all: new Map(),
      names: { value: new Set(), type: new Set(parsed.types.keys()) },
    }
    files.push(file)
    for (const node of parsed.ast.body as Node[])
      if (node.type === 'FunctionDeclaration')
        file.values.set(node.id.name, node)
      else if (node.type === 'VariableDeclaration')
        for (const each of node.declarations)
          for (const { name: own } of boundBy(each.id))
            file.values.set(own, { ...node, declarations: [each] })
    namesIn(parsed.ast.body, file.names.value)
    eachType(typesOf(parsed), (type) => file.names.type.add(type.name))
    return file
  }

  const opened = new Map<string, File>()
  const library = (name: string, by: File, at: number): File => {
    let file = opened.get(name)
    if (file) return file
    if (!Object.hasOwn(libraries, name))
      throw by.parsed.errorAt(
        at,
        `There is no library ${shown(name)}. ${listed(
          Object.keys(libraries)
        )}. The host says what a program can import: \`libraries\``
      )
    const text = libraries[name]
    if (typeof text !== 'string')
      throw new Error(
        `libraries: ${shown(name)} is not a string: pass the library's source`
      )
    const parsed = parse(text, name)
    namedArrows(parsed.ast, true)
    file = open(name, text, parsed)
    opened.set(name, file)
    return file
  }

  open('', source, program)
  // (the list grows as libraries import others)
  for (const file of files) {
    const { parsed } = file
    const add = (local: string, start: number) => {
      if (
        file.values.has(local) ||
        parsed.types.has(local) ||
        file.imports.has(local) ||
        file.all.has(local)
      )
        throw parsed.errorAt(
          start,
          `There is a ${shown(
            local
          )} here already: import it \`as\` another name`
        )
      file.names.value.add(local)
      file.names.type.add(local)
    }
    for (const each of parsed.imports) {
      const from = library(each.from, file, each.start)
      if (each.all !== undefined) {
        add(each.all, each.start)
        file.all.set(each.all, from)
      }
      for (const { name, local, start } of each.names) {
        add(local, start)
        file.imports.set(local, { file: from, name, start })
      }
    }
  }

  // ---------------------------------------------------------------- what a name means

  const items = new Map<string, Item>()
  const waiting: Item[] = []
  const itemOf = (file: File, space: Space, name: string): Item | undefined => {
    const node =
      space === 'value' ? file.values.get(name) : file.parsed.types.get(name)
    if (!node) return undefined
    const key = `${file.index} ${space} ${name}`
    let item = items.get(key)
    if (!item) {
      items.set(key, (item = { file, space, name, node, uses: [] }))
      waiting.push(item)
    }
    return item
  }
  /** What `name` is in `file`: undefined where that is only of the other kind, or nothing we know of. */
  const meaning = (
    file: File,
    space: Space,
    name: string
  ): Item | undefined => {
    const from = file.imports.get(name)
    return from
      ? itemOf(...exported(from.file, from.name, file, from.start)(space))
      : itemOf(file, space, name)
  }
  /** Where what `file` exports by that name is declared. */
  const exported = (
    file: File,
    name: string,
    by: File,
    at: number
  ): ((space: Space) => [File, Space, string]) => {
    // (what is imported there, and exported again)
    for (let passed = 0; ; passed++) {
      const found = file.parsed.exports.get(name)
      if (!found)
        throw by.parsed.errorAt(
          at,
          file.values.has(name) || file.parsed.types.has(name)
            ? `${shown(name)} is not exported by ${shown(
                file.name
              )}: write export before it there`
            : `${shown(file.name)} exports no ${shown(name)}. ${listed(
                file.parsed.exports.keys()
              )}`
        )
      const { local } = found
      const from = file.imports.get(local)
      if (!from) {
        const declaredIn = file
        return (space) => [declaredIn, space, local]
      }
      if (passed > files.length)
        throw by.parsed.errorAt(
          at,
          `${shown(name)} is only ever imported, and declared nowhere`
        )
      by = file
      ;({ file, name, start: at } = from)
    }
  }

  /** Every name `nodes` read from outside them, as what it means in `file`. */
  const readValues = (file: File, nodes: Node[], uses: Item['uses']) =>
    freeIn(nodes, (id, parent) => {
      const all = file.all.get(id.name)
      if (all) {
        if (
          parent?.type !== 'MemberExpression' ||
          parent.object !== id ||
          parent.computed
        )
          throw file.parsed.errorAt(
            id.start,
            `${shown(id.name)} is a library: name what you need of it, as in ` +
              `${id.name.slice(0, 40)}.name(…)`
          )
        const { name, start } = parent.property
        const item = itemOf(...exported(all, name, file, start)('value'))
        if (!item) throw file.parsed.errorAt(start, `${shown(name)} is a type`)
        uses.push([
          item,
          (final) => {
            const { start, end, loc } = parent
            for (const key of Object.keys(parent)) delete parent[key]
            Object.assign(parent, {
              type: 'Identifier',
              start,
              end,
              loc,
              name: final,
            })
          },
        ])
        return
      }
      const item = meaning(file, 'value', id.name)
      if (item)
        uses.push([
          item,
          (final) => {
            if (final === id.name) return
            if (parent?.type === 'Property' && parent.shorthand) {
              parent.key = { ...id }
              parent.shorthand = false
            }
            id.name = final
          },
        ])
      else if (file.imports.has(id.name))
        throw file.parsed.errorAt(
          id.start,
          `${shown(id.name)} is a type, and has no value`
        )
      else if (file.index > 0 && isOfAnother(id.name))
        throw file.parsed.errorAt(
          id.start,
          `There is no ${shown(id.name)} in ${shown(
            file.name
          )}: a library sees what it declares and imports, not what the program has`
        )
    })
  const isOfAnother = (name: string): boolean =>
    files[0].values.has(name) ||
    files[0].imports.has(name) ||
    files[0].all.has(name) ||
    !!around.globals?.includes(name)

  const readTypes = (file: File, types: TypeNode[], uses: Item['uses']) =>
    eachType(types, (type) => {
      const item = meaning(file, 'type', type.name)
      if (item) uses.push([item, (final) => (type.name = final)])
      else if (file.imports.has(type.name))
        throw file.parsed.errorAt(
          type.start,
          `${shown(type.name)} is a value, and not a type`
        )
      else if (file.index > 0 && files[0].parsed.types.has(type.name))
        throw file.parsed.errorAt(
          type.start,
          `There is no type ${shown(type.name)} in ${shown(file.name)}`
        )
    })

  // ---------------------------------------------------------------- what is used, from the program on

  const ours: Item['uses'] = []
  readValues(files[0], program.ast.body as Node[], ours)
  readTypes(files[0], typesOf(program), ours)
  // one that nothing uses has to be there too
  for (const { file, name, start } of files[0].imports.values())
    exported(file, name, files[0], start)
  const constants: Item[] = []
  const functions: Item[] = []
  const types: Item[] = []
  const written: TypeNode[] = []
  for (const item of waiting) {
    const { file, node } = item
    if (file.index === 0) continue
    if (item.space === 'type') {
      types.push(item)
      readTypes(file, [node.type, ...node.extends], item.uses)
      continue
    }
    ;(node.type === 'FunctionDeclaration' ? functions : constants).push(item)
    readValues(file, [node], item.uses)
    const own = annotationsIn(node)
    addAll(written, own)
    readTypes(file, own, item.uses)
  }

  // ---------------------------------------------------------------- what each is called

  const given = { value: new Set<string>(), type: new Set<string>() }
  /**
   * May `item` be called `name`, for all that stands in `file`? Where the file has that name, it must be what the
   * file calls this very thing, and all it calls it: under another, the new name could mean a local variable.
   */
  const allows = (file: File, name: string, item: Item): boolean =>
    !file.names[item.space].has(name) ||
    (meaning(file, item.space, name) === item &&
      file.all.size === 0 &&
      [...file.imports.keys()].every(
        (local) => local === name || meaning(file, item.space, local) !== item
      ))
  const isFree = (name: string, item: Item): boolean =>
    !given[item.space].has(name) &&
    !(item.space === 'type' && Object.hasOwn(around.schemas ?? {}, name)) &&
    !(name !== item.name && Object.hasOwn(around.atoms ?? {}, name)) &&
    files.every((file) => allows(file, name, item))
  const numbers = new Map<string, number>()
  for (const item of [...constants, ...functions, ...types]) {
    const { name, space } = item
    let final = name
    let n = numbers.get(name) ?? 2
    while (!isFree(final, item)) final = `${name}${n++}`
    numbers.set(name, n)
    given[space].add(final)
    item.final = final
  }
  const rename = (uses: Item['uses']) => {
    for (const [item, call] of uses) call(item.final ?? item.name)
  }
  rename(ours)
  for (const item of [...constants, ...functions, ...types]) {
    rename(item.uses)
    if (item.space === 'type') continue
    const { node } = item
    const id =
      node.type === 'FunctionDeclaration' ? node.id : node.declarations[0].id
    // (one that is taken apart is refused later, as it is in a program)
    if (id.type === 'Identifier') id.name = item.final
  }

  // ---------------------------------------------------------------- one program

  const moved = new Set<object>()
  for (const { file, node } of [...constants, ...functions, ...types])
    move(node, file.index, moved)
  // a constant stands after those it is made of
  const inOrder: Node[] = []
  const placedItems = new Set<Item>()
  const put = (item: Item) => {
    if (item.file.index === 0 || placedItems.has(item)) return
    placedItems.add(item)
    for (const [each] of item.uses)
      if (each.node.type === 'VariableDeclaration') put(each)
    inOrder.push(item.node)
  }
  constants.forEach(put)
  const at = (place: number): [File, number] => {
    const index = Math.floor(place / CHARACTERS)
    return [files[index], place - index * CHARACTERS]
  }
  return {
    parsed: {
      ...program,
      ast: {
        ...program.ast,
        body: [
          ...inOrder,
          ...functions.map((item) => item.node),
          ...program.ast.body,
        ],
      } as Parsed['ast'],
      types: new Map([
        ...types.map(
          (item) =>
            [item.final!, { ...item.node, name: item.final! }] as [string, any]
        ),
        ...program.types,
      ]),
      written: [...written, ...program.written],
      errorAt: (place, message) => {
        const [file, own] = at(place)
        return file.parsed.errorAt(own, message)
      },
    },
    placed: (e) => {
      if (!(e instanceof TranspileError) || e.line < LINES) return e
      const index = Math.floor(e.line / LINES)
      const { name, source: text } = files[index]
      const made = new (e.constructor as typeof TranspileError)(
        e.bareMessage,
        { line: e.line - index * LINES, column: e.column },
        text,
        name
      )
      if (e.code) made.code = e.code
      return made
    },
  }
}

/** Puts a part of a library where its file is: see `LINES`. Each object once: some stand in two places. */
function move(part: any, index: number, moved: Set<object>): void {
  if (!part || typeof part !== 'object' || moved.has(part)) return
  moved.add(part)
  if (Array.isArray(part)) {
    for (const each of part) move(each, index, moved)
    return
  }
  if (typeof part.start === 'number') part.start += index * CHARACTERS
  if (typeof part.end === 'number') part.end += index * CHARACTERS
  if (part.loc)
    part.loc = {
      start: {
        line: part.loc.start.line + index * LINES,
        column: part.loc.start.column,
      },
      end: {
        line: part.loc.end.line + index * LINES,
        column: part.loc.end.column,
      },
    }
  for (const key in part) if (key !== 'loc') move(part[key], index, moved)
}

// -------------------------------------------------------------------- names in a tree

const isNode = (x: any): boolean => !!x && typeof x === 'object' && !!x.type
const SKIPPED = new Set(['loc', 'typeAnnotation', 'returnType'])
function childrenOf(node: Node): Node[] {
  const out: Node[] = []
  for (const key in node) {
    if (SKIPPED.has(key)) continue
    const child = node[key]
    if (Array.isArray(child)) addAll(out, child.filter(isNode))
    else if (isNode(child)) out.push(child)
  }
  return out
}
const isPlainKey = (node: Node, child: Node): boolean =>
  !node.computed &&
  ((node.type === 'MemberExpression' && child === node.property) ||
    (node.type === 'Property' && child === node.key && !node.shorthand))

/** Every name in the trees, but for those of members. */
function namesIn(nodes: Node[], out: Set<string>): void {
  const stack = [...nodes]
  while (stack.length) {
    const node = stack.pop()
    if (node.type === 'Identifier') out.add(node.name)
    for (const each of childrenOf(node))
      if (!isPlainKey(node, each)) stack.push(each)
  }
}

/** The types written in a tree. */
function annotationsIn(root: Node): TypeNode[] {
  const out: TypeNode[] = []
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()
    if (node.typeAnnotation) out.push(node.typeAnnotation)
    if (node.returnType) out.push(node.returnType)
    addAll(stack, childrenOf(node))
  }
  return out
}
const typesOf = ({ written, types }: Parsed): TypeNode[] => [
  ...written,
  ...[...types.values()].flatMap((each) => [each.type, ...each.extends]),
]
/** Every type that is a name, each once. */
function eachType(
  types: TypeNode[],
  tell: (type: TypeNode & { kind: 'name' }) => void
): void {
  const seen = new Set<TypeNode>()
  const stack = [...types]
  while (stack.length) {
    const type = stack.pop()!
    if (seen.has(type)) continue
    seen.add(type)
    if (type.kind === 'name') {
      tell(type)
      addAll(stack, type.args)
    } else if (type.kind === 'array') stack.push(type.of)
    else if (type.kind === 'union' || type.kind === 'intersection')
      addAll(stack, type.of)
    else if (type.kind === 'object') {
      addAll(
        stack,
        type.members.map((each) => each.type)
      )
      if (type.index) stack.push(type.index)
    }
  }
}

/** The names a pattern gives a value to. */
function boundBy(pattern: Node): Node[] {
  switch (pattern?.type) {
    case 'Identifier':
      return [pattern]
    case 'ObjectPattern':
      return pattern.properties.flatMap((p: Node) => boundBy(p.value ?? p))
    case 'ArrayPattern':
      return pattern.elements.flatMap(boundBy)
    case 'AssignmentPattern':
      return boundBy(pattern.left)
    case 'RestElement':
      return boundBy(pattern.argument)
  }
  return []
}

const isFunction = (node: Node): boolean =>
  node.type === 'FunctionDeclaration' ||
  node.type === 'FunctionExpression' ||
  node.type === 'ArrowFunctionExpression'

/**
 * Tells of each name the trees read or assign that nothing in them declares, with the node it stands in. What the
 * trees declare at their own top is not theirs: that is what the names mean.
 */
function freeIn(nodes: Node[], tell: (id: Node, parent?: Node) => void): void {
  type Scope = { names: Set<string>; around?: Scope }
  const isBound = (name: string, scope?: Scope): boolean => {
    for (let s = scope; s; s = s.around) if (s.names.has(name)) return true
    return false
  }
  const namesOf = (patterns: Node[]) =>
    patterns.flatMap(boundBy).map((id) => id.name)
  /** What `let`, `const` and functions declare in a list of statements. */
  const declaredIn = (body: Node[]): string[] =>
    body.flatMap((n) =>
      n.type === 'VariableDeclaration'
        ? namesOf(n.declarations.map((d: Node) => d.id))
        : n.type === 'FunctionDeclaration'
        ? [n.id.name]
        : []
    )
  /** What `var` does, however deep in the function. */
  const varsIn = (root: Node): string[] => {
    const out: string[] = []
    const stack = [root]
    while (stack.length) {
      const n = stack.pop()
      if (n.type === 'VariableDeclaration' && n.kind === 'var')
        addAll(out, namesOf(n.declarations.map((d: Node) => d.id)))
      for (const each of childrenOf(n)) if (!isFunction(each)) stack.push(each)
    }
    return out
  }
  const inside = (names: string[], around?: Scope): Scope => ({
    names: new Set(names),
    around,
  })

  /** What a pattern reads: its defaults, and its computed keys. */
  const pattern = (node: Node, scope?: Scope): void => {
    switch (node?.type) {
      case 'ObjectPattern':
        for (const each of node.properties) {
          if (each.computed) visit(each.key, scope, each)
          pattern(each.value ?? each, scope)
        }
        return
      case 'ArrayPattern':
        for (const each of node.elements) pattern(each, scope)
        return
      case 'AssignmentPattern':
        pattern(node.left, scope)
        visit(node.right, scope, node)
        return
      case 'RestElement':
        pattern(node.argument, scope)
    }
  }
  const visit = (node: Node, scope?: Scope, parent?: Node): void => {
    if (!node) return
    const all = (list: Node[], within?: Scope) => {
      for (const each of list) visit(each, within, node)
    }
    if (isFunction(node)) {
      const own = inside(
        [
          ...(node.type === 'FunctionExpression' && node.id
            ? [node.id.name]
            : []),
          ...namesOf(node.params),
          ...varsIn(node.body),
        ],
        scope
      )
      for (const each of node.params) pattern(each, own)
      visit(node.body, own, node)
      return
    }
    switch (node.type) {
      case 'Identifier':
        if (!isBound(node.name, scope)) tell(node, parent)
        return
      case 'VariableDeclaration':
        for (const each of node.declarations) {
          pattern(each.id, scope)
          visit(each.init, scope, each)
        }
        return
      case 'BlockStatement':
        return all(node.body, inside(declaredIn(node.body), scope))
      case 'ForStatement':
      case 'ForOfStatement':
      case 'ForInStatement': {
        const first = node.init ?? node.left
        return all(
          childrenOf(node),
          inside(first ? declaredIn([first]) : [], scope)
        )
      }
      case 'SwitchStatement': {
        visit(node.discriminant, scope, node)
        const body = node.cases.flatMap((each: Node) => each.consequent)
        return all(node.cases, inside(declaredIn(body), scope))
      }
      case 'CatchClause': {
        const own = inside(namesOf([node.param]), scope)
        pattern(node.param, own)
        return visit(node.body, own, node)
      }
      case 'Property':
        // (`{ a }` is one name in two places)
        if (node.computed) visit(node.key, scope, node)
        return visit(node.value, scope, node)
      case 'MemberExpression':
        visit(node.object, scope, node)
        if (node.computed) visit(node.property, scope, node)
        return
      case 'BreakStatement':
      case 'ContinueStatement':
        return
    }
    all(childrenOf(node), scope)
  }
  for (const node of nodes) visit(node)
}
