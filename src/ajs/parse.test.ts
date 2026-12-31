/**
 * The parser reads a program as TypeScript reads it, or refuses it.
 *
 * The judge is TypeScript itself: it takes the types out of a program, acorn reads the JavaScript that is
 * left, and that tree must be ours. So a program we accept is one TypeScript accepts, and means the same.
 * The programs are the documented ones, a row for each form, and thousands made by exchanging, dropping and
 * repeating pieces of those.
 *
 * It can't see what a type MEANS (`types-of.test.ts`), or a form we refuse and shouldn't: a row states each
 * one we mean to accept.
 */
import { describe, it, expect } from 'bun:test'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import * as acorn from 'acorn'
import ts from 'typescript'
import { parse, MAX_DEPTH } from './parse'
import programs from './corpus/tjs-lang-docs.json'

/** The tree without places, and without what only one of the two writes. */
function bare(node: any): any {
  if (typeof node === 'bigint') return `${node}n`
  if (node instanceof RegExp) return null
  if (Array.isArray(node)) return node.map(bare)
  if (!node || typeof node !== 'object') return node
  const out: any = {}
  for (const key of Object.keys(node).sort()) {
    if (
      /^(start|end|loc|raw|typeAnnotation|returnType|parenthesized|typed)$/.test(
        key
      )
    )
      continue
    if (/^(optional)$/.test(key) && /Pattern|Identifier/.test(node.type))
      continue
    if (key === 'bigint' || key === 'directive' || key === 'attributes')
      continue
    if (key === 'value' && node.regex) continue
    if (key === 'expression' && typeof node.expression === 'boolean') continue
    out[key] = bare(node[key])
  }
  return out
}

/** The JavaScript TypeScript makes of it, as acorn reads it; or why TypeScript refuses it. */
function judged(source: string): { tree?: any; error?: string } {
  const { outputText, diagnostics } = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      verbatimModuleSyntax: true,
      removeComments: true,
    },
  })
  if (diagnostics?.length)
    return {
      error: ts.flattenDiagnosticMessageText(diagnostics[0].messageText, ' '),
    }
  try {
    const tree: any = acorn.parse(outputText, {
      ecmaVersion: 'latest',
      sourceType: 'module',
    })
    // TypeScript marks a program with nothing in it as a module
    tree.body = tree.body.filter(
      (n: any) =>
        n.type !== 'ExportNamedDeclaration' && n.type !== 'EmptyStatement'
    )
    return { tree: bare(tree) }
  } catch (e) {
    return { error: `acorn: ${(e as Error).message}` }
  }
}
const ours = (source: string) => {
  const { ast } = parse(source)
  const tree: any = ast
  tree.body = tree.body.filter((n: any) => n.type !== 'EmptyStatement')
  return bare(tree)
}

