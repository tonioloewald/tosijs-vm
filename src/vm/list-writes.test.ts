/**
 * No list the VM holds has an empty slot: each item up to its length is there, and is `undefined` if nothing else.
 *
 * V8 may keep a list with many empty slots as a table, at up to 60 bytes an item where the VM counts 8, and turn the
 * one into the other at a write past its end, a `push` or a `concat`. Three reviews each found another way to it, for
 * a program to hold four times its limit or to stop the host for half a minute. With no such list there is no way.
 * `fillTo` in the runtime fills what a program's write passes over, and the membrane what a host's list leaves out.
 *
 * The rows are paced in both engines. What such a list holds is measured by `engine-bytes.test.ts`.
 */
import { describe, expect, it } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { transpile } from '../ajs/core'
import { AgentVM, defineAtom } from './ast'
import { PACE_TAG, withinPace } from './pace-verdict.probe'

const CEILING_US = 100
const LIST = `const x = []
  x[299999] = 0
  x.fill(1)
  let i = 0`
/** Each takes `n` turns over a list of 300,000. */
const ROWS: Record<string, string> = {
  'past the end, and back': `${LIST}
  while (i < n) { const end = x.length; x[end + 1100] = i; x[end + 2] = i; i++ }`,
  'many in one Object.assign': `${LIST}
  const far = {}
  while (i < n) { far[300000 + i * 2200 + 1100] = i; far[300000 + i * 2200 + 2] = i; i++ }
  Object.assign(x, far)`,
  'a push after each, onto a list that was given its length first': `const x = []
  x[299999] = 0
  x.fill(1, 0, 25000)
  let i = 0
  while (i < n) { x.push(i); x[299000 - i] = i; i++ }`,
  'an item at the end, a pop, and one inside': `const x = []
  x[393211] = 0
  x.fill(1, 0, 25000)
  let i = 0
  while (i < n) { x[x.length] = i; x.pop(); x[30000 + i] = 0; i++ }`,
  'a push, a pop, and one inside': `const x = []
  x[393211] = 0
  x.fill(1, 0, 25000)
  let i = 0
  while (i < n) { x.push(i); x.pop(); x[30000 + i] = 0; i++ }`,
  'one pop after another': `const x = []
  x[999999] = 0
  x.fill(1, 0, 70000)
  let i = 0
  while (i < n) { x.pop(); x.pop(); x.pop(); x.pop(); i++ }`,
  'an item at the end of a long list': `const x = []
  x[999999] = 0
  let i = 0
  while (i < n) { x[x.length] = i; i++ }`,
}
const programs = Object.fromEntries(
  Object.entries(ROWS).map(([row, body]) => [
    row,
    transpile(`function f(n: number) { ${body}\n return { n: x.length } }`).ast,
  ])
)
/** Microseconds a unit of fuel buys, for turns alone. Self-contained: `node` is sent its text. */
const MEASURE = `(async ({ AgentVM, programs }) => {
  const out = {}
  const vm = new AgentVM()
  for (const [row, ast] of Object.entries(programs)) {
    const at = async (n) => {
      const t = performance.now()
      const r = await vm.run(ast, { n }, { fuel: 1e6 })
      return { ms: performance.now() - t, fuel: r.fuelUsed, error: r.error?.message }
    }
    await at(5)
    // a pause of the machine is not a pace: the quickest of three readings counts
    let us = Infinity, error
    for (let i = 0; i < 3 && us >= ${CEILING_US}; i++) {
      const few = await at(5), more = await at(65)
      error = few.error ?? more.error
      us = Math.min(us, (Math.max(0, more.ms - few.ms) * 1000) / (more.fuel - few.fuel))
    }
    out[row] = { us, error }
  }
  return out
})`
function judge(read: Record<string, { us: number; error?: string }>) {
  expect(Object.keys(read)).toEqual(Object.keys(ROWS))
  if (process.env.LIST_PACE_STATS) console.log(read)
  expect(
    Object.entries(read).filter(
      ([, r]) => r.error || !withinPace(r.us, CEILING_US)
    )
  ).toEqual([])
}

