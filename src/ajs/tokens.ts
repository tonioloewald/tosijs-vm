/**
 * Splits a program into tokens, in one pass, and pairs its brackets in the same pass.
 *
 * The parser never goes back to try another reading: what TypeScript finds by trying (is this `(` the start
 * of an arrow function, is this `<` a type argument) is looked up in `match`, so that the time a program
 * takes is in proportion to its length whatever it says.
 */

import { MAX_NAME } from '../vm/program-limits'
import { NAME_LATER_HEX, NAME_START_HEX } from './identifier-ranges'

export type TokenKind =
  | 'name' // keywords too: the parser knows where a word is one
  | 'number'
  | 'bigint'
  | 'string'
  | 'regex'
  /** text of a template, up to `${` or the closing backtick */
  | 'template'
  | 'punct'
  | 'end'

export interface Token {
  kind: TokenKind
  /** the name, the operator, or the source of anything else */
  text: string
  /** a number, a string, or a template's text with its escapes read */
  value?: unknown
  start: number
  end: number
  /** a line ends between the token before and this one */
  newline: boolean
  /** of a template: is this its first piece, and its last? */
  head?: boolean
  tail?: boolean
}

export interface Tokens {
  tokens: Token[]
  /** by index: where the bracket that a `(`, `[`, `{` or `<` opens is closed. No entry for a `<` that isn't one */
  match: Map<number, number>
}

/** Where, and what to say. The parser adds the file and the line. */
export class TokenError extends Error {
  constructor(message: string, readonly at: number) {
    super(message)
  }
}

const PUNCT = [
  '>>>=',
  '...',
  '===',
  '!==',
  '**=',
  '<<=',
  '>>=',
  '>>>',
  '&&=',
  '||=',
  '??=',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '?.',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '<<',
  '>>',
  '**',
]
/** by first character, the longest first */
const LONG = new Map<string, string[]>()
for (const p of PUNCT) LONG.set(p[0], [...(LONG.get(p[0]) ?? []), p])
const SINGLE = '{}()[];,<>+-*/%&|^!~?:=.@#'

const isDigit = (c: string) => c >= '0' && c <= '9'
const isHex = (c: string) =>
  isDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
/** Pairs `from to …` as a table, and a search in it. */
const table = (hex: string) =>
  Uint32Array.from(hex.split(' '), (n) => parseInt(n, 16))
const START = table(NAME_START_HEX)
const LATER = table(NAME_LATER_HEX)
function isIn(ranges: Uint32Array, code: number): boolean {
  let low = 0
  let high = ranges.length / 2 - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (code < ranges[middle * 2]) high = middle - 1
    else if (code > ranges[middle * 2 + 1]) low = middle + 1
    else return true
  }
  return false
}
export const isNameStart = (c: string): boolean =>
  (c >= 'a' && c <= 'z') ||
  (c >= 'A' && c <= 'Z') ||
  c === '_' ||
  c === '$' ||
  (c > '\x7f' && isIn(START, c.codePointAt(0)!))
export const isNamePart = (c: string): boolean =>
  isNameStart(c) ||
  isDigit(c) ||
  c === '\u200c' ||
  c === '\u200d' ||
  (c > '\x7f' && isIn(LATER, c.codePointAt(0)!))
const isLineEnd = (c: string) =>
  c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029'
/** May this text stand as a name, as `a.name` or `{ name: 1 }` takes one? Keywords may. */
export const isName = (text: string): boolean =>
  text !== '' && isNameStart([...text][0]) && [...text].every(isNamePart)

/** (JavaScript trims exactly what it takes for space, and a line's end was looked for first) */
const isSpace = (c: string) => c === ' ' || c.trim() === ''

/** After one of these a `/` begins a regular expression; after any other name it divides. */
const BEFORE_REGEX = new Set(
  'return typeof case do else in instanceof new void delete throw await of'.split(
    ' '
  )
)
/** What a type is written with, beside names, texts and numbers: anything else, and the `<` compares. */
const IN_TYPE = new Set([
  ...['(', ')', '[', ']', '{', '}', ',', ';', ':', '?', '|', '&', '.', '=>'],
  ...['-', '<', '>', '>>', '>>>', '...'],
])
const CLOSES: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