/** Forms we accept, each in a function. */
const ACCEPTED = `
let a = 1, b
const { a, b: c, ...rest } = o
const [a, , b = 2, ...c] = o
const { a: { b = 1 } = {}, 'x y': z, [k]: q } = o
let x: number = 1, y: string | null
const x: Array<Array<number>> = [[1]]
const f = (a: number, b?: string): number => a
const f = async (a) => a
const f = async a => a
const f = a => ({ a })
const f = ({ a }: { a: number }, [b]: number[]) => a
const x = c ? (a) : (b)
const x = c ? (a) : (b) => b
const x = c ? (a) => a : b
const x = c ? d ? (a) : (b) : (e)
const x = c ? ((a): number => a) : b
const x = [(a): number => a, (b)]
const m = new Map<string, number>()
const m = new Map<string, Array<number>>([[a, [1]]])
const x = f<string>(a)
const x = a < b
const x = a < b && c > d
const x = f(a < b, c > d)
const x = a < b, y = c >> (d)
const x = a?.b?.[c]?.(d).e
const x = (a?.b).c
const x = a?.5:1
const x = a! + b!.c![0]!
const x = a as number
const x = (a as any as string).length
const x = a as number < 5
const x = a + b as number
const x = -a as number
const x = [1, 2] as const
const x = { a } satisfies T1
const x = a ?? (b || c)
const x = (a && b) || c && !d
const x = (-a) ** b ** c
const x = a ** -b
const x = a - b - c * d % e
const x = a | b ^ c & d << 1 >>> 2
const x = typeof a === 'string'
const x = 'a' in o && o instanceof p
const x = \`a\${b + \`c\${d}\`}e\${{ a: 1 }.a}\\n\`
const x = \`\`
const x = 'it\\'s \\u{1F600} \\x41\\
b'
const x = [0x1F, 0b11, 0o17, 1_000.5e-3, .5, 5., 10n, 0]
const x = { a, b: 1, 'c d': 2, 3: 4, [e]: 5, ...f, g() { return 1 }, if: 1, get: 1, async: 2 }
const x = { get, set, async, type }
const x = { f(a: number): string { return a } }
const x = function (a) { return a }
const x = function g(a = 1, ...b: number[]) { return a }
const x = [, a, , ...b, ]
a.b = 1; a[0] += 2; a ||= b; a ??= b; a **= 2
a++; --b; a.b--
[a, b] = [b, a]
;({ a, b: [c.d], ...e } = o)
;({ a = 1 } = o)
if (a) b(); else if (c) { d() } else e()
if (a) if (b) c(); else d()
for (let i = 0, n = 1; i < n; i++) { a }
for (let i = ('a' in o); ; ) break
for (;;) { continue }
for (const a of b) c
for (const [k, v] of Object.entries(o)) c
for (a.b of c) d
for (const k in o) c
while (a) { b }
do a++; while (a < 5)
do { a } while (b) c
switch (a) { case 1: case (b): c; break; default: d; case f(e): }
switch (a) { case b ? (c) : d: e }
try { a } catch { b }
try { a } catch (e: unknown) { b } finally { c }
try { a } finally { c }
throw Error('x')
type A = string | { a: number, b?: A[] }
interface A { a: number; readonly b: string; f(x: number): void; [k: string]: unknown }
interface B extends C, D { a: 1 }
type F = (a: number) => string; const x = 1
type T = [a: number, b?: string, ...number[]]
type U = | 'a' | -1 | null
type X = readonly string[] & { a: (string | number)[] }
const type = 1; type
let of = 1; for (of of o) of
const as = 1; const x = as as number
return
{ a } { b }
a, b, c
a
(b)
a /* x
*/ b
var x = a / b / c
const x = (a, b)
const x = {}.a / 1
const x = a ? { b: 1 } : [c]
const x = a ? b : c ? d : e
let x = 1; x
var v = 1; var v = 2; { let v = 3 }
try { a } catch (e) { var e = 1 }
let s = 1; { let s = 2; { var w } } var w
function g() {} function g() {} var g
++x
const \\u5143 = 1
const 元 = 1, ñ = 2
`
  .trim()
  .split('\n')
  // a line that ends inside something belongs with the next
  .reduce<string[]>((rows, line) => {
    const last = rows[rows.length - 1]
    if (
      last !== undefined &&
      /(\\|\/\* x|^a|x = 1; x)$/.test(last) &&
      !/^a, b, c$/.test(last)
    )
      rows[rows.length - 1] += '\n' + line
    else rows.push(line)
    return rows
  }, [])
  .filter((row) => !row.includes('\\u5143'))

const inFunction = (body: string) => `function f(o) {\n${body}\n}`

describe('a program is read as TypeScript reads it', () => {
  for (const row of ACCEPTED)
    it(row, () => {
      const source = inFunction(row)
      const { tree, error } = judged(source)
      // apparatus: it is TypeScript
      expect(error).toBeUndefined()
      expect(ours(source)).toEqual(tree)
    })

  it('the documented programs, but for those TypeScript refuses', () => {
    let same = 0
    for (const { source } of programs) {
      const { tree, error } = judged(source)
      if (error) {
        expect(() => parse(source)).toThrow()
        continue
      }
      let read
      try {
        read = ours(source)
      } catch (e) {
        // `{ a: string }` renames `a` in TypeScript; an example is a type error of ours
        throw new Error(`${(e as Error).message}\n${source}`)
      }
      expect(read).toEqual(tree)
      same++
    }
    expect(same).toBeGreaterThan(180)
  })
})