describe(`a write past a list's end keeps to the pace of fuel${PACE_TAG}`, () => {
  it('on Bun', async () => {
    judge(await new Function(`return ${MEASURE}`)()({ AgentVM, programs }))
  }, 120_000)
  const dist = join(import.meta.dir, '../../dist/ast.js')
  it.skipIf(!existsSync(dist) && !process.env.CI)(
    'in a real node, against dist/',
    async () => {
      const proc = Bun.spawn(['node', '--input-type=module', '-'], {
        stdin: new Blob([
          `const { AgentVM } = await import(${JSON.stringify(dist)})
          console.log(JSON.stringify(await ${MEASURE}({ AgentVM, programs: ${JSON.stringify(
            programs
          )} })))`,
        ]),
        stdout: 'pipe',
        stderr: 'inherit',
      })
      judge(JSON.parse(await new Response(proc.stdout).text()))
    },
    120_000
  )
})

/** What a program makes, seen by the host as the VM holds it: `look` gets the list, before it crosses out. */
async function held(body: string, args: object = { given: [] }) {
  const look = defineAtom(
    'look',
    { type: 'object', properties: {} } as any,
    { type: 'object', properties: {} } as any,
    async () => ({ 2: 'from an atom', length: 3 }),
    { docs: 'a host atom' }
  )
  const { ast } = transpile(`function f({ given }) { ${body} }`)
  return new AgentVM({ look }).run(ast, args)
}
const keysOf = (v: unknown[]) => Object.keys(v).length

describe('a list has every item up to its length', () => {
  const sparse = (n: number) => {
    const list: unknown[] = []
    list[n] = { a: 1 }
    return list
  }
  for (const [row, body] of Object.entries({
    'written by index': 'const x = [1]\n x[9] = 2\n const y = x',
    'written far away': 'const x = [1]\n x[5000] = 2\n const y = x',
    'by Object.assign': "const y = Object.assign([], { '7': 1, '3': 2 })",
    'by Object.assign, far away':
      "const y = Object.assign([1], { '7000': 1, '3': 2 })",
    "a host's": 'const y = given',
    "a host's, copied": 'const y = given.slice(1)',
    "a host's, assigned": 'const y = Object.assign([], given)',
    'an empty place in a literal': 'const y = [1, , 3, ,]',
  }))
    for (const n of [5, 4000])
      it(`${row} (${n})`, async () => {
        // the number of names is taken inside too, where no membrane has filled it
        const r = await held(
          `${body}\n return { y, n: Object.keys(y).length }`,
          { given: sparse(n) }
        )
        expect(r.error).toBeUndefined()
        const { y, n: inside } = r.result as any
        expect(y.length).toBeGreaterThan(2)
        expect([inside, keysOf(y)]).toEqual([y.length, y.length])
      })
  it('with what JavaScript has in the places that were written', async () => {
    const body = `const x = [1, 2]
      x[2000] = 3
      Object.assign(x, { 5: 4 }, { 3000: 5 }, x)
      x[0] = 9
      return { n: x.length, x: x.filter((v) => v), at: x.indexOf(5), gap: x[1000] === undefined }`
    const r = await held(body)
    expect(r.error?.message).toBeUndefined()
    expect(r.result).toEqual(new Function(body)())
  })
})
it('a list that has no room for it is left as it was', async () => {
  const { ast } = transpile(`function f() {
    const x = [1]
    try { x[900000] = 1 } catch (e) {}
    return { n: x.length }
  }`)
  const { result, error } = await new AgentVM().run(
    ast,
    {},
    { maxHeapBytes: 1e6 }
  )
  expect(result?.n ?? error?.message).not.toBe(900_001)
})

/**
 * A program can come as an object and not as JSON, from a worker or a browser's database, and its own lists can then
 * have gaps. The compiler writes none, so these are built by hand. Each makes `x`, for a program of either version.
 */
