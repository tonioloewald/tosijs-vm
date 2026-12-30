/**
 * WHAT A PROGRAM SAYS IS WHAT JAVASCRIPT WOULD ANSWER.
 *
 * Random programs, in the part of JavaScript that AJS has, run in the VM and as plain JavaScript.
 * The two must give the same answer; or both fail; or the VM refuses, for a reason in REFUSALS. A
 * different answer is a bug however unlikely the program: `return undefined` that carried on, and a
 * `reduce` that dropped a returned `null`, each looked fine until someone wrote it.
 *
 * Programs are typed as they are made (a number is given where a number is read), so that most run to
 * the end: the apparatus row counts them. Undefined, NaN, -0 and gaps are told apart from null and 0.
 *
 * `ANSWERS_SEED=<n> ANSWERS_N=1 bun test src/vm/js-answers.test.ts` runs one again, and prints it.
 * It can't see what it doesn't write: dates, Sets, the VM's own atoms, or AJS's own `==`.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from '../ajs/core'
import { AgentVM, createChildScope, defineAtom } from './ast'

const N = Number(process.env.ANSWERS_N ?? 3000)
const SEED = Number(process.env.ANSWERS_SEED ?? 1)

/** Why the VM may refuse what JavaScript answers. Each is a rule AJS states, and none is common. */
const REFUSALS: Array<[RegExp, string]> = [
  [
    /argument \d+ must be (a|an) /,
    'a method takes the type it says: JavaScript converts, and has a guess for undefined',
  ],
  [
    /needs a string, number, boolean or null, not/,
    'an operator converts no object',
  ],
  [
    /is a statement in AJS, not part of an expression/,
    'a call with a callback stands alone (the generator names most, not all)',
  ],
  [
    /Identifier directly after number|Invalid number/,
    'a number written `7.a`: this program is no JavaScript either',
  ],
]

function rng(seed: number) {
  let a = (seed * 2654435761) >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n: number) => Math.floor(next() * n)
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]
  return { int, pick, chance: (p: number) => next() < p }
}

type Type = 'num' | 'str' | 'bool' | 'nums' | 'strs' | 'obj' | 'objs' | 'nil'
const TYPES: Type[] = ['num', 'str', 'bool', 'nums', 'strs', 'obj', 'objs']

