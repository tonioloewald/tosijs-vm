/**
 * The parser of AJS: a subset of TypeScript, read into the tree the compiler transforms.
 *
 * - Whatever it accepts, TypeScript accepts, with the same meaning (`parse.test.ts` asks TypeScript's own
 *   parser). What it refuses, it refuses where it stands, saying what to write.
 * - The tree is ESTree, as acorn builds it, with types beside it: `typeAnnotation` on a name or a pattern,
 *   `returnType` on a function, and the declared types in `types`. `types-of.ts` says what they mean.
 * - It accepts more than the compiler does (`for (;;)`, `switch`): the compiler says what to write instead,
 *   and it knows more about the program.
 * - It reads each token once and never tries a second reading (`tokens.ts`), and it is as deep as
 *   `MAX_DEPTH` at most.
 */
import { addAll } from './add-all'
import type { Program } from 'acorn'
import { checkScopes } from './scopes'
import { SyntaxError } from './types'
import { tokenize, TokenError, type Token, type Tokens } from './tokens'

/** How deep expressions, blocks and types may stand in each other. */
export const MAX_DEPTH = 100

/** A type as it is written. */
export type TypeNode = {
  start: number
  end: number
  /** it stands in parentheses */
  grouped?: boolean
} & (
  | { kind: 'name'; name: string; args: TypeNode[] }
  | { kind: 'array'; of: TypeNode }
  | { kind: 'tuple' }
  | {
      kind: 'object'
      members: Array<{ name: string; optional: boolean; type: TypeNode }>
      /** `[key: string]: T` */
      index?: TypeNode
    }
  | { kind: 'union'; of: TypeNode[] }
  | { kind: 'intersection'; of: TypeNode[] }
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'function' }
)

export interface TypeDeclaration {
  name: string
  type: TypeNode
  /** `interface A extends B, C` */
  extends: TypeNode[]
  start: number
}

/** `import { name as local } from 'library'` */
export interface Import {
  from: string
  start: number
  names: Array<{ name: string; local: string; start: number }>
  /** `import * as local` */
  all?: string
}

export interface Parsed {
  ast: Program
  imports: Import[]
  /** By the name others import it by: what it is called here. What is exported stands in `ast` or `types`. */
  exports: Map<string, { local: string; start: number }>
  types: Map<string, TypeDeclaration>
  /** every type the program writes, so that a name nobody declared is found wherever it stands */
  written: TypeNode[]
  /** The space and the comments before the token that starts at `at`. */
  before: (at: number) => string
  /** An error of this program at a place in it. */
  errorAt: (at: number, message: string) => SyntaxError
}

/** Words that can't be a name in a module. */
const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends false ' +
    'finally for function if import in instanceof new null return super switch this throw true try typeof ' +
    'var void while with yield let static implements interface package private protected public await'
  ).split(' ')
)
const ASSIGN = new Set(
  '= += -= *= /= %= **= <<= >>= >>>= &= |= ^= &&= ||= ??='.split(' ')
)
/** How tightly an operator binds; `**` groups to the right. */
const BINARY: Record<string, number> = {
  '??': 1,
  '||': 2,
  '&&': 3,
  '|': 4,
  '^': 5,
  '&': 6,
  '==': 7,
  '!=': 7,
  '===': 7,
  '!==': 7,
  '<': 8,
  '>': 8,
  '<=': 8,
  '>=': 8,
  instanceof: 8,
  in: 8,
  '<<': 9,
  '>>': 9,
  '>>>': 9,
  '+': 10,
  '-': 10,
  '*': 11,
  '/': 11,
  '%': 11,
  '**': 12,
}
const RELATION = BINARY['<']

/** Types that take no arguments: `x as number < 5` compares. */
const PLAIN_TYPES = new Set(
  'string number boolean bigint symbol any unknown never object undefined void'.split(
    ' '
  )
)

/** Why there is no `await`. */
export const AWAIT = `AJS has no \`await\`: an atom call already waits for its result, and \`async\` changes nothing. Write the call without it:
  const res = httpFetch({ url })`