describe('programs made of pieces of those', () => {
  const N = Number(process.env.PARSE_N ?? 4000)
  const SEED = Number(process.env.PARSE_SEED ?? 1)
  it(`${N} from ${SEED}: accepted only as TypeScript accepts them`, () => {
    let state = SEED * 2654435761
    const random = (n: number) => {
      state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) | 0
      return ((state ^ (state >>> 13)) >>> 0) % n
    }
    const pieces = [
      ...ACCEPTED,
      ...programs.map((each) => each.source).filter((x) => x.length < 600),
    ].map(
      (row) =>
        row.match(
          /\s+|[\w$]+|=>|\?\.|\?\?|&&|\|\||[=!]==?|\+\+|--|\*\*|\.\.\.|[^\w\s]/g
        )!
    )
    const all = pieces.flat().filter((x) => x.trim())
    const wrong: string[] = []
    let accepted = 0
    for (let i = 0; i < N; i++) {
      const made = [...pieces[random(pieces.length)]]
      for (let k = 1 + random(2); k > 0; k--) {
        const at = random(made.length)
        const what = random(4)
        if (what === 0) made.splice(at, 1)
        else if (what === 1) made.splice(at, 0, all[random(all.length)])
        else if (what === 2) made[at] = all[random(all.length)]
        else {
          const other = pieces[random(pieces.length)]
          const from = random(other.length)
          made.splice(at, 0, ...other.slice(from, from + 1 + random(6)))
        }
      }
      const source = inFunction(made.join(''))
      let read
      try {
        read = ours(source)
      } catch (e: any) {
        // a refusal is ours, with a place: nothing else is thrown
        if (!(e.line > 0)) wrong.push(`${e}: ${source}`)
        continue
      }
      accepted++
      const { tree, error } = judged(source)
      // (the compiler refuses every regular expression)
      if (/regular expression/i.test(error ?? '')) continue
      if (error || !Bun.deepEquals(read, tree))
        wrong.push(`${error ?? 'another tree'}: ${source}`)
    }
    expect(wrong.slice(0, 5)).toEqual([])
    expect(accepted).toBeGreaterThan(N / 10)
  }, 120_000)
})

// A name (`RegExp: 'RegExp is not available'`) or a message is not one: this looks for a literal and a call
it('the compiler holds no regular expression: it reads a character at a time', () => {
  const files = readdirSync(import.meta.dir).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('.test.ts')
  )
  expect(files.length).toBeGreaterThan(10)
  for (const file of files) {
    const path = join(import.meta.dir, file)
    const found: string[] = []
    const look = (n: ts.Node) => {
      if (
        n.kind === ts.SyntaxKind.RegularExpressionLiteral ||
        ((ts.isNewExpression(n) || ts.isCallExpression(n)) &&
          n.expression.getText() === 'RegExp')
      )
        found.push(n.getText())
      ts.forEachChild(n, look)
    }
    look(
      ts.createSourceFile(
        file,
        readFileSync(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true
      )
    )
    expect([file, found]).toEqual([file, []])
  }
})

