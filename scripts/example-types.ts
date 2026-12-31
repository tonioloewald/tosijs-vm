/**
 * Rewrites a program in tjs-lang's style, whose signature gives examples (`rate: 0.5`), to TypeScript's
 * types (`rate: number`). For moving to tosijs-vm: `bun scripts/example-types.ts <file>…` prints what it would
 * change in the programs a file holds as text, and `--write` changes them.
 */
import ts from 'typescript'
import { readFileSync, writeFileSync } from 'fs'
import { transpile } from '../src/ajs/core'
import { parse } from '../src/ajs/parse'
import { isNamePart, tokenize, type Token } from '../src/ajs/tokens'

/** Names tjs-lang had for a type, and TypeScript hasn't. */
const OLD_NAMES: Record<string, string> = {
  integer: 'int',
  float: 'number',
  unsigned: 'uint',
}

/** The type that a tree of `0.5`, `''` or `[{ a: 0 }]` is an example of. */
function typeOf(node: any): string {
  switch (node.type) {
    case 'Literal':
      if (node.value === null) return 'null'
      if (typeof node.value !== 'number') return typeof node.value
      return node.raw.includes('.') ? 'number' : 'int'
    case 'UnaryExpression':
      return node.operator === '+' ? 'uint' : typeOf(node.argument)
    case 'Identifier':
      return OLD_NAMES[node.name] ?? node.name
    case 'ArrayExpression': {
      const kinds = [...new Set(node.elements.map(typeOf))].join(' | ')
      return `${kinds.includes('|') ? `(${kinds})` : kinds || 'any'}[]`
    }
    case 'BinaryExpression':
    case 'LogicalExpression': {
      const members: any[] = []
      const add = (n: any) => {
        if (n.type === node.type && n.operator === node.operator)
          [n.left, n.right].forEach(add)
        else members.push(n)
      }
      add(node)
      // `'a' | 'b'` is a choice; `'' | undefined` is any string, or nothing
      const values = members.filter(
        (n) => n.type === 'Literal' && n.value !== null
      )
      const isChoice = node.operator === '|' && values.length > 1
      return members
        .map((n) =>
          isChoice && typeof n.value === 'string'
            ? `'${n.value}'`
            : isChoice && values.includes(n)
            ? n.raw
            : typeOf(n)
        )
        .join(' | ')
    }
    case 'ObjectExpression': {
      const absent = ' | undefined'
      const members = node.properties.map((p: any) => {
        const name =
          p.key.type === 'Identifier' ? p.key.name : JSON.stringify(p.key.value)
        const type = typeOf(p.value)
        return type.endsWith(absent)
          ? `${name}?: ${type.slice(0, -absent.length)}`
          : `${name}: ${type}`
      })
      return members.length ? `{ ${members.join('; ')} }` : 'object'
    }
  }
  return 'any'
}

/** `0.5`, `''`, `[{ a: 0 }]` or `string[]`, as a type. */
function typeOfExample(source: string): string {
  const text = source.trim()
  try {
    const [statement]: any[] = parse(`const v = (${text})`).ast.body
    return typeOf(statement.declarations[0].init)
  } catch {
    return text
  }
}

export function modernize(source: string): string {
  const { tokens, match } = tokenize(source)
  const edits: Array<[number, number, string]> = []
  const is = (i: number, s: string) =>
    tokens[i]?.text === s && tokens[i].kind !== 'string'
  /** From `i` to the first of `stops` outside brackets. */
  const until = (i: number, ...stops: string[]): number => {
    while (i < tokens.length - 1 && !stops.some((s) => is(i, s)))
      i = (match.get(i) && !is(i, '<') ? match.get(i)! : i) + 1
    return i
  }
  const between = (from: Token, to: Token) => source.slice(from.start, to.end)
  for (let i = 0; i < tokens.length; i++) {
    if (!is(i, 'function')) continue
    const open = until(i + 1, '(')
    const close = match.get(open)!
    let at = open + 1
    while (at < close) {
      const end = until(at, ',', ')')
      if (is(at, '{') && match.get(at)! + 1 === end) {
        // `{ a: 0, b = 1 }`
        const last = match.get(at)!
        const names: string[] = []
        const types: string[] = []
        let isOld = false
        for (let m = at + 1; m < last; ) {
          const stop = Math.min(until(m, ',', '}'), last)
          const name = tokens[m].text
          if (is(m + 1, ':')) {
            isOld = true
            names.push(name)
            types.push(
              `${name}: ${typeOfExample(
                between(tokens[m + 2], tokens[stop - 1])
              )}`
            )
          } else {
            names.push(between(tokens[m], tokens[stop - 1]))
            types.push(
              is(m + 1, '=')
                ? `${name}?: ${typeOfExample(
                    between(tokens[m + 2], tokens[stop - 1])
                  )}`
                : `${name}: any`
            )
          }
          m = stop + 1
        }
        if (isOld)
          edits.push([
            tokens[at].start,
            tokens[last].end,
            `{ ${names.join(', ')} }: { ${types.join('; ')} }`,
          ])
      } else if (is(at + 1, ':')) {
        const stop = until(at + 2, '=', ',', ')')
        edits.push([
          tokens[at + 2].start,
          tokens[stop - 1].end,
          typeOfExample(between(tokens[at + 2], tokens[stop - 1])),
        ])
      }
      at = end + 1
    }
    if (is(close + 1, ':')) {
      let stop = close + 2
      if (is(stop, '{') || is(stop, '[')) stop = match.get(stop)! + 1
      stop = until(stop, '{')
      edits.push([
        tokens[close + 2].start,
        tokens[stop - 1].end,
        typeOfExample(between(tokens[close + 2], tokens[stop - 1])),
      ])
    }
  }
  for (const [from, to, by] of edits.sort((a, b) => b[0] - a[0]))
    source = source.slice(0, from) + by + source.slice(to)
  return source
}

if (import.meta.main) {
  const write = process.argv.includes('--write')
  for (const file of process.argv.slice(2).filter((a) => !a.startsWith('--'))) {
    const whole = readFileSync(file, 'utf8')
    const edits: Array<[number, number, string]> = []
    const look = (n: ts.Node) => {
      if (
        (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) &&
        n.text.includes('function')
      ) {
        let next: string | undefined
        try {
          transpile(n.text)
        } catch {
          try {
            next = modernize(n.text)
            transpile(next)
          } catch {
            next = undefined
          }
        }
        if (next !== undefined && next !== n.text) {
          const quote = n.getText()[0]
          const said =
            quote === '`'
              ? '`' +
                next
                  .split('\\')
                  .join('\\\\')
                  .split('`')
                  .join('\\`')
                  .split('${')
                  .join('\\${') +
                '`'
              : JSON.stringify(next)
          edits.push([n.getStart(), n.getEnd(), said])
          console.log(
            `- ${n.text.split('{ return')[0].slice(0, 110)}\n+ ${next.slice(
              0,
              130
            )}`
          )
        }
      }
      ts.forEachChild(n, look)
    }
    look(ts.createSourceFile(file, whole, ts.ScriptTarget.Latest, true))
    let out = whole
    for (const [from, to, by] of edits.reverse())
      out = out.slice(0, from) + by + out.slice(to)
    if (write && edits.length) writeFileSync(file, out)
  }
}