describe("a gap in a program's own lists is filled as well, or refused in a call", () => {
  const gaps = (...items: unknown[]) => {
    const list: unknown[] = []
    items.forEach((x, i) => (list[i * 2 + 1] = x))
    return list
  }
  const num = (value: unknown) => ({ $expr: 'literal', value })
  const array = (elements: unknown[]) => ({ $expr: 'array', elements })
  const call = (object: unknown, method: string, args: unknown[]) => ({
    $expr: 'methodCall',
    object,
    method,
    arguments: args,
  })
  const set = (value: unknown) => [{ op: 'varSet', key: 'x', value }]
  const changed = (method: string, args: unknown[]) => [
    ...set(array([num(1), num(2)])),
    {
      op: 'varSet',
      key: 'y',
      value: call({ $expr: 'ident', name: 'x' }, method, args),
    },
  ]
  const ROWS: Record<string, unknown[]> = {
    'an array node': set(array(gaps(num(1), num(2)))),
    'one inside another': set(array([array(gaps(num(1))), num(1)])),
    'a literal': set(num(gaps(1, 2))),
    'a plain list': set(gaps(1, 2)),
    'what concat is given': set(
      call(array([num(1)]), 'concat', gaps(num(1), array(gaps(num(2)))))
    ),
    'what toSpliced is given': set(
      call(array([num(1)]), 'toSpliced', gaps(num(0), num(0), num(1)))
    ),
    'what push is given': changed('push', gaps(num(1))),
    'what unshift is given': changed('unshift', gaps(num(1))),
    'the version 1 push': [
      ...set(gaps(1)),
      { op: 'push', list: 'x', item: gaps(num(1)) },
    ],
  }
  const ident = { $expr: 'ident', name: 'x' }
  const names = (of: unknown) => ({
    $expr: 'member',
    object: {
      $expr: 'methodCall',
      object: { $expr: 'ident', name: 'Object' },
      method: 'keys',
      arguments: [of],
    },
    property: 'length',
  })
  const END = [
    { op: 'varSet', key: 'names', value: names(ident) },
    {
      op: 'varSet',
      key: 'inner',
      value: {
        $expr: 'conditional',
        test: call({ $expr: 'ident', name: 'Array' }, 'isArray', [
          { $expr: 'member', object: ident, property: '0' },
        ]),
        consequent: names({ $expr: 'member', object: ident, property: '0' }),
        alternate: num(2),
      },
    },
    {
      op: 'varSet',
      key: 'size',
      value: { $expr: 'member', object: ident, property: 'length' },
    },
    {
      op: 'return',
      schema: {
        type: 'object',
        properties: { names: {}, size: {}, inner: {} },
      },
    },
  ]
  for (const version of [1, 2])
    for (const [row, steps] of Object.entries(ROWS)) {
      // (version 2 refuses a list as a literal)
      if (version === 2 && row === 'a literal') continue
      it(`${row}, in version ${version}`, async () => {
        const ast = { $ajs: version, op: 'seq', steps: [...steps, ...END] }
        const r = await new AgentVM({}, { coreAtoms: 'all' }).run(
          ast as any,
          {}
        )
        // (a call has no gaps to fill: nothing has charged for how long its list says it is)
        if (/what \w+ is given/.test(row)) {
          expect(r.error?.message).toMatch(/list of arguments.* has a gap/)
          return
        }
        expect(r.error?.message).toBeUndefined()
        const { names, size, inner } = r.result as any
        expect(size).toBeGreaterThan(1)
        expect({ names, inner }).toEqual({ names: size, inner: 2 })
      })
    }
})

/**
 * What can make a list with a gap, or hand one on: `map` keeps the gaps of what it reads, and a length, `new Array`
 * and `delete` make them. One of these was missed by reading. Each in the VM is here, with why no list a program can
 * reach gets one by it; a new one fails until it is. `ownItems` is the `map` for a program's own lists.
 */
