/**
 * The condition the fluent builder takes as text, `.if('user?.age >= 18 && !banned', …)`, as an expression the VM
 * runs. It means what the same text means in a program's source (`condition.test.ts` holds the two together), and
 * what it doesn't take is an error.
 *
 * It reads for itself because `tosijs-vm/ast`, where the builder is, holds no parser of programs (`ast-entry.test.ts`).
 */
import type { ExprNode } from './vm/runtime'

/** What a name in the condition stands for, as a path in the program's state: `{ count: 'counter.value' }`. */
export type VarMapping = Record<string, string>

const SUPPORTED =
  'Supported: comparisons, &&, ||, !, arithmetic, parentheses, text, numbers, and reading a property (a.b, a?.b)'

type Token = {
  kind: 'text' | 'number' | 'name' | 'sign' | 'end'
  text: string
  at: number
}

/** The longest first, so that `===` is not read as `==`. */
const SIGNS = '=== !== == != >= <= && || ?. > < ! + - * / % ( ) .'.split(' ')

/** Left to right, the loosest first, as in JavaScript. */
const LEVELS: ReadonlyArray<readonly string[]> = [
  ['||'],
  ['&&'],
  ['===', '!==', '==', '!='],
  ['<', '>', '<=', '>='],
  ['+', '-'],
  ['*', '/', '%'],
]

const LITERALS: Record<string, unknown> = Object.freeze({
  __proto__: null,
  true: true,
  false: false,
  null: null,
})

/** Names every program has, and nobody puts in `vars`. */
const EVERYWHERE = ['undefined', 'NaN', 'Infinity']

const ESCAPES: Record<string, string> = Object.freeze({
  __proto__: null,
  n: '\n',
  r: '\r',
  t: '\t',
  '\\': '\\',
  "'": "'",
  '"': '"',
} as any)

const isDigit = (c: string): boolean => c >= '0' && c <= '9'
const startsName = (c: string): boolean =>
  (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$'
const isSpace = (c: string): boolean =>
  c === ' ' || c === '\t' || c === '\n' || c === '\r'

/**
 * @param known names besides those of `vars` that the program has where the condition is: an item's, in a `filter`
 */
export function parseCondition(
  condition: string,
  vars: VarMapping,
  known: readonly string[] = []
): ExprNode {
  const unsupported = (at: number, why = ''): Error =>
    new Error(
      `Unsupported condition syntax near '${condition.slice(at, at + 40)}' ` +
        `in: ${condition}\n${why || SUPPORTED}`
    )

  let pos = 0
  const scan = (): Token => {
    while (pos < condition.length && isSpace(condition[pos])) pos++
    const at = pos
    if (at === condition.length) return { kind: 'end', text: '', at }
    const c = condition[at]
    if (c === '"' || c === "'") {
      let text = ''
      for (pos++; condition[pos] !== c; pos++) {
        if (pos >= condition.length)
          throw unsupported(at, `The text is not closed: it needs another ${c}`)
        if (condition[pos] !== '\\') text += condition[pos]
        else {
          const escaped = ESCAPES[condition[++pos]]
          if (escaped === undefined)
            throw unsupported(
              pos - 1,
              'In a text, a \\ may come before n, r, t, \\, and either quote'
            )
          text += escaped
        }
      }
      pos++
      return { kind: 'text', text, at }
    }
    if (isDigit(c)) {
      while (isDigit(condition[pos] ?? '')) pos++
      if (condition[pos] === '.' && isDigit(condition[pos + 1] ?? '')) {
        pos++
        while (isDigit(condition[pos] ?? '')) pos++
      }
      const next = condition[pos] ?? ''
      if (startsName(next) || next === '.')
        throw unsupported(
          at,
          'A number is digits, and may have a part after a .'
        )
      return { kind: 'number', text: condition.slice(at, pos), at }
    }
    if (startsName(c)) {
      while (startsName(condition[pos] ?? '') || isDigit(condition[pos] ?? ''))
        pos++
      return { kind: 'name', text: condition.slice(at, pos), at }
    }
    for (const sign of SIGNS)
      if (condition.startsWith(sign, at)) {
        pos += sign.length
        return { kind: 'sign', text: sign, at }
      }
    throw unsupported(at)
  }

  let token = scan()
  const isSign = (text: string): boolean =>
    token.kind === 'sign' && token.text === text
  const missing = new Set<string>()

  /** The value a name stands for. */
  const read = (name: string): ExprNode => {
    if (name in LITERALS) return { $expr: 'literal', value: LITERALS[name] }
    const given = Object.prototype.hasOwnProperty.call(vars, name)
    if (!given && !known.includes(name) && !EVERYWHERE.includes(name))
      missing.add(name)
    // (older code gives a reference such as Agent.args('x') here, which only says that the name is known)
    const path = given && typeof vars[name] === 'string' ? vars[name] : name
    const [first, ...rest] = path.split('.')
    let node: ExprNode = { $expr: 'ident', name: first }
    for (const property of rest)
      node = { $expr: 'member', object: node, property }
    return node
  }

  const primary = (): ExprNode => {
    const { kind, text, at } = token
    if (kind === 'text' || kind === 'number') {
      token = scan()
      return { $expr: 'literal', value: kind === 'text' ? text : Number(text) }
    }
    let node: ExprNode
    if (kind === 'name') {
      token = scan()
      node = read(text)
    } else if (isSign('(')) {
      token = scan()
      node = binary(0)
      if (!isSign(')')) throw unsupported(token.at, 'A ( needs its )')
      token = scan()
    } else throw unsupported(at)
    while (isSign('.') || isSign('?.')) {
      const optional = token.text === '?.'
      token = scan()
      if (token.kind !== 'name') throw unsupported(token.at)
      node = {
        $expr: 'member',
        object: node,
        property: token.text,
        ...(optional && { optional: true }),
      }
      token = scan()
    }
    return node
  }

  const unary = (): ExprNode => {
    if (!isSign('!') && !isSign('-')) return primary()
    const op = token.text
    token = scan()
    return { $expr: 'unary', op, argument: unary() }
  }

  const binary = (level: number): ExprNode => {
    if (level === LEVELS.length) return unary()
    let left = binary(level + 1)
    while (token.kind === 'sign' && LEVELS[level].includes(token.text)) {
      const op = token.text
      token = scan()
      const right = binary(level + 1)
      left =
        op === '||' || op === '&&'
          ? { $expr: 'logical', op, left, right }
          : { $expr: 'binary', op, left, right }
    }
    return left
  }

  const result = binary(0)
  if (token.kind !== 'end') throw unsupported(token.at)
  if (missing.size > 0)
    console.warn(
      `[tosijs-vm builder] The condition "${condition}" names ${[
        ...missing,
      ].join(', ')}, which its vars don't have. Add each, as { name: 'name' }.`
    )
  return result
}