function program(seed: number): string {
  const r = rng(seed)
  let names = 0
  /** what can be named here, and whether it can be assigned */
  let scope: Array<{ name: string; type: Type; let: boolean }> = []
  let helpers: Array<{ name: string; takes: Type; gives: Type }> = []
  let depth = 0
  /**
   * Lines to go before the one being written. AJS takes a call with a callback, and a helper's, only
   * as a statement of its own, so one inside an expression is named first. Null where no line can go.
   */
  let before: string[] | null = null
  const own = (type: Type, call: string): string => {
    const name = fresh('t')
    before!.push(`const ${name} = ${call}`)
    scope.push({ name, type, let: false })
    return name
  }
  /** `f`'s text, after the lines it needed. */
  const withLines = (f: () => string): string => {
    const saved = before
    const mine: string[] = []
    before = mine
    try {
      const line = f()
      return [...mine, line].join('\n')
    } finally {
      before = saved
    }
  }
  const noLines = <T>(f: () => T): T => {
    const saved = before
    before = null
    try {
      return f()
    } finally {
      before = saved
    }
  }
  const fresh = (p: string) => `${p}${names++}`
  const inScope = (type: Type) => scope.filter((v) => v.type === type)
  const within = <T>(f: () => T): T => {
    const saved = scope
    scope = [...scope]
    try {
      return f()
    } finally {
      scope = saved
    }
  }
  const list = (type: Type, most = 4) =>
    `[${Array.from({ length: r.int(most + 1) }, () => expr(type)).join(', ')}]`

  const literal = (type: Type): string => {
    switch (type) {
      case 'num':
        return r.pick([
          '0',
          '1',
          '2',
          '3',
          '7',
          '10',
          '-1',
          '0.5',
          '1.25',
          '100',
        ])
      case 'str':
        return r.pick([
          "''",
          "'a'",
          "'abc'",
          "'b,c'",
          "'Hello World'",
          "'12'",
          "' x '",
          "'é😀'",
        ])
      case 'bool':
        return r.pick(['true', 'false'])
      case 'nums':
        return r.pick([
          '[]',
          '[1, 2, 3]',
          '[3, 1, 2]',
          '[0]',
          '[5, 5, -1, 0.5]',
        ])
      case 'strs':
        return r.pick(['[]', "['a', 'b']", "['b', 'a', 'c', 'a']", "['']"])
      case 'obj':
        return r.pick([
          "{ a: 1, s: 'x' }",
          "{ a: 2, s: '' }",
          "{ a: 0, s: 'abc' }",
        ])
      case 'objs':
        return r.pick([
          "[{ a: 1, s: 'x' }, { a: 2, s: 'y' }]",
          "[{ a: 3, s: 'z' }]",
          '[]',
        ])
      case 'nil':
        return r.pick(['null', 'undefined'])
    }
  }
  /** A callback `(x) => …` or `(x) => { … }`, whose body gives `gives`. */
  const callback = (takes: Type, gives: Type, more: string[] = []): string =>
    within(() => {
      const x = fresh('x')
      scope.push({ name: x, type: takes, let: false })
      const params = [...more, x].join(', ')
      // `filter` and `find` take an expression only
      if (gives === 'bool' || r.chance(0.5))
        return `(${params}) => ${wrap(noLines(() => expr(gives)))}`
      return `(${params}) => {\n${block(1 + r.int(2), gives, 0.85)}\n}`
    })
  const wrap = (e: string) => (e.startsWith('{') ? `(${e})` : e)

  const makers: Record<Type, Array<() => string>> = {
    num: [
      () =>
        `(${expr('num')} ${r.pick(['+', '-', '*', '/', '%'])} ${expr('num')})`,
      () => `${expr('str')}.length`,
      () => `${expr(r.pick(['nums', 'strs']))}.length`,
      () => `${expr('obj')}.a`,
      () =>
        `Math.${r.pick([
          'floor',
          'ceil',
          'abs',
          'round',
          'trunc',
          'sign',
        ])}(${expr('num')})`,
      () => `Math.${r.pick(['max', 'min'])}(${expr('num')}, ${expr('num')})`,
      () =>
        `${expr('str')}.${r.pick(['indexOf', 'lastIndexOf'])}(${expr('str')})`,
      () => `${expr('nums')}.indexOf(${expr('num')})`,
      () => {
        const [of, first, a] = [expr('nums'), expr('num'), fresh('acc')]
        return within(() => {
          scope.push({ name: a, type: 'num', let: false })
          return `${of}.reduce(${callback('num', 'num', [a])}, ${first})`
        })
      },
      () => `(${expr('bool')} ? ${expr('num')} : ${expr('num')})`,
      () => `(${expr('nums')}[${r.int(3)}] ?? ${expr('num')})`,
      () => `Number.parseFloat(${expr('str')})`,
      () => `parseInt(${expr('str')}, 10)`,
      () => `(-${wrapNum(expr('num'))})`,
    ],
    str: [
      () => `(${expr('str')} + ${expr(r.pick(['str', 'num', 'bool', 'nil']))})`,
      () => `\`<\${${expr(r.pick(['str', 'num', 'bool', 'nil']))}}>\``,
      () =>
        `${expr('str')}.${r.pick([
          'toUpperCase',
          'toLowerCase',
          'trim',
          'trimStart',
          'trimEnd',
        ])}()`,
      () =>
        `${expr('str')}.${r.pick(['slice', 'substring'])}(${expr('num')}${
          r.chance(0.5) ? ', ' + expr('num') : ''
        })`,
      () =>
        `${expr('str')}.${r.pick(['padStart', 'padEnd'])}(${r.int(8)}, ${expr(
          'str'
        )})`,
      () =>
        `${expr('str')}.${r.pick(['replace', 'replaceAll'])}(${expr(
          'str'
        )}, ${expr('str')})`,
      () => `${expr('str')}.repeat(${r.int(4)})`,
      () => `${expr(r.pick(['strs', 'nums']))}.join(${expr('str')})`,
      () => `${expr('obj')}.s`,
      () => `JSON.stringify(${expr(r.pick(TYPES))})`,
      () => `typeof ${wrap(expr(r.pick([...TYPES, 'nil'] as Type[])))}`,
      () => `(${expr('strs')}[${r.int(3)}] ?? ${expr('str')})`,
      () => `${expr('str')}.charAt(${r.int(4)})`,
      () => `${wrapNum(expr('num'))}.toFixed(${r.int(4)})`,
    ],
    bool: [
      () =>
        `(${expr('num')} ${r.pick(['<', '>', '<=', '>=', '===', '!=='])} ${expr(
          'num'
        )})`,
      () =>
        `(${expr('str')} ${r.pick(['<', '>', '===', '!=='])} ${expr('str')})`,
      () => `!${wrap(expr('bool'))}`,
      () => `(${expr('bool')} ${r.pick(['&&', '||'])} ${expr('bool')})`,
      () =>
        `${expr('str')}.${r.pick([
          'includes',
          'startsWith',
          'endsWith',
        ])}(${expr('str')})`,
      () => `${expr('nums')}.includes(${expr('num')})`,
      () => `Array.isArray(${expr(r.pick(TYPES))})`,
      () => `Number.isInteger(${expr('num')})`,
      () => `Object.hasOwn(${expr('obj')}, ${expr('str')})`,
    ],
    nums: [
      () => list('num'),
      () => `${expr('nums')}.map(${callback('num', 'num')})`,
      () => `${expr('strs')}.map(${callback('str', 'num')})`,
      () => `${expr('nums')}.filter(${callback('num', 'bool')})`,
      () =>
        `${expr('nums')}.slice(${expr('num')}${
          r.chance(0.5) ? ', ' + expr('num') : ''
        })`,
      () => `[...${expr('nums')}, ${expr('num')}]`,
      () => `${expr('nums')}.concat(${expr('nums')})`,
      () => `${expr('nums')}.toReversed()`,
      () => `Object.values({ x: ${expr('num')}, y: ${expr('num')} })`,
      () => `[${expr('nums')}, ${expr('nums')}].flat()`,
      () => `Array.from({ length: ${r.int(4)} }).fill(${expr('num')})`,
    ],
    strs: [
      () => list('str'),
      () => `${expr('str')}.split(${expr('str')})`,
      () => `${expr('strs')}.map(${callback('str', 'str')})`,
      () => `${expr('nums')}.map(${callback('num', 'str')})`,
      () => `${expr('strs')}.filter(${callback('str', 'bool')})`,
      () => `Object.keys(${expr('obj')})`,
      () => `${expr('strs')}.toSorted()`,
      () => `[...${expr('strs')}, ${expr('str')}]`,
    ],
    obj: [
      () => `{ a: ${expr('num')}, s: ${expr('str')} }`,
      () => `{ ...${expr('obj')}, a: ${expr('num')} }`,
      () => `Object.assign({}, ${expr('obj')}, { s: ${expr('str')} })`,
      () => `Object.assign(${expr('obj')}, { a: ${expr('num')} })`,
      () =>
        `Object.fromEntries([['a', ${expr('num')}], ['s', ${expr('str')}]])`,
      () => {
        const name = own(
          'nil',
          `${expr('objs')}.find(${callback('obj', 'bool')})`
        )
        return `(${name} ?? ${expr('obj')})`
      },
      () => `JSON.parse(JSON.stringify(${expr('obj')}))`,
    ],
    objs: [
      () => list('obj', 3),
      () => `${expr('nums')}.map(${callback('num', 'obj')})`,
      () => `${expr('objs')}.filter(${callback('obj', 'bool')})`,
      () => `${expr('objs')}.map(${callback('obj', 'obj')})`,
    ],
    nil: [() => literal('nil')],
  }
  const wrapNum = (e: string) => (/^[-\d]/.test(e) ? `(${e})` : e)
  const expr = (type: Type): string => {
    const known = inScope(type)
    if (++depth > 4 || r.chance(0.35)) {
      depth--
      return known.length && r.chance(0.7) ? r.pick(known).name : literal(type)
    }
    const calls = before ? helpers.filter((h) => h.gives === type) : []
    let e: string
    if (calls.length && r.chance(0.2)) {
      const h = r.pick(calls)
      e = own(type, `${h.name}(${expr(h.takes)})`)
    } else {
      const makes = makers[type].filter(
        (m) => before || !/callback\(/.test(String(m))
      )
      const m = r.pick(makes)
      e = m()
      if (/callback\(/.test(String(m))) e = own(type, e)
    }
    depth--
    return e
  }

  /** `n` statements, and a return of `gives` with the chance given (else it ends without one). */
  function block(n: number, gives: Type | undefined, returns: number): string {
    return within(() => {
      const out = Array.from({ length: n }, () =>
        withLines(() => statement(gives))
      )
      if (gives && r.chance(returns))
        out.push(
          r.chance(0.06)
            ? `return ${r.pick(['undefined', 'null'])}`
            : withLines(() => `return ${expr(gives)}`)
        )
      return out.join('\n')
    })
  }
  function statement(gives: Type | undefined): string {
    if (depth > 3) return assign()
    depth++
    const s = r.pick([
      declare,
      declare,
      declare,
      assign,
      assign,
      () =>
        `if (${expr('bool')}) {\n${block(1 + r.int(2), gives, 0.25)}\n}${
          r.chance(0.5) ? ` else {\n${block(1 + r.int(2), gives, 0.2)}\n}` : ''
        }`,
      () => {
        const i = fresh('i')
        return `let ${i} = 0\nwhile (${i} < ${r.int(
          4
        )}) {\n${i} = ${i} + 1\n${block(1 + r.int(2), gives, 0.1)}\n}`
      },
      () => {
        const x = fresh('it')
        const of = expr('nums')
        return within(() => {
          scope.push({ name: x, type: 'num', let: false })
          // over a copy: a body that pushes to its own list never ends
          return `for (const ${x} of [...${of}]) {\n${block(
            1 + r.int(2),
            gives,
            0.1
          )}\n}`
        })
      },
      () => {
        const e = fresh('e')
        const fails = r.chance(0.5)
          ? `\n${r.pick(["Error('no')", 'const bad = JSON.parse("{")'])}`
          : ''
        const last = r.chance(0.4)
          ? ` finally {\n${block(1, undefined, 0)}\n}`
          : ''
        return `try {\n${block(
          1 + r.int(2),
          gives,
          0.2
        )}${fails}\n} catch (${e}) {\n${block(1, gives, 0.3)}\n}${last}`
      },
      () => {
        const l = inScope(r.pick(['nums', 'strs']))
        if (!l.length) return declare()
        const v = r.pick(l)
        const of: Type = v.type === 'nums' ? 'num' : 'str'
        return `${v.name}.${r.pick([
          () => `push(${expr(of)})`,
          () => 'pop()',
          () => 'shift()',
          () => `unshift(${expr(of)})`,
          () => 'reverse()',
          () => `splice(${r.int(3)}, ${r.int(3)})`,
          () => `fill(${expr(of)})`,
        ])()}`
      },
      () => {
        const o = inScope('obj')
        return o.length
          ? `Object.assign(${r.pick(o).name}, { a: ${expr('num')} })`
          : declare()
      },
    ])()
    depth--
    return s
  }
  function declare(): string {
    const type = r.pick(TYPES)
    const isLet = r.chance(0.6)
    // `result` is a name the VM once read by itself
    const name =
      r.chance(0.08) && !scope.some((v) => v.name === 'result')
        ? 'result'
        : fresh('v')
    const line = `${isLet ? 'let' : 'const'} ${name} = ${expr(type)}`
    scope.push({ name, type, let: isLet })
    return line
  }
  function assign(): string {
    const l = scope.filter((v) => v.let)
    if (!l.length) return declare()
    const v = r.pick(l)
    return `${v.name} = ${expr(v.type)}`
  }

  const functions: string[] = []
  for (let k = r.int(3); k > 0; k--) {
    const h = { name: fresh('h'), takes: r.pick(TYPES), gives: r.pick(TYPES) }
    const p = fresh('p')
    scope = [{ name: p, type: h.takes, let: true }]
    functions.push(
      `function ${h.name}(${p}) {\n${block(1 + r.int(3), h.gives, 0.95)}\n}`
    )
    helpers = [...helpers, h]
  }
  scope = []
  const lines = Array.from({ length: 2 + r.int(5) }, () =>
    withLines(() => statement(undefined))
  )
  const all = scope.map((v) => v.name).join(', ')
  return `${functions.join('\n')}\nfunction f() {\n${lines.join(
    '\n'
  )}\nreturn { all: [${all}] }\n}`
}

/** A value as text that tells undefined, null, NaN, -0 and a gap apart. */
function told(v: unknown): string {
  if (Object.is(v, -0)) return '-0'
  if (typeof v === 'string') return JSON.stringify(v)
  if (v === null || typeof v !== 'object') return String(v)
  if (Array.isArray(v))
    return `[${Array.from({ length: v.length }, (_, i) =>
      i in v ? told(v[i]) : 'gap'
    ).join(', ')}]`
  return `{${Object.keys(v)
    .map((k) => `${k}: ${told((v as any)[k])}`)
    .join(', ')}}`
}

async function compare(seed: number) {
  const source = program(seed)
  let js: string
  try {
    js = told(
      new Function('Error', `'use strict';${source}\nreturn f()`)(
        // AJS's `Error(…)` stops the program where it stands
        (message: string) => {
          throw new TypeError(message)
        }
      )
    )
  } catch {
    js = 'fails'
  }
  try {
    const r = await new AgentVM().run(transpile(source).ast, {}, { fuel: 1e5 })
    if (!r.error) return { source, js, vm: told(r.result), why: '' }
    return { source, js, vm: 'fails', why: r.error.message }
  } catch (e) {
    return { source, js, vm: 'fails', why: (e as Error).message }
  }
}

describe("a program's answer is JavaScript's", () => {
  it(`for ${N} random programs from ${SEED}`, async () => {
    let same = 0
    let refused = 0
    for (let seed = SEED; seed < SEED + N; seed++) {
      const { source, js, vm, why } = await compare(seed)
      if (process.env.ANSWERS_N === '1')
        console.log(source, '\n', js, '\n', vm, why)
      if (vm === js) same++
      else if (vm === 'fails' && REFUSALS.some(([r]) => r.test(why))) refused++
      else
        throw new Error(
          `ANSWERS_SEED=${seed}\n${source}\nJavaScript: ${js}\nthe VM: ${vm} ${why}`
        )
    }
    // apparatus: most programs run to the end, so the comparison compares something
    if (N >= 1000) {
      expect(same).toBeGreaterThan(N * 0.9)
      expect(refused).toBeLessThan(N * 0.05)
    }
  }, 60_000)

  it('apparatus: a value is told from its near twins', () => {
    expect(told([undefined, null, NaN, -0, 0, , 'a'])).toBe(
      '[undefined, null, NaN, -0, 0, gap, "a"]'
    )
  })
})

/**
 * What the comparison found, and what the first reviews did, each written out: a random program that
 * finds one again says little about which it is.
 */
describe('the answers that were wrong', () => {
  const rows: Record<
    string,
    [body: string, answer: unknown, helpers?: string]
  > = {
    'a returned undefined returns': [
      `const a = get({}, 'k')\n return { a }`,
      { a: undefined },
      `function get(o, k) { if (o) { return o[k] }\n return 'went on' }`,
    ],
    'a bare return gives undefined': [
      `const a = h()\n const b = [1].map((x) => { return })\n return { a, b }`,
      { a: undefined, b: [undefined] },
      `function h() { if (true) { return } }`,
    ],
    'and is what `finally` returned': [
      `const a = h()\n return { a }`,
      { a: undefined },
      `function h() { try { return 1 } finally { return undefined } }`,
    ],
    'and ends a loop': [
      `const a = h()\n return { a }`,
      { a: undefined },
      `function h() { while (true) { return undefined } }`,
    ],
    'a callback that returns nothing gives undefined, not an outer `result`': [
      `const result = 'outer'\n const a = [1, 2].map((x) => { if (x > 1) { return x } })\n return { a }`,
      { a: [undefined, 2] },
    ],
    'nor a `result` of its own': [
      `const a = [1].map((x) => { const result = x })\n const b = [1].map((result) => { const y = result })\n return { a, b }`,
      { a: [undefined], b: [undefined] },
    ],
    'reduce takes the null it is given': [
      `const a = [1, 2, 3].reduce((acc, x) => (x === 2 ? null : acc + x), 0)\n return { a }`,
      { a: 3 },
    ],
    'and may come to NaN': [
      `const a = [1].reduce((acc, x) => 0 / 0, 0)\n return { a }`,
      { a: NaN },
    ],
    'find gives undefined for none': [
      `const a = [1].find((x) => x > 5)\n return { a }`,
      { a: undefined },
    ],
    'Object.assign changes its first argument, and returns it': [
      `const o = { x: 1 }\n const p = Object.assign(o, { y: 2 }, { x: 3 })\n const l = Object.assign([1, 2], [9])\n return { o, p, same: o === p, l }`,
      { o: { x: 3, y: 2 }, p: { x: 3, y: 2 }, same: true, l: [9, 2] },
    ],
    'map visits the items there were when it began': [
      `const l = [1]\n const a = l.map((x) => { l.push(x)\n return x })\n return { a, l }`,
      { a: [1], l: [1, 1] },
    ],
    'and as many, whatever is taken off the list': [
      `const l = [1, 2, 3]\n const a = l.map((x) => { l.pop()\n return x })\n const m = [1, 2, 3]\n const f = m.find((x) => m.pop() === 9)\n return { n: a.length, a0: a[0], a2: a[2], l, m, f }`,
      { n: 3, a0: 1, a2: undefined, l: [1], m: [], f: undefined },
    ],
    'a chain stops at its `?.`': [
      `const o = null\n return { a: o?.b.c, b: o?.b.c.trim(), c: o?.[0].x }`,
      { a: undefined, b: undefined, c: undefined },
    ],
    'an example may have a field called type': [
      `return { a: Schema.isValid({ type: 'x', n: 1 }, Schema.fromExample({ type: 'invoice', n: 10 })) }`,
      { a: true },
    ],
    'a replacement left out is the text undefined': [
      `return { a: 'abc'.replace('a'), b: 'aa'.replaceAll('a'), c: 'abc'.replace() }`,
      { a: 'undefinedbc', b: 'undefinedundefined', c: 'abc' },
    ],
    'a year before 1000 has four digits': [
      `return { a: Date('0005-01-01T00:00:00Z').format('YYYY-MM-DD') }`,
      { a: '0005-01-01' },
    ],
  }
  for (const [name, [body, answer, helpers = '']] of Object.entries(rows))
    it(name, async () => {
      const { ast } = transpile(`${helpers}\nfunction main() { ${body} }`)
      const r = await new AgentVM().run(ast, {})
      expect(r.error).toBeUndefined()
      expect(told(r.result)).toBe(told(answer))
    })

  const refused: Record<string, [body: string, why: RegExp]> = {
    'a member of null': [
      `const o = null\n return { a: o.foo }`,
      /Cannot read 'foo' of null/,
    ],
    'or of a field that is not there': [
      `const o = {}\n return { a: o.user.name }`,
      /Cannot read 'name' of undefined/,
    ],
    'a call without the object it works on': [
      `return { a: Object.keys() }`,
      /keys\(\) needs an object or an array as argument 1/,
    ],
    'a multiple of nothing': [
      `return { a: Schema.isValid(42, { type: 'number', multipleOf: 0 }) }`,
      /not a number above 0/,
    ],
    'a date moved by NaN': [
      `return { a: Date(0).add({ years: 0 / 0 }) }`,
      /must be an object of numbers/,
    ],
    'an array given a name': [
      `return { a: Object.assign([], { x: 1 }) }`,
      /a property that is not an index: 'x'/,
    ],
  }
  for (const [name, [body, why]] of Object.entries(refused))
    it(`is refused: ${name}`, async () => {
      const { ast } = transpile(`function main() { ${body} }`)
      const r = await new AgentVM().run(ast, {})
      expect(String(r.error?.message)).toMatch(why)
    })

  it('an error a `return` makes can be caught', async () => {
    const { ast } = transpile(
      `function main() { try { return 42 } catch (e) { return { caught: e } } }`
    )
    const r = await new AgentVM().run(ast, {})
    expect(r.error).toBeUndefined()
    expect(String((r.result as any).caught)).toMatch(/must return an object/)
  })

  it("a host's atom that runs steps, and clears `output` between them, gets each answer", async () => {
    const answers = (own: boolean) =>
      defineAtom(
        'answers',
        { type: 'object', properties: { steps: {}, list: {} } },
        undefined,
        async ({ list }: any, ctx) => {
          const scope = own ? createChildScope(ctx) : ctx
          const out: unknown[] = []
          for (const v of list) {
            scope.output = undefined
            const value =
              v === null
                ? { $expr: 'ident', name: 'nothing' }
                : {
                    $expr: 'object',
                    properties: [
                      { key: 'v', value: { $expr: 'literal', value: v } },
                    ],
                  }
            const steps = [{ op: 'return', value }]
            await ctx.resolver('seq')!.exec({ op: 'seq', steps } as any, scope)
            out.push(scope.output?.v ?? 'none')
          }
          scope.output = undefined
          return out
        }
      )
    for (const own of [true, false])
      for (const list of [[1, null, 2, 3], [1, null], [null]]) {
        const vm = new AgentVM({ answers: answers(own) })
        const { ast } = transpile(
          `function main() { const r = answers({ list: ${JSON.stringify(
            list
          )} })\n return { r } }`,
          { atoms: vm.atoms as any }
        )
        const r = await vm.run(ast, {})
        expect(r.error).toBeUndefined()
        expect(r.result).toEqual({ r: list.map((v) => v ?? 'none') })
      }
  })
  it("a host's atom that sets `output` ends the program, as it did", async () => {
    const leave = defineAtom(
      'leave',
      { type: 'object', properties: {} },
      undefined,
      async (_: unknown, ctx) => void (ctx.output = { left: true })
    )
    const vm = new AgentVM({ leave })
    const { ast } = transpile(
      `function main() { if (true) { leave({}) }\n return { left: false } }`,
      { atoms: vm.atoms as any }
    )
    expect((await vm.run(ast, {})).result).toEqual({ left: true })
  })

  it('a stored `for...of` that adds to its own list goes on: version 1 wrote it as a plain `map`', async () => {
    // hand-built: the compiler marks a loop with `loop`, and this is from before it did
    const id = (name: string) => ({ $expr: 'ident', name })
    const lit = (value: unknown) => ({ $expr: 'literal', value })
    const program = (version: object, loop: object) => ({
      ...version,
      op: 'seq',
      steps: [
        {
          op: 'varSet',
          key: 'queue',
          value: { $expr: 'array', elements: [lit(1)] },
        },
        {
          op: 'map',
          items: id('queue'),
          as: 'x',
          ...loop,
          steps: [
            {
              op: 'if',
              condition: {
                $expr: 'binary',
                op: '<',
                left: id('x'),
                right: lit(4),
              },
              then: [
                {
                  op: 'push',
                  list: id('queue'),
                  item: {
                    $expr: 'binary',
                    op: '+',
                    left: id('x'),
                    right: lit(1),
                  },
                },
              ],
            },
          ],
        },
        {
          op: 'return',
          value: {
            $expr: 'object',
            properties: [{ key: 'queue', value: id('queue') }],
          },
        },
      ],
    })
    const queue = async (ast: any) =>
      (await new AgentVM({}, { coreAtoms: 'all' }).run(ast, {}, { fuel: 1000 }))
        .result
    expect(await queue(program({}, {}))).toEqual({ queue: [1, 2, 3, 4] })
    expect(await queue(program({ $ajs: 1 }, {}))).toEqual({
      queue: [1, 2, 3, 4],
    })
    // version 2 says which it is
    expect(await queue(program({ $ajs: 2 }, { loop: true }))).toEqual({
      queue: [1, 2, 3, 4],
    })
    expect(await queue(program({ $ajs: 2 }, {}))).toEqual({ queue: [1, 2] })
  })

  it('a Date the host passes in is a date', async () => {
    const { ast } = transpile(
      `function main({ d = null }) { return { a: Date(d).year } }`
    )
    const r = await new AgentVM().run(ast, { d: new Date(0) })
    expect(r.result).toEqual({ a: 1970 })
  })

  it('a dotted name reads what the program bound, and nothing under it', async () => {
    const read = (key: string) =>
      new AgentVM().run(
        {
          $ajs: 2,
          op: 'seq',
          steps: [
            { op: 'varSet', key: 'o', value: { k: 1 } },
            { op: 'varGet', key, result: 'a' },
            { op: 'return', value: { a: { $expr: 'ident', name: 'a' } } },
          ],
        } as any,
        {}
      )
    expect((await read('o.k')).result).toEqual({ a: 1 })
    // a name nobody bound is text, as `varGet` has it
    for (const key of ['toString.name', 'valueOf.length'])
      expect((await read(key)).result).toEqual({ a: key })
    expect((await read('o.toString.name')).error).toBeDefined()
  })

  it('a template reads an expression for its values', async () => {
    const r = await new AgentVM().run(
      {
        $ajs: 2,
        op: 'seq',
        steps: [
          { op: 'varSet', key: 'user', value: { name: 'Alice' } },
          {
            op: 'template',
            tmpl: 'Hi {{name}}',
            vars: { $expr: 'ident', name: 'user' },
            result: 'a',
          },
          { op: 'return', value: { a: { $expr: 'ident', name: 'a' } } },
        ],
      } as any,
      {}
    )
    expect(r.result).toEqual({ a: 'Hi Alice' })
  })

  it('code run by runCode is held to what it declares', async () => {
    const run = (n: unknown, body: string) =>
      new AgentVM({}, { coreAtoms: ['pure', 'runCode'] }).run(
        transpile(
          `function main({ n = null }) { const a = runCode({ code: 'x', args: { n } })\n return { a } }`,
          { coreAtoms: ['pure', 'runCode'] } as any
        ).ast,
        { n },
        {
          capabilities: {
            code: { transpile: () => transpile(body).ast },
          } as any,
        }
      )
    const typed = `function g(n: number): { ok: boolean } { return { ok: n } }`
    expect(String((await run('no', typed)).error?.message)).toMatch(
      /Input validation failed/
    )
    expect(String((await run(1, typed)).error?.message)).toMatch(
      /does not match the program's declared result/
    )
  })
})