describe('every place that could make a gap says why it does not', () => {
  const OURS = "a list the VM's own code made, with no gap"
  const NAMES = 'names, from Object.keys or a table in this source'
  const FULL = "a program's list, which has none"
  const ALLOWED: Record<string, string> = {
    'admission.ts › unknownOption › map': NAMES,
    'atom-capabilities.ts › atomsOfCapability › map': NAMES,
    'held-bytes.ts › add › ends.length =': "numbers of the VM's own, cut short",
    'own-keys.ts › copyData › new Array':
      "a trace's copy, made for the host when the run is over",
    'runtime.ts › GUEST_SCHEMA › map': NAMES,
    'runtime.ts › admitHeaders › map':
      'texts, after a filter, which drops gaps',
    'runtime.ts › admitIoInputSchema › map':
      "a host's schema, when it defines an atom",
    'runtime.ts › bindAll › delete': 'a name of a scope',
    'runtime.ts › callItems › map': 'a list that was seen to have none',
    'runtime.ts › clear › this.length =': 'emptied',
    'runtime.ts › defineAtom › holding.length =': 'emptied',
    'runtime.ts › digestHex › map': OURS,
    'runtime.ts › evaluateSum › map': OURS,
    'runtime.ts › fillTo › list.length =': 'filled by the next line',
    'runtime.ts › has › map': NAMES,
    'runtime.ts › ipv6Groups › map (2)': OURS,
    'runtime.ts › ipv6Groups › new Array': 'filled as it is made',
    'runtime.ts › namedBytes › map': NAMES,
    'runtime.ts › readArrayData › copy.length =':
      'the loop below it writes every item, undefined for a gap',
    'runtime.ts › setStateVar › delete': 'a name of a scope',
    'runtime.ts › uuid › map': OURS,
    'runtime.ts › vmSchemaMethod › map': FULL,
    'runtime.ts › written › map': NAMES,
    'schema-check.ts › EMOJI_RANGES › map': 'a table in this source',
    'schema-check.ts › stripToSchema › delete (2)': 'a name of an object',
    'schema-check.ts › stripToSchema › map (3)': FULL,
    'schema-kit.ts › union › map': OURS,
    'vm.ts › getTools › map': NAMES,
    'vm.ts › run › map': "the trace's events",
  }
  const sitesIn = (file: string, text: string) => {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    /** How many of each, as a second one in a function needs a reason as well. */
    const found = new Map<string, number>()
    const within = (node: ts.Node): string => {
      for (let n = node.parent; n; n = n.parent)
        if (
          (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) &&
          n.name
        )
          return n.name.getText()
        else if (
          ts.isVariableDeclaration(n) &&
          n.parent.parent.parent === source
        )
          return n.name.getText()
      return '<module>'
    }
    const assigns = (kind: ts.SyntaxKind) =>
      kind >= ts.SyntaxKind.FirstAssignment &&
      kind <= ts.SyntaxKind.LastAssignment
    const isLength = (n: ts.Node) =>
      ts.isPropertyAccessExpression(n) && n.name.text === 'length'
    const visit = (n: ts.Node) => {
      let what: string | undefined
      if (
        ts.isPropertyAccessExpression(n) &&
        n.name.text === 'map' &&
        // (of a list written there)
        !ts.isArrayLiteralExpression(n.expression)
      )
        what = 'map'
      else if (
        ts.isBinaryExpression(n) &&
        assigns(n.operatorToken.kind) &&
        isLength(n.left)
      )
        what = `${n.left.getText()} =`
      else if (
        (ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) &&
        isLength(n.operand) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken ||
          n.operator === ts.SyntaxKind.MinusMinusToken)
      )
        what = `${n.operand.getText()} =`
      else if (ts.isDeleteExpression(n)) what = 'delete'
      else if (
        (ts.isNewExpression(n) || ts.isCallExpression(n)) &&
        n.expression.getText() === 'Array'
      )
        what = 'new Array'
      if (what) {
        const site = `${file} › ${within(n)} › ${what}`
        found.set(site, (found.get(site) ?? 0) + 1)
      }
      ts.forEachChild(n, visit)
    }
    visit(source)
    return [...found].map(([site, n]) => (n > 1 ? `${site} (${n})` : site))
  }
  const found = readdirSync(import.meta.dir)
    .filter((f) => f.endsWith('.ts') && !/\.(test|probe)\.ts$/.test(f))
    .flatMap((f) => sitesIn(f, readFileSync(join(import.meta.dir, f), 'utf8')))
  it('each is listed', () => {
    expect(found.filter((site) => !(site in ALLOWED))).toEqual([])
  })
  it('no stale entry', () => {
    expect(
      Object.keys(ALLOWED).filter((site) => !found.includes(site))
    ).toEqual([])
  })
  it('apparatus: each kind is seen', () => {
    const text = `function f(a) {
      a.b.map((x) => x); a.length = 3; a.length++; a.length += 1; delete a[0]
      new Array(3); Array(3); [1].map(String); a.length === 3 }`
    expect(sitesIn('x.ts', text)).toEqual([
      'x.ts › f › map',
      'x.ts › f › a.length = (3)',
      'x.ts › f › delete',
      'x.ts › f › new Array (2)',
    ])
  })
})