describe('what it refuses', () => {
  const REFUSED: Array<[string, RegExp]> = [
    ['const { price: 40.0 } = o', /\(\{ price \}: \{ price: number \}\)/],
    ['class A {}', /Classes/],
    ['await f()', /no `await`/],
    ['const f = <T>(x: T) => x', /generic/i],
    ['type A<T> = T[]', /generic/i],
    ['enum A { b }', /union/],
    ['this.a', /'this'/],
    ['const x = { get a() { return 1 } }', /getter/],
    ['const x = a ?? b || c', /parentheses/],
    ['const x = -a ** b', /\(-x\)/],
    ['f`a`', /tagged/],
    ['const x = { a = 1 }', /Unexpected '='/],
    ['x: for (;;) {}', /label/],
    ['let x = 012', /begin with 0/],
    ['const x', /needs a value/],
    ['let x = 1; let x = 2', /declared already/],
    ['let x = 1; { var x }', /declared already/],
    ['{ var x } let x', /declared already/],
    ['let o = 1', /declared already/],
    ['try { a } catch (e) { let e = 1 }', /declared already/],
    ['{ function g() {} let g }', /declared already/],
    ['switch (a) { case 1: let x; case 2: let x }', /declared already/],
    ['const g = (a, a) => a', /declared already/],
    ['break', /outside a loop/],
    ['switch (a) { case 1: continue }', /outside a loop/],
    ['while (a) { const g = () => { break } }', /outside a loop/],
    ["const x = 'a", /Unterminated/],
    ['const x = [1', /Unexpected '}'|never closed/],
  ]
  for (const [row, says] of REFUSED)
    it(row, () => expect(() => parse(inFunction(row))).toThrow(says))

  it('says where', () => {
    try {
      parse('function f() {\n  const a = 1\n  a = = 2\n}')
      expect(true).toBe(false)
    } catch (e: any) {
      expect([e.line, e.column]).toEqual([3, 6])
    }
  })

  it('what is nested too deep, in every way there is, and not a long row', () => {
    const n = 5_000
    for (const deep of [
      ['(', '1', ')'],
      ['[', '1', ']'],
      ['{ a: ', '1', '}'],
      ['f(', '1', ')'],
      ['a[', '1', ']'],
      ['`${', '1', '}`'],
      ['!', 'a', ''],
      ['new ', 'A', ''],
      ['a ? ', '1', ' : 2'],
      ['a ? 1 : ', '2', ''],
      ['a = ', '1', ''],
      ['a ** ', '1', ''],
      ['() => ', '1', ''],
      ['function () { return ', '1', '}'],
    ])
      expect(() =>
        parse(
          inFunction(
            `const x = ${deep[0].repeat(n)}${deep[1]}${deep[2].repeat(n)}`
          )
        )
      ).toThrow(`more than ${MAX_DEPTH} deep`)
    for (const [open, inner, close] of [
      ['{', '', '}'],
      ['if (a) ', 'b', ''],
      ['while (a) ', 'b', ''],
    ])
      expect(() =>
        parse(inFunction(open.repeat(n) + inner + close.repeat(n)))
      ).toThrow(`more than ${MAX_DEPTH} deep`)
    for (const [open, close] of [
      ['(', ')'],
      ['{ a: ', '}'],
      ['Array<', '>'],
      ['(a: number) => ', ''],
    ])
      expect(() =>
        parse(inFunction(`let x: ${open.repeat(n)}string${close.repeat(n)}`))
      ).toThrow(`more than ${MAX_DEPTH} deep`)
    for (const row of [
      `const x = a${' + a'.repeat(n)}`,
      `const x = a${'.a'.repeat(n)}`,
      `const x = a${'()'.repeat(n)}`,
      `if (a) b; ${'else if (a) b; '.repeat(n)}`,
      'a;'.repeat(n),
      `let x: string${'[]'.repeat(n)}`,
    ])
      parse(inFunction(row))
  })

  it('the time it takes is in proportion to the program', () => {
    // each was more than that in a parser that tries a reading and goes back
    for (const piece of [
      'a<',
      'a<b,',
      '(a)?(b):',
      '(a,',
      'a?',
      '`${a}`+',
      '{a=1,',
      'f<a>(b),',
      '((',
      '[{',
      'a<b>c<',
      "'",
      '/*',
      'x as ',
    ]) {
      const time = (n: number) => {
        const source = inFunction('x = ' + piece.repeat(n))
        let ms = Infinity
        for (let i = 0; i < 5; i++) {
          const t = performance.now()
          try {
            parse(source)
          } catch {}
          ms = Math.min(ms, performance.now() - t)
        }
        return ms
      }
      expect([piece, time(40_000) < 40 * Math.max(time(4_000), 1)]).toEqual([
        piece,
        true,
      ])
    }
  }, 60_000)
})