export function parse(
  source: string,
  filename = '<source>',
  /** Read the imports it begins with, and no further: `ast.end` is where they end. */
  isOnlyImports = false
): Parsed {
  /** Where each line begins, for the places in the tree. */
  const lines = [0]
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (
      c === '\n' ||
      c === '\u2028' ||
      c === '\u2029' ||
      (c === '\r' && source[i + 1] !== '\n')
    )
      lines.push(i + 1)
  }
  const place = (at: number) => {
    let low = 0
    let high = lines.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (lines[middle] <= at) low = middle
      else high = middle - 1
    }
    return { line: low + 1, column: at - lines[low] }
  }
  const errorAt = (at: number, message: string) =>
    new SyntaxError(message, place(at), source, filename)

  let read: Tokens
  try {
    read = tokenize(source)
  } catch (e) {
    if (e instanceof TokenError) throw errorAt(e.at, e.message)
    throw e
  }
  const { tokens, match } = read
  let p = 0
  let depth = 0
  let inFunction = 0
  const types = new Map<string, TypeDeclaration>()
  const imports: Import[] = []
  const exports: Parsed['exports'] = new Map()
  const written: TypeNode[] = []

  // ---------------------------------------------------------------- the basics

  const now = (): Token => tokens[p]
  const next = (ahead = 1): Token =>
    tokens[Math.min(p + ahead, tokens.length - 1)]
  const is = (text: string, token = now()): boolean =>
    token.text === text && (token.kind === 'punct' || token.kind === 'name')
  const fail = (message: string, at = now().start): never => {
    throw errorAt(at, message)
  }
  const shown = (token = now()): string =>
    token.kind === 'end'
      ? 'the end of the program'
      : token.kind === 'template'
      ? 'a template'
      : `'${
          token.text.length > 40 ? token.text.slice(0, 40) + '…' : token.text
        }'`
  const unexpected = (wanted?: string): never =>
    fail(`Unexpected ${shown()}${wanted ? `: ${wanted} expected` : ''}`)
  const take = (): Token => tokens[p++]
  const eat = (text: string): boolean => {
    if (!is(text)) return false
    p++
    return true
  }
  const want = (text: string, where = ''): Token => {
    if (!is(text)) unexpected(`'${text}'${where}`)
    return take()
  }
  const lastEnd = () => {
    const t = tokens[p - 1]
    return t.kind === 'template' ? t.end + 1 : t.end
  }
  const node = (type: string, start: number, fields: object): any => {
    const end = p > 0 ? Math.max(lastEnd(), start) : start
    return {
      type,
      start,
      end,
      loc: { start: place(start), end: place(end) },
      ...fields,
    }
  }
  const deeper = <T>(inner: () => T): T => {
    if (++depth > MAX_DEPTH)
      fail(`Nested more than ${MAX_DEPTH} deep: give a part of it a name`)
    const made = inner()
    depth--
    return made
  }
  const endStatement = () => {
    if (eat(';') || is('}') || now().kind === 'end' || now().newline) return
    unexpected("';' or a new line")
  }

  const nameToken = (what = 'a name'): Token => {
    const t = now()
    if (t.kind !== 'name') return unexpected(what)
    if (t.text === 'await') fail(AWAIT)
    if (RESERVED.has(t.text)) fail(`'${t.text}' is a keyword: ${what} expected`)
    return take()
  }
  const identifier = (what?: string): any => {
    const t = nameToken(what)
    return node('Identifier', t.start, { name: t.text })
  }

  // ---------------------------------------------------------------- types

  /** `: T`, if there is one. */
  const annotation = (): TypeNode | undefined =>
    eat(':') ? typeWritten() : undefined

  const typeWritten = (): TypeNode => {
    const type = typeExpression()
    written.push(type)
    return type
  }
  const typeOf = <T extends object>(start: number, fields: T) => ({
    ...fields,
    start,
    end: lastEnd(),
  })

  const typeExpression = (): TypeNode =>
    deeper(() => {
      const start = now().start
      // a union may begin with a '|'
      const of = joined('|', intersection)
      if (is('extends') && !now().newline)
        fail('A conditional type is not supported: write the type it comes to')
      if (is('is') && now().kind === 'name' && !now().newline)
        fail("'x is T' is not supported: the result is a boolean")
      return of.length === 1 ? of[0] : typeOf(start, { kind: 'union', of })
    })

  const joined = (by: string, part: () => TypeNode): TypeNode[] => {
    let several = eat(by)
    const of = [part()]
    while (eat(by)) {
      several = true
      of.push(part())
    }
    const bare = several && of.find((t) => t.kind === 'function' && !t.grouped)
    if (bare)
      fail(`Put a function's type in parentheses beside '${by}'`, bare.start)
    return of
  }

  const intersection = (): TypeNode => {
    const start = now().start
    const of = joined('&', arrayType)
    return of.length === 1 ? of[0] : typeOf(start, { kind: 'intersection', of })
  }

  const arrayType = (): TypeNode => {
    const start = now().start
    let type = baseType()
    while (is('[') && !now().newline) {
      take()
      if (!is(']'))
        fail("A member's type is not supported: write the type itself")
      take()
      type = typeOf(start, { kind: 'array', of: type })
    }
    return type
  }

  const typeArguments = (): TypeNode[] => {
    // the '<' is taken. `>>` closes two lists, and `match` knows both
    const args = [typeExpression()]
    while (eat(',')) args.push(typeExpression())
    const t = now()
    if (t.kind !== 'punct' || t.text[0] !== '>' || t.text.endsWith('='))
      unexpected("'>'")
    if (t.text === '>') take()
    else tokens[p] = { ...t, text: t.text.slice(1), start: t.start + 1 }
    return args
  }

  const baseType = (): TypeNode => {
    const t = now()
    const start = t.start
    if (t.kind === 'string') {
      take()
      return typeOf(start, { kind: 'literal', value: t.value as string })
    }
    if (t.kind === 'number' || (is('-') && next().kind === 'number')) {
      const sign = eat('-') ? -1 : 1
      const value = sign * (take().value as number)
      return typeOf(start, { kind: 'literal', value })
    }
    if (t.kind === 'template')
      fail('A template type is not supported: write string')
    if (is('(')) {
      const close = match.get(p)!
      if (is('=>', tokens[close + 1])) {
        parameters()
        want('=>')
        typeExpression()
        return typeOf(start, { kind: 'function' })
      }
      take()
      const inner = typeExpression()
      want(')')
      return { ...inner, grouped: true }
    }
    if (is('{')) return objectType()
    if (is('[')) {
      take()
      while (!is(']')) {
        eat('...')
        // `[x: number, y: number]`
        if (
          now().kind === 'name' &&
          (is(':', next()) || (is('?', next()) && is(':', next(2))))
        ) {
          nameToken("the name of the tuple's member")
          eat('?')
          take()
        }
        typeExpression()
        eat('?')
        if (!eat(',')) break
      }
      want(']')
      return typeOf(start, { kind: 'tuple' })
    }
    if (t.kind !== 'name') return unexpected('a type')
    if (['true', 'false', 'null'].includes(t.text)) {
      take()
      return typeOf(start, {
        kind: 'literal',
        value: t.text === 'null' ? null : t.text === 'true',
      })
    }
    if (is('readonly') && (is('{', next()) || next().kind === 'name')) {
      // (nothing in a program can change what a type says it reads)
      take()
      return arrayType()
    }
    if (
      ['keyof', 'infer', 'unique', 'asserts'].includes(t.text) &&
      next().kind === 'name' &&
      !next().newline
    )
      fail(`'${t.text}' is not supported: write the type it comes to`)
    if (is('typeof') || is('import') || is('new') || is('abstract'))
      fail(`'${t.text}' is not supported in a type: write the type itself`)
    if (t.text !== 'void' && RESERVED.has(t.text)) return unexpected('a type')
    take()
    if (is('.')) fail('A type with a dot in its name is not supported')
    const args =
      is('<') && !now().newline && !PLAIN_TYPES.has(t.text)
        ? (take(), typeArguments())
        : []
    return typeOf(start, { kind: 'name', name: t.text, args })
  }

  const objectType = (): TypeNode => {
    const start = want('{').start
    const members: Array<{ name: string; optional: boolean; type: TypeNode }> =
      []
    let index: TypeNode | undefined
    while (!is('}')) {
      if (
        is('readonly') &&
        !is(':', next()) &&
        !is('?', next()) &&
        !is('(', next())
      )
        take()
      const t = now()
      if (is('[') && next().kind === 'name' && is(':', next(2))) {
        take()
        nameToken('the name of the index')
        take()
        const key = typeExpression()
        if (key.kind !== 'name' || key.name !== 'string')
          fail(
            'An index is a string: [key: string]: …, or Record<string, …>',
            key.start
          )
        want(']')
        want(':')
        if (index) fail('An object type has one index', t.start)
        index = typeExpression()
      } else if (
        t.kind === 'name' ||
        t.kind === 'string' ||
        t.kind === 'number'
      ) {
        take()
        const optional = eat('?')
        const name = t.kind === 'name' ? t.text : String(t.value)
        if (is('(')) {
          // a method: `area(): number`
          parameters()
          if (eat(':')) typeExpression()
          members.push({
            name,
            optional,
            type: typeOf(t.start, { kind: 'function' }),
          })
        } else if (is('<')) fail('A generic method is not supported')
        else {
          if (!is(':'))
            unexpected(`the type of '${name.slice(0, 40)}', after ':',`)
          take()
          members.push({ name, optional, type: typeExpression() })
        }
      } else unexpected('a member')
      if (!eat(';') && !eat(',') && !is('}') && !now().newline)
        unexpected("';'")
    }
    take()
    return typeOf(start, { kind: 'object', members, index })
  }

  const declareType = (declaration: TypeDeclaration) => {
    if (types.has(declaration.name))
      fail(
        `The type '${declaration.name}' is declared twice`,
        declaration.start
      )
    types.set(declaration.name, declaration)
    written.push(declaration.type)
    addAll(written, declaration.extends)
  }

  /** `type A = …` or `interface A { … }`: leaves nothing in the tree. */
  const typeDeclaration = (): boolean => {
    const t = now()
    if (t.kind !== 'name' || next().kind !== 'name' || next().newline)
      return false
    if (t.text !== 'type' && t.text !== 'interface') return false
    take()
    const name = nameToken('the name of the type')
    if (is('<')) fail('A generic type is not supported: write each type out')
    const from: TypeNode[] = []
    if (t.text === 'type') {
      want('=')
      declareType({
        name: name.text,
        type: typeExpression(),
        extends: from,
        start: name.start,
      })
      endStatement()
    } else {
      if (eat('extends'))
        do from.push(arrayType())
        while (eat(','))
      declareType({
        name: name.text,
        type: objectType(),
        extends: from,
        start: name.start,
      })
    }
    return true
  }

  // ---------------------------------------------------------------- patterns

  /** A name, `{ … }` or `[ … ]`, that values are bound to. */
  const pattern = (): any =>
    deeper(() => {
      const start = now().start
      if (is('{')) {
        take()
        const properties: any[] = []
        while (!is('}')) {
          const at = now().start
          if (eat('...')) {
            properties.push(node('RestElement', at, { argument: identifier() }))
            break
          }
          const plain = now().kind === 'name'
          const { key, computed } = propertyKey()
          let value: any
          const shorthand = !is(':')
          if (shorthand) {
            if (!plain || computed) unexpected("':'")
            p--
            value = withDefault(identifier(), at)
          } else {
            take()
            const t = now()
            if (
              ['number', 'string', 'bigint', 'template'].includes(t.kind) ||
              (t.kind === 'punct' && t.text !== '{' && t.text !== '[') ||
              ['true', 'false', 'null', 'undefined'].includes(t.text)
            )
              notAnExample(key, computed)
            value = withDefault(pattern(), t.start)
          }
          properties.push(
            node('Property', at, {
              method: false,
              shorthand,
              computed,
              key,
              value,
              kind: 'init',
            })
          )
          if (!eat(',')) break
        }
        want('}')
        return node('ObjectPattern', start, { properties })
      }
      if (is('[')) {
        take()
        const elements: any[] = []
        while (!is(']')) {
          const at = now().start
          if (eat(',')) {
            elements.push(null)
            continue
          }
          if (eat('...')) {
            elements.push(node('RestElement', at, { argument: pattern() }))
            break
          }
          elements.push(withDefault(pattern(), at))
          if (!eat(',')) break
        }
        want(']')
        return node('ArrayPattern', start, { elements })
      }
      return identifier()
    })

  /** tjs-lang's `{ price: 40.0 }`, which TypeScript reads as renaming `price`. */
  const notAnExample = (key: any, computed: boolean): never => {
    const name = computed ? 'price' : String(key.name ?? key.value).slice(0, 40)
    return fail(
      `A type stands after the whole pattern, not in it: ({ ${name} }: { ${name}: number }). ` +
        `For a default, write { ${name} = … }`
    )
  }

  const withDefault = (left: any, start: number): any =>
    eat('=')
      ? ((right: any) => node('AssignmentPattern', start, { left, right }))(
          assignment()
        )
      : left

  /** The parameters of a function, with its parentheses. */
  const parameters = (): any[] => {
    want('(')
    const params: any[] = []
    while (!is(')')) {
      const start = now().start
      if (is('this') && is(':', next()))
        fail("AJS has no 'this': take what you need as a parameter")
      if (eat('...')) {
        const argument = pattern()
        const typeAnnotation = annotation()
        params.push(
          node('RestElement', start, {
            argument,
            ...(typeAnnotation && { typeAnnotation }),
          })
        )
        if (!is(')')) fail('The rest of the parameters comes last')
        break
      }
      const target = pattern()
      const optional = eat('?')
      const typeAnnotation = annotation()
      if (typeAnnotation) target.typeAnnotation = typeAnnotation
      if (optional) {
        target.optional = true
        if (is('='))
          fail(
            'A parameter with a default is optional already: leave the ? out'
          )
      }
      params.push(withDefault(target, start))
      if (!eat(',')) break
    }
    want(')')
    return params
  }

  // ---------------------------------------------------------------- expressions

  const expression = (): any => {
    const start = now().start
    const first = assignment()
    if (!is(',')) return first
    const expressions = [first]
    while (eat(',')) expressions.push(assignment())
    return node('SequenceExpression', start, { expressions })
  }

  /** `whether`: between a condition's `?` and `:`, where `(a): b => c` would be read two ways. */
  let whether = false
  /** in the head of a `for`, where `in` isn't an operator */
  let noIn = false
  /** `{ a = 1 }` read as a value, which it is only if it turns out to be assigned to */
  const defaults = new Set<any>()
  const within = <T>(inner: () => T): T => {
    const before = [whether, noIn]
    whether = noIn = false
    const made = inner()
    ;[whether, noIn] = before
    return made
  }

  /** Is what stands here an arrow function? Looked up, never tried. */
  const isArrow = (from = p): boolean => {
    const t = tokens[from]
    if (t.kind === 'name' && t.text === 'async') {
      const after = tokens[from + 1]
      if (
        !after.newline &&
        (is('(', after) || after.kind === 'name') &&
        isArrow(from + 1)
      )
        return true
    }
    if (t.kind === 'name') return is('=>', tokens[from + 1])
    if (!is('(', t)) return false
    const after = tokens[match.get(from)! + 1]
    if (is('=>', after)) return true
    if (!is(':', after) || whether) return false
    // `(a): T => …`: outside a condition nothing else has a ':' after a ')', but `case (a):`
    return !inCase
  }
  let inCase = false

  const arrow = (): any => {
    const start = now().start
    let async = false
    if (is('async') && !is('=>', next())) {
      take()
      async = true
    }
    const params = is('(') ? within(parameters) : [identifier()]
    const returnType = annotation()
    if (now().newline) fail("'=>' stands on the line of the parameters")
    want('=>')
    const isBlock = is('{')
    const body = isBlock ? functionBody() : assignment()
    return node('ArrowFunctionExpression', start, {
      id: null,
      expression: !isBlock,
      generator: false,
      async,
      params,
      body,
      ...(returnType && { returnType }),
    })
  }

  const assignment = (): any =>
    deeper(() => {
      const start = now().start
      if (isArrow()) return arrow()
      if (is('yield')) fail("AJS has no generators: 'yield' is not supported")
      if (is('<'))
        fail(
          'A generic function, or a <T> cast, is not supported: leave the <T> out, or write x as T'
        )
      const left = conditional()
      const t = now()
      if (t.kind !== 'punct' || !ASSIGN.has(t.text)) return left
      if (left.typed)
        fail(
          'Put the variable in parentheses, or leave its type out here',
          start
        )
      const target = t.text === '=' ? asPattern(left) : left
      if (
        !['Identifier', 'MemberExpression'].includes(target.type) &&
        !(t.text === '=' && target.type.endsWith('Pattern'))
      )
        fail("What stands left of '=' can't be assigned to", start)
      take()
      const right = assignment()
      return node('AssignmentExpression', start, {
        operator: t.text,
        left: target,
        right,
      })
    })

  /** `[a, b] = …` and `({ a } = …)` were read as values first. */
  /** The first token at or after a place in the program. */
  const tokenAt = (at: number): number => {
    let low = 0
    let high = tokens.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (tokens[middle].start < at) low = middle + 1
      else high = middle
    }
    return low
  }
  const asPattern = (value: any): any => {
    if (value.parenthesized) {
      if (value.type !== 'Identifier' && value.type !== 'MemberExpression')
        fail("What stands left of '=' can't be assigned to", value.start)
      return value
    }
    /** `...rest` is a name or a pattern, and the last */
    const rest = (spread: any, isLast: boolean) => {
      if (
        !isLast ||
        is(',', tokens[tokenAt(spread.end)]) ||
        spread.argument.type === 'AssignmentExpression'
      )
        fail('...rest comes last, and has no default', spread.start)
      return {
        ...spread,
        type: 'RestElement',
        argument: asPattern(spread.argument),
      }
    }
    switch (value.type) {
      case 'ObjectExpression':
        value.type = 'ObjectPattern'
        value.properties = value.properties.map(
          (each: any, i: number, all: any[]) => {
            if (each.type === 'SpreadElement')
              return rest(each, i === all.length - 1)
            if (each.method)
              fail("What stands left of '=' can't be assigned to", each.start)
            each.value = asPattern(each.value)
            return each
          }
        )
        break
      case 'ArrayExpression':
        value.type = 'ArrayPattern'
        value.elements = value.elements.map((e: any, i: number, all: any[]) =>
          e?.type === 'SpreadElement'
            ? rest(e, i === all.length - 1)
            : e && asPattern(e)
        )
        break
      case 'AssignmentExpression':
        if (value.operator !== '=')
          fail("What stands left of '=' can't be assigned to", value.start)
        value.type = 'AssignmentPattern'
        delete value.operator
        break
      case 'AssignmentPattern':
        defaults.delete(value)
        break
      case 'Identifier':
      case 'MemberExpression':
      case 'ObjectPattern':
      case 'ArrayPattern':
        break
      default:
        fail("What stands left of '=' can't be assigned to", value.start)
    }
    return value
  }

  const conditional = (): any => {
    const start = now().start
    const test = binary(0)
    if (!is('?')) return test
    take()
    const before = whether
    whether = true
    const consequent = assignment()
    whether = before
    want(':')
    const alternate = assignment()
    return node('ConditionalExpression', start, { test, consequent, alternate })
  }

  /** Operators, by how tightly they bind. A chain of one strength is a loop, not a depth. */
  const binary = (least: number): any => {
    const start = now().start
    let left = unary()
    for (;;) {
      const t = now()
      if (t.kind === 'name' && !t.newline) {
        if (t.text === 'as' || t.text === 'satisfies') {
          if (RELATION <= least) return left
          take()
          if (t.text === 'as' && is('const')) {
            take()
            if (is('<')) unexpected('the end of the type')
          } else typeWritten()
          if (left.type !== 'Identifier' && left.type !== 'MemberExpression')
            left = { ...left }
          left.parenthesized = true
          left.typed = true
          continue
        }
      }
      const strength =
        t.kind === 'punct' || t.text === 'in' || t.text === 'instanceof'
          ? Object.hasOwn(BINARY, t.text)
            ? BINARY[t.text]
            : undefined
          : undefined
      if (
        strength === undefined ||
        strength <= least ||
        (t.text === 'in' && noIn) ||
        t.kind === 'string'
      )
        return left
      if (
        t.text === '**' &&
        left.type === 'UnaryExpression' &&
        !left.parenthesized
      )
        fail('Write (-x) ** y or -(x ** y): JavaScript refuses it without')
      // `f<a!>(b)` is a call with a type argument to TypeScript, and two comparisons to JavaScript
      if (
        t.text[0] === '>' &&
        !left.parenthesized &&
        left.type === 'BinaryExpression' &&
        (left.operator === '<' || endsInLess(left))
      )
        fail("Compare twice, with '&&' between: a < b && b > c", t.start)
      take()
      const right = deeper(() =>
        binary(t.text === '**' ? strength - 1 : strength)
      )
      const logical = t.text === '&&' || t.text === '||' || t.text === '??'
      if (logical) {
        // `a ?? b || c` has no meaning in JavaScript either
        const other = (n: any) =>
          n.type === 'LogicalExpression' &&
          !n.parenthesized &&
          (t.text === '??') !== (n.operator === '??')
        if (other(left) || other(right))
          fail("Put parentheses where '??' meets '||' or '&&'", t.start)
      }
      left = node(logical ? 'LogicalExpression' : 'BinaryExpression', start, {
        left,
        operator: t.text,
        right,
      })
    }
  }

  /** `a == b < c`, where a `>` would follow the `<` */
  const endsInLess = (n: any): boolean =>
    n.right?.type === 'BinaryExpression' &&
    !n.right.parenthesized &&
    n.right.operator === '<'

  const unary = (): any => {
    const t = now()
    const start = t.start
    if (is('await')) fail(AWAIT)
    const isWord = is('typeof') || is('void') || is('delete')
    if (
      isWord ||
      (t.kind === 'punct' && ['!', '-', '+', '~'].includes(t.text))
    ) {
      take()
      const argument = deeper(unary)
      return node('UnaryExpression', start, {
        operator: t.text,
        prefix: true,
        argument,
      })
    }
    if (is('++') || is('--')) {
      take()
      const argument = deeper(unary)
      assignable(argument, start)
      return node('UpdateExpression', start, {
        operator: t.text,
        prefix: true,
        argument,
      })
    }
    const value = postfix()
    if ((is('++') || is('--')) && !now().newline) {
      assignable(value, start)
      const { text } = take()
      return node('UpdateExpression', start, {
        operator: text,
        prefix: false,
        argument: value,
      })
    }
    return value
  }
  const assignable = (value: any, at: number) => {
    if (value.type !== 'Identifier' && value.type !== 'MemberExpression')
      fail("Only a variable or a member can have '++' or '--'", at)
  }

  /** Are type arguments here? `f<T>(x)`: TypeScript reads them wherever a call follows. */
  const hasTypeArguments = (): boolean => {
    if (!is('<')) return false
    const close = match.get(p)
    if (close === undefined) return false
    const after = tokens[close + 1]
    if (is('(', after)) return true
    // `a < b >` and a new line: to TypeScript, `a` with a type argument and no call
    if (after.newline)
      fail('Keep a comparison on one line: this reads as a type argument')
    return false
  }

  const callArguments = (): any[] =>
    within(() => {
      want('(')
      const args: any[] = []
      while (!is(')')) {
        const at = now().start
        args.push(
          eat('...')
            ? ((argument: any) => node('SpreadElement', at, { argument }))(
                assignment()
              )
            : assignment()
        )
        if (!eat(',')) break
      }
      want(')')
      return args
    })

  const takeTypeArguments = () => {
    take()
    addAll(written, typeArguments())
  }

  const postfix = (): any => {
    const start = now().start
    let value = is('new') ? newExpression() : primary()
    let chain = false
    for (;;) {
      const t = now()
      if (t.kind === 'template' && t.head)
        fail('A tagged template is not supported: call the function')
      if (t.kind !== 'punct') break
      if (t.text === '!' && !t.newline) {
        // TypeScript's "it isn't null", which says nothing at run time
        take()
        continue
      }
      let optional = false
      if (t.text === '?.') {
        take()
        optional = chain = true
      }
      if (hasTypeArguments()) takeTypeArguments()
      if (is('(')) {
        value = node('CallExpression', start, {
          callee: value,
          arguments: callArguments(),
          optional,
        })
        // (the end is known only now)
        value.end = lastEnd()
        value.loc.end = place(value.end)
      } else if (is('[')) {
        take()
        const property = within(expression)
        want(']')
        value = node('MemberExpression', start, {
          object: value,
          property,
          computed: true,
          optional,
        })
      } else if (optional || is('.')) {
        if (!optional) take()
        if (is('#')) fail('A private member is not supported')
        if (now().kind !== 'name') unexpected('the name of a member')
        const name = take()
        value = node('MemberExpression', start, {
          object: value,
          property: node('Identifier', name.start, { name: name.text }),
          computed: false,
          optional,
        })
      } else break
    }
    return chain ? node('ChainExpression', start, { expression: value }) : value
  }

  const newExpression = (): any => {
    const start = take().start
    if (is('.')) fail("'new.target' is not supported")
    let callee = is('new') ? deeper(newExpression) : primary()
    while (is('.') || is('[')) {
      if (eat('.')) {
        if (now().kind !== 'name') unexpected('the name of a member')
        const name = take()
        callee = node('MemberExpression', callee.start, {
          object: callee,
          property: node('Identifier', name.start, { name: name.text }),
          computed: false,
          optional: false,
        })
      } else {
        take()
        const property = within(expression)
        want(']')
        callee = node('MemberExpression', callee.start, {
          object: callee,
          property,
          computed: true,
          optional: false,
        })
      }
    }
    if (is('!')) fail("'!' can't stand after 'new': leave it out")
    if (is('?.'))
      fail("'?.' can't stand after 'new': put parentheses around it")
    if (hasTypeArguments()) takeTypeArguments()
    const args = is('(') ? callArguments() : []
    return node('NewExpression', start, { callee, arguments: args })
  }

  const literal = (value: unknown, more: object = {}): any => {
    const t = take()
    return node('Literal', t.start, {
      value,
      raw: source.slice(t.start, t.end),
      ...more,
    })
  }

  const primary = (): any => {
    const t = now()
    switch (t.kind) {
      case 'number':
      case 'string':
        return literal(t.value)
      case 'bigint':
        return literal(BigInt(t.value as string), { bigint: t.value })
      case 'regex': {
        const slash = t.text.lastIndexOf('/')
        return literal(null, {
          regex: {
            pattern: t.text.slice(1, slash),
            flags: t.text.slice(slash + 1),
          },
        })
      }
      case 'template':
        return templateLiteral()
      case 'end':
        return unexpected()
    }
    if (is('(')) {
      take()
      const inner = within(expression)
      want(')')
      // the tree has no parentheses; these three places read differently with them
      inner.parenthesized = true
      inner.typed = false
      if (is('{')) fail("Unexpected '{': end the line before it with ';'")
      return inner
    }
    if (is('[')) return within(listLiteral)
    if (is('{')) return within(objectLiteral)
    if (t.kind !== 'name') return unexpected('a value')
    switch (t.text) {
      case 'true':
        return literal(true)
      case 'false':
        return literal(false)
      case 'null':
        return literal(null)
      case 'function':
        return functionNode('FunctionExpression')
      case 'this':
        return fail("AJS has no 'this': take what you need as a parameter")
      case 'class':
        return fail(
          'Classes are not supported: write functions, and plain objects'
        )
      case 'async':
        if (is('function', next()) && !next().newline)
          return functionNode('FunctionExpression')
        break
      case 'import':
        return fail(
          'Imports are not supported. All atoms must be registered with the VM.'
        )
    }
    return identifier('a value')
  }

  const templateLiteral = (): any => {
    const start = now().start - 1
    const quasis: any[] = []
    const expressions: any[] = []
    for (;;) {
      const t = take()
      const raw = t.text.split('\r\n').join('\n').split('\r').join('\n')
      quasis.push({
        type: 'TemplateElement',
        start: t.start,
        end: t.end,
        loc: { start: place(t.start), end: place(t.end) },
        value: { raw, cooked: t.value },
        tail: !!t.tail,
      })
      if (t.tail) break
      expressions.push(within(expression))
      if (now().kind !== 'template' || now().head) unexpected("'}'")
    }
    return node('TemplateLiteral', start, { expressions, quasis })
  }

  const listLiteral = (): any => {
    const { start } = take()
    const elements: any[] = []
    while (!is(']')) {
      const at = now().start
      if (eat(',')) {
        elements.push(null)
        continue
      }
      elements.push(
        eat('...')
          ? ((argument: any) => node('SpreadElement', at, { argument }))(
              assignment()
            )
          : assignment()
      )
      if (!eat(',')) break
    }
    want(']')
    return node('ArrayExpression', start, { elements })
  }

  const propertyKey = (): { key: any; computed: boolean } => {
    const t = now()
    if (eat('[')) {
      const key = within(assignment)
      want(']')
      return { key, computed: true }
    }
    if (t.kind === 'string' || t.kind === 'number')
      return { key: literal(t.value), computed: false }
    if (t.kind !== 'name') return unexpected('the name of a member')
    take()
    return {
      key: node('Identifier', t.start, { name: t.text }),
      computed: false,
    }
  }

  const objectLiteral = (): any => {
    const { start } = take()
    const properties: any[] = []
    while (!is('}')) {
      const at = now().start
      if (eat('...')) {
        const argument = assignment()
        properties.push(node('SpreadElement', at, { argument }))
      } else {
        const t = now()
        const ends = (token: Token) =>
          token.kind === 'punct' &&
          [':', ',', '}', '(', '='].includes(token.text)
        if (t.kind === 'name' && !ends(next())) {
          if (t.text === 'get' || t.text === 'set')
            fail(
              'A getter or a setter is not supported: give the member a value'
            )
          if (t.text === 'async')
            fail('An async method is not supported: write a function')
        }
        if (is('*')) fail('AJS has no generators')
        const { key, computed } = propertyKey()
        let value: any
        let shorthand = false
        let method = false
        if (eat(':')) value = assignment()
        else if (is('(')) {
          method = true
          const from = now().start
          value = functionRest('FunctionExpression', from, null, false)
        } else {
          if (t.kind !== 'name' || computed) unexpected("':'")
          p--
          shorthand = true
          value = identifier()
          // `({ a = 1 } = o)`
          if (is('=')) {
            take()
            const right = assignment()
            value = node('AssignmentPattern', at, { left: value, right })
            defaults.add(value)
          }
        }
        properties.push(
          node('Property', at, {
            method,
            shorthand,
            computed,
            key,
            value,
            kind: 'init',
          })
        )
      }
      if (!eat(',')) break
    }
    want('}')
    return node('ObjectExpression', start, { properties })
  }
  // ---------------------------------------------------------------- functions

  const functionNode = (type: string): any => {
    const start = now().start
    const async = eat('async')
    want('function')
    if (is('*')) fail('AJS has no generators: write a function')
    const id = is('(') ? null : identifier('the name of the function')
    if (!id && type === 'FunctionDeclaration')
      fail('A function declaration needs a name')
    return functionRest(type, start, id, async)
  }

  const functionRest = (
    type: string,
    start: number,
    id: any,
    async: boolean
  ): any => {
    if (is('<'))
      fail(
        'A generic function is not supported: write the types out, or unknown'
      )
    const params = within(parameters)
    const returnType = annotation()
    if (!is('{')) unexpected("'{'")
    const body = functionBody()
    return node(type, start, {
      id,
      expression: false,
      generator: false,
      async,
      params,
      body,
      ...(returnType && { returnType }),
    })
  }

  const functionBody = (): any => {
    inFunction++
    const wasCase = inCase
    inCase = false
    const body = within(block)
    inCase = wasCase
    inFunction--
    return body
  }

  // ---------------------------------------------------------------- statements

  const block = (): any => {
    const start = want('{').start
    const body = statements(() => is('}'))
    want('}')
    return node('BlockStatement', start, { body })
  }

  const statements = (isEnd: () => boolean): any[] => {
    const body: any[] = []
    while (!isEnd()) {
      if (now().kind === 'end') unexpected("'}'")
      if (!typeDeclaration()) body.push(statement())
    }
    return body
  }

  const inParens = (): any => {
    want('(')
    const value = within(expression)
    want(')')
    return value
  }

  const declaration = (): any => {
    const start = now().start
    const kind = take().text
    const declarations: any[] = []
    do {
      const at = now().start
      const id = pattern()
      if (is('!')) take() // `let x!: T`
      const typeAnnotation = annotation()
      if (typeAnnotation) id.typeAnnotation = typeAnnotation
      const init = eat('=') ? assignment() : null
      declarations.push(node('VariableDeclarator', at, { id, init }))
    } while (eat(','))
    return node('VariableDeclaration', start, { declarations, kind })
  }
  const isDeclaration = (): boolean => {
    if (is('const') || is('var')) return true
    if (!is('let')) return false
    const after = next()
    return after.kind === 'name' || is('{', after) || is('[', after)
  }

  const statement = (): any => deeper(statementHere)
  /** What stands after `if (…)` or a loop's head: a declaration there would be of no use. */
  const embedded = (): any => {
    if (isDeclaration() || is('let') || is('function') || is('async'))
      fail(
        'Put it in { }: a declaration alone is not the body of an if or a loop'
      )
    return statement()
  }
  const statementHere = (): any => {
    const t = now()
    const { start } = t
    if (is('{')) return block()
    if (is(';')) {
      take()
      return node('EmptyStatement', start, {})
    }
    if (t.kind === 'name') {
      if (isDeclaration()) {
        if (is('const') && is('enum', next()))
          fail("An enum is not supported: write a union, 'a' | 'b'")
        const made = declaration()
        for (const each of made.declarations)
          if (
            !each.init &&
            (made.kind === 'const' || each.id.type !== 'Identifier')
          )
            fail(
              made.kind === 'const'
                ? 'A const needs a value'
                : 'What is taken apart needs a value',
              each.start
            )
        endStatement()
        return finish(made)
      }
      switch (t.text) {
        case 'function':
          return functionNode('FunctionDeclaration')
        case 'async':
          if (is('function', next()) && !next().newline)
            return functionNode('FunctionDeclaration')
          break
        case 'if':
          return ifStatement()
        case 'for':
          return forStatement()
        case 'while': {
          take()
          const test = inParens()
          return node(
            'WhileStatement',
            start,
            ...only({ test, body: embedded() })
          )
        }
        case 'do': {
          take()
          const body = embedded()
          want('while')
          const test = inParens()
          eat(';')
          return node('DoWhileStatement', start, { body, test })
        }
        case 'return': {
          if (!inFunction) fail("'return' outside a function")
          take()
          const none =
            is(';') || is('}') || now().newline || now().kind === 'end'
          const argument = none ? null : expression()
          endStatement()
          return node('ReturnStatement', start, { argument })
        }
        case 'throw': {
          take()
          if (now().newline) fail("'throw' and its value stand on one line")
          const argument = expression()
          endStatement()
          return node('ThrowStatement', start, { argument })
        }
        case 'break':
        case 'continue': {
          take()
          const label =
            now().kind === 'name' && !now().newline ? identifier() : null
          endStatement()
          return node(
            t.text === 'break' ? 'BreakStatement' : 'ContinueStatement',
            start,
            { label }
          )
        }
        case 'try':
          return tryStatement()
        case 'switch':
          return switchStatement()
        case 'debugger':
          return fail("'debugger' is not supported")
        case 'import':
          return fail(
            is('(', next())
              ? "import() is not supported: import { name } from 'library' at the top of the file"
              : 'An import stands at the top of the file, outside every function'
          )
        case 'export':
          return fail('An export stands outside every function')
        case 'class':
          return fail(
            'Classes are not supported: write functions, and plain objects'
          )
        case 'enum':
          return fail("An enum is not supported: write a union, 'a' | 'b'")
        case 'declare':
        case 'namespace':
        case 'module':
        case 'abstract':
          if (next().kind === 'name' && !next().newline)
            fail(`'${t.text}' is not supported`)
      }
      if (is(':', next()))
        fail('A label is not supported: put the loop in a function of its own')
    }
    if (is('@')) fail('A decorator is not supported')
    const value = expression()
    endStatement()
    return node('ExpressionStatement', start, { expression: value })
  }
  const only = <T extends object>(fields: T): [T] => [fields]
  /** A statement ends with its `;`. */
  const finish = (made: any): any => {
    made.end = Math.max(made.end, is(';', tokens[p - 1]) ? lastEnd() : 0)
    made.loc.end = place(made.end)
    return made
  }

  /** `else if` after `else if` is a loop: a long row of them is not deep. */
  const ifStatement = (): any => {
    const row: any[] = []
    let last: any = null
    for (;;) {
      const start = take().start
      const test = inParens()
      const consequent = embedded()
      row.push({ start, test, consequent })
      if (!eat('else')) break
      if (is('if')) continue
      last = embedded()
      break
    }
    for (const { start, test, consequent } of row.reverse())
      last = node('IfStatement', start, { test, consequent, alternate: last })
    return last
  }

  const forStatement = (): any => {
    const { start } = take()
    if (is('await')) fail(AWAIT)
    want('(')
    let init: any = null
    noIn = true
    if (is(';')) init = null
    else if (isDeclaration()) init = declaration()
    else init = expression()
    noIn = false
    if (is('of') || is('in')) {
      const kind = take().text
      if (init.type === 'VariableDeclaration') {
        if (init.declarations.length !== 1 || init.declarations[0].init)
          fail(
            `One variable, with no value, stands before '${kind}'`,
            init.start
          )
        if (init.declarations[0].id.typeAnnotation)
          fail(
            `TypeScript takes no type here: it is known from what stands after '${kind}'`,
            init.declarations[0].id.typeAnnotation.start
          )
      } else {
        init = asPattern(init)
        if (init.type === 'AssignmentPattern')
          fail(`No value stands before '${kind}'`, init.start)
      }
      const right = kind === 'of' ? assignment() : expression()
      want(')')
      const body = embedded()
      return node(kind === 'of' ? 'ForOfStatement' : 'ForInStatement', start, {
        left: init,
        right,
        body,
        ...(kind === 'of' && { await: false }),
      })
    }
    want(';')
    const test = is(';') ? null : expression()
    want(';')
    const update = is(')') ? null : expression()
    want(')')
    const body = embedded()
    return node('ForStatement', start, { init, test, update, body })
  }

  const tryStatement = (): any => {
    const { start } = take()
    const tried = block()
    let handler: any = null
    if (is('catch')) {
      const at = take().start
      let param: any = null
      if (eat('(')) {
        param = pattern()
        const type = annotation()
        if (
          type &&
          !(type.kind === 'name' && ['any', 'unknown'].includes(type.name))
        )
          fail('What is caught is any or unknown', type.start)
        want(')')
      }
      const body = block()
      handler = node('CatchClause', at, { param, body })
    }
    const finalizer = eat('finally') ? block() : null
    if (!handler && !finalizer) unexpected("'catch' or 'finally'")
    return node('TryStatement', start, { block: tried, handler, finalizer })
  }

  const switchStatement = (): any => {
    const { start } = take()
    const discriminant = inParens()
    want('{')
    const cases: any[] = []
    while (!is('}')) {
      const at = now().start
      let test: any = null
      if (eat('case')) {
        const before = inCase
        inCase = true
        test = expression()
        inCase = before
      } else want('default')
      want(':')
      const consequent = statements(
        () => is('case') || is('default') || is('}')
      )
      cases.push(node('SwitchCase', at, { consequent, test }))
    }
    take()
    return node('SwitchStatement', start, { discriminant, cases })
  }

  // ---------------------------------------------------------------- the program

  /** `{ a, b as c, type D }`, of an import or an export. */
  const names = (each: (name: Token, as: Token) => void): void => {
    want('{')
    while (!is('}')) {
      if (is('type') && next().kind === 'name' && !is('as', next())) take()
      // (`default` is a name here, and no library has it)
      if (is('default'))
        fail('There is no default: give it a name, and import { name }')
      const name = nameToken()
      each(name, eat('as') ? nameToken() : name)
      if (!eat(',')) break
    }
    want('}')
  }
  const importHere = (): void => {
    const { start } = take()
    const made: Import = { from: '', start, names: [] }
    if (now().kind === 'string')
      fail('Nothing in a library runs by itself: import { name } from it')
    if (is('type') && (is('{', next()) || is('*', next()))) take()
    if (eat('*')) {
      want('as')
      made.all = nameToken().text
    } else if (is('{'))
      names((name, as) =>
        made.names.push({ name: name.text, local: as.text, start: name.start })
      )
    else
      fail(
        'There is no default: import { name } from it, or import * as all of it'
      )
    want('from')
    if (now().kind !== 'string') unexpected("the library's name in quotes")
    made.from = take().value as string
    endStatement()
    imports.push(made)
  }
  const exported = (name: string, local: string, at: number): void => {
    if (exports.has(name))
      fail(`'${name.slice(0, 40)}' is exported already`, at)
    exports.set(name, { local, start: at })
  }
  const exportHere = (body: any[]): void => {
    const { start } = take()
    if (is('default'))
      fail(
        'There is no default: write export function, with a name, and import { name }'
      )
    if (is('*')) fail('Name what you export: export { a, b }')
    if (is('{') || (is('type') && is('{', next()))) {
      eat('type')
      names((name, as) => exported(as.text, name.text, name.start))
      if (is('from'))
        fail(
          "Import it first: import { a } from 'library', and then export { a }"
        )
      endStatement()
      return
    }
    const type = next()
    if (typeDeclaration()) return exported(type.text, type.text, type.start)
    const isFunction = is('function') || (is('async') && is('function', next()))
    if (!isFunction && !isDeclaration())
      fail('A function, a const or a type can be exported')
    const made = statement()
    // the comment above it is above `export`
    made.start = start
    body.push(made)
    for (const { id } of isFunction ? [made] : made.declarations) {
      if (id.type !== 'Identifier')
        fail('Export it by a name of its own', id.start)
      exported(id.name, id.name, id.start)
    }
  }

  const body: any[] = []
  while (now().kind !== 'end') {
    if (is('import') && !is('(', next())) importHere()
    else if (isOnlyImports) break
    else if (is('export')) exportHere(body)
    else if (!typeDeclaration()) body.push(statement())
  }
  if (exports.size) {
    const declared = new Set([
      ...types.keys(),
      ...imports.flatMap((each) => each.names.map(({ local }) => local)),
      ...body.flatMap((each) =>
        each.type === 'FunctionDeclaration'
          ? [each.id.name]
          : (each.declarations ?? []).map(({ id }: any) => id.name)
      ),
    ])
    for (const { local, start } of exports.values())
      if (!declared.has(local))
        fail(`There is no '${local.slice(0, 40)}' to export`, start)
  }
  for (const { left } of defaults)
    fail(`Unexpected '=': write { ${left.name.slice(0, 40)}: … }`, left.end)
  // 'use strict'
  for (const each of body) {
    const value = each.expression
    if (
      each.type !== 'ExpressionStatement' ||
      value.type !== 'Literal' ||
      typeof value.value !== 'string' ||
      value.parenthesized
    )
      break
    each.directive = value.raw.slice(1, -1)
  }
  const ast: any = {
    type: 'Program',
    start: 0,
    end: isOnlyImports ? (p ? lastEnd() : 0) : source.length,
    loc: { start: place(0), end: place(source.length) },
    body,
    sourceType: 'module',
  }
  checkScopes(ast, (at, message) => {
    throw errorAt(at, message)
  })
  const before = (at: number): string => {
    let low = 0
    let high = tokens.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (tokens[middle].start < at) low = middle + 1
      else high = middle
    }
    return source.slice(low ? tokens[low - 1].end : 0, at)
  }
  return { ast, imports, exports, types, written, before, errorAt }
}