export function tokenize(source: string): Tokens {
  const tokens: Token[] = []
  const match = new Map<number, number>()
  /** Open brackets, by index. `${` is one, and its `}` goes on with the template. */
  const open: number[] = []
  /** Where a `<` that may open type arguments is; each belongs to the brackets around it. */
  let angles: Array<{ at: number; depth: number }> = []
  const length = source.length
  let i = 0
  let newline = false

  const charAt = (at: number): string => {
    const code = source.codePointAt(at)
    return code === undefined ? '' : String.fromCodePoint(code)
  }

  const push = (
    kind: TokenKind,
    start: number,
    end: number,
    more?: Partial<Token>
  ) => {
    const text = source.slice(start, end)
    tokens.push({ kind, text, start, end, newline, ...more })
    newline = false
    i = end
    if (
      angles.length &&
      (kind === 'template' ||
        kind === 'regex' ||
        kind === 'bigint' ||
        (kind === 'punct' && !IN_TYPE.has(text)))
    )
      angles = []
  }

  /** What an escape stands for, and where it ends. `at` is on the backslash. */
  const escape = (at: number): [string, number] => {
    const c = source[at + 1]
    if (c === undefined) throw new TokenError('Unterminated text', at)
    const simple: Record<string, string> = {
      n: '\n',
      t: '\t',
      r: '\r',
      b: '\b',
      f: '\f',
      v: '\v',
    }
    if (Object.hasOwn(simple, c)) return [simple[c], at + 2]
    if (c === '\r' && source[at + 2] === '\n') return ['', at + 3]
    if (isLineEnd(c)) return ['', at + 2]
    if (c === '0' && !isDigit(source[at + 2] ?? '')) return ['\0', at + 2]
    if (isDigit(c))
      throw new TokenError(`'\\${c}' is not an escape: write \\x or \\u`, at)
    const hex = (from: number, count: number): number => {
      const digits = source.slice(from, from + count)
      if (digits.length < count || ![...digits].every(isHex))
        throw new TokenError('Bad escape: hexadecimal digits expected', at)
      return parseInt(digits, 16)
    }
    if (c === 'x') return [String.fromCharCode(hex(at + 2, 2)), at + 4]
    if (c === 'u') {
      if (source[at + 2] !== '{')
        return [String.fromCharCode(hex(at + 2, 4)), at + 6]
      let end = at + 3
      // (any number of zeros is allowed, and the value is bounded as it is read)
      let code = 0
      while (isHex(source[end] ?? '')) {
        code = code * 16 + parseInt(source[end], 16)
        if (code > 0x10ffff)
          throw new TokenError('Bad escape: no such character', at)
        end++
      }
      if (source[end] !== '}' || end === at + 3)
        throw new TokenError('Bad escape: \\u{…} expected', at)
      return [String.fromCodePoint(code), end + 1]
    }
    const literal = charAt(at + 1)
    return [literal, at + 1 + literal.length]
  }

  const text = (start: number) => {
    const quote = source[start]
    let value = ''
    let at = start + 1
    let from = at
    for (;;) {
      const c = source[at]
      if (c === undefined || c === '\n' || c === '\r')
        throw new TokenError('Unterminated string constant', start)
      if (c === quote) break
      if (c === '\\') {
        const [said, end] = escape(at)
        value += source.slice(from, at) + said
        from = at = end
      } else at++
    }
    push('string', start, at + 1, { value: value + source.slice(from, at) })
  }

  /** A piece of a template. `from` is after the backtick, or after the `}` of what stood in it. */
  const template = (from: number, head: boolean) => {
    let value = ''
    let at = from
    let kept = from
    for (;;) {
      const c = source[at]
      if (c === undefined)
        throw new TokenError('Unterminated template', from - 1)
      if (c === '`' || (c === '$' && source[at + 1] === '{')) break
      if (c === '\\') {
        const [said, end] = escape(at)
        value += source.slice(kept, at) + said
        kept = at = end
      } else if (c === '\r') {
        // a template's line ends are all \n
        value += source.slice(kept, at) + '\n'
        at += source[at + 1] === '\n' ? 2 : 1
        kept = at
      } else at++
    }
    value += source.slice(kept, at)
    const tail = source[at] === '`'
    push('template', from, at, { value, head, tail })
    i = at + (tail ? 1 : 2)
    if (!tail) open.push(tokens.length - 1)
  }

  const number = (start: number) => {
    const digits = (at: number, ok: (c: string) => boolean): number => {
      const from = at
      while (ok(source[at] ?? '') || source[at] === '_') {
        if (source[at] === '_' && (at === from || !ok(source[at + 1] ?? '')))
          throw new TokenError('A number has a misplaced _', at)
        at++
      }
      return at
    }
    let end: number
    let big = false
    const base = { x: 16, o: 8, b: 2 }[
      source[start] === '0' ? (source[start + 1] ?? '').toLowerCase() : ''
    ]
    if (base) {
      const ok = (c: string) => isHex(c) && parseInt(c, 16) < base
      end = digits(start + 2, ok)
      if (end === start + 2) throw new TokenError('Invalid number', start)
      big = source[end] === 'n'
    } else {
      end = digits(start, isDigit)
      if (source[start] === '0' && end > start + 1)
        throw new TokenError("A number can't begin with 0", start)
      big = source[end] === 'n'
      if (!big) {
        if (source[end] === '.') end = digits(end + 1, isDigit)
        if (source[end] === 'e' || source[end] === 'E') {
          const sign = '+-'.includes(source[end + 1] || ' ') ? 2 : 1
          const last = digits(end + sign, isDigit)
          if (last === end + sign) throw new TokenError('Invalid number', start)
          end = last
        }
      }
    }
    const written = source.slice(start, end).split('_').join('')
    if (big) end++
    if (isNamePart(charAt(end)))
      throw new TokenError('Identifier directly after number', end)
    push(big ? 'bigint' : 'number', start, end, {
      value: big ? written : Number(written),
    })
  }

  const regex = (start: number) => {
    let at = start + 1
    let inClass = false
    for (; ; at++) {
      const c = source[at]
      if (c === undefined || isLineEnd(c))
        throw new TokenError('Unterminated regular expression', start)
      if (c === '\\') at++
      else if (c === '[') inClass = true
      else if (c === ']') inClass = false
      else if (c === '/' && !inClass) break
    }
    at++
    while (isNamePart(source[at] ?? '')) at++
    push('regex', start, at)
  }

  /** Does a value end at the last token, so that what follows is an operator? */
  const afterValue = (): boolean => {
    const last = tokens[tokens.length - 1]
    if (!last) return false
    if (last.kind === 'punct')
      return [')', ']', '}', '++', '--'].includes(last.text)
    if (last.kind === 'name') return !BEFORE_REGEX.has(last.text)
    return last.kind !== 'template' || !!last.tail
  }

  if (source.startsWith('#!')) while (i < length && !isLineEnd(source[i])) i++

  while (i < length) {
    const c = source[i]
    if (isLineEnd(c)) {
      newline = true
      i++
      continue
    }
    if (isSpace(c)) {
      i++
      continue
    }
    if (c === '/' && source[i + 1] === '/') {
      while (i < length && !isLineEnd(source[i])) i++
      continue
    }
    if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      if (end < 0) throw new TokenError('Unterminated comment', i)
      for (; i < end; i++) if (isLineEnd(source[i])) newline = true
      i = end + 2
      continue
    }
    if (isDigit(c) || (c === '.' && isDigit(source[i + 1] ?? ''))) {
      number(i)
      continue
    }
    if (c === '"' || c === "'") {
      text(i)
      continue
    }
    if (c === '`') {
      template(i + 1, true)
      continue
    }
    const letter = c > '\x7f' ? charAt(i) : c
    if (isNameStart(letter)) {
      let end = i + letter.length
      for (;;) {
        const next = source[end] > '\x7f' ? charAt(end) : source[end]
        if (!next || !isNamePart(next)) break
        end += next.length
      }
      // (a few characters are left for the number the compiler may put after one)
      if (end - i > MAX_NAME - 12)
        throw new TokenError(
          `This name is ${end - i} characters long, and ${
            MAX_NAME - 12
          } is the most`,
          i
        )
      push('name', i, end)
      continue
    }
    if (c === '/' && !afterValue()) {
      regex(i)
      continue
    }
    const long = LONG.get(c)?.find((p) => source.startsWith(p, i))
    // `a?.5:b` is a condition
    const punct =
      long === '?.' && isDigit(source[i + 2] ?? '')
        ? '?'
        : long ?? (SINGLE.includes(c) ? c : undefined)
    if (!punct)
      throw new TokenError(
        c === '\\'
          ? 'An escape in a name is not supported: write the letter'
          : `Unexpected character '${letter}'`,
        i
      )
    const index = tokens.length
    if (CLOSES[punct]) {
      const opener = open.pop()
      const from = opener === undefined ? undefined : tokens[opener]
      if (punct === '}' && from?.kind === 'template') {
        // the end of `${…}`
        angles = angles.filter((a) => a.depth <= open.length)
        const at = i + 1
        i = at
        match.set(opener!, index)
        template(at, false)
        continue
      }
      if (from?.kind !== 'punct' || from.text !== CLOSES[punct])
        throw new TokenError(`Unexpected '${punct}'`, i)
      match.set(opener!, index)
      push('punct', i, i + 1)
      while (angles.length && angles[angles.length - 1].depth > open.length)
        angles.pop()
      continue
    }
    if (punct === '(' || punct === '[' || punct === '{') open.push(index)
    push('punct', i, i + punct.length)
    if (punct === '<') angles.push({ at: index, depth: open.length })
    else if (punct === '>' || punct === '>>' || punct === '>>>') {
      // as many are closed as it has, or it is an operator
      const closed = angles.slice(-punct.length)
      if (
        closed.length === punct.length &&
        closed.every((each) => each.depth === open.length)
      ) {
        for (const { at } of closed) match.set(at, index)
        angles.length -= punct.length
      } else angles = []
    }
  }
  if (open.length) {
    const from = tokens[open[open.length - 1]]
    throw new TokenError(
      from.kind === 'template'
        ? 'Unterminated template'
        : `This '${from.text}' is never closed`,
      from.start
    )
  }
  push('end', length, length)
  return { tokens, match }
}
