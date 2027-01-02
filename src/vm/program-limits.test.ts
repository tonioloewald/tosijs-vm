/**
 * How big a program may be (`program-limits.ts`): what is under each limit runs, and what is past it does not, by
 * every way a program comes in. The compiler writes nothing the VM refuses, and says so itself where it would.
 *
 * And in our own source no list a program can make long is spread into a call: an argument is a place on the
 * engine's stack. The last test reads the source for it.
 *
 * What it cannot see: whether a limit is the right one. 998 real programs are far under all of them.
 */
import { describe, it, expect } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { transpile } from '../ajs/core'
import { AgentVM } from './vm'
import { checkProgram } from './ast-version'
import { PACE_TAG, withinPace } from './pace-verdict.probe'
import { createProcedureStore } from './procedure-store'
import {
  admitProgram,
  MAX_ARGUMENTS,
  MAX_NAME,
  MAX_PROGRAM_CHARACTERS,
  MAX_PROGRAM_DEPTH,
  MAX_PROGRAM_PARTS,
} from './program-limits'

const vm = new AgentVM({}, { coreAtoms: 'all' })
const one = { $expr: 'literal', value: 1 }
const END = { op: 'return', value: { ok: one } }
const program = (more: object, ...steps: unknown[]): any => ({
  $ajs: 2,
  op: 'seq',
  steps: [...steps, END],
  ...more,
})
/** Keys of 200 characters, `n` in all. */
const longKeys = (n: number) =>
  Object.fromEntries(
    Array.from({ length: Math.ceil(n / 200) }, (_, i) => [
      String(i).padEnd(Math.min(200, n - 200 * i), 'x'),
      1,
    ])
  )
const keyed = (n: number) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => ['k' + i, 0]))
const deep = (levels: number): unknown => {
  let value: unknown = []
  for (let i = 1; i < levels; i++) value = [value]
  return value
}
const call = (n: number) => ({
  op: 'varSet',
  key: 'x',
  value: {
    $expr: 'methodCall',
    object: { $expr: 'ident', name: 'Math' },
    method: 'max',
    arguments: Array(n).fill(one),
  },
})
/** What is left for more. */
const PARTS = MAX_PROGRAM_PARTS - admitProgram(program({ more: [] }), 'here')

/** Each limit: a program that is as much as it allows, one that is more, and what is said. */
const LIMITS: Record<string, [allowed: any, refused: any, why: RegExp]> = {
  parts: [
    program({ more: Array(PARTS).fill(0) }),
    program({ more: Array(PARTS + 1).fill(0) }),
    /more than 50000 parts/,
  ],
  'parts, in one list that says it is long': [
    program({}),
    program({ more: new Array(4e9) }),
    /more than 50000 parts/,
  ],
  text: [
    program({ more: 'x'.repeat(MAX_PROGRAM_CHARACTERS - 100) }),
    program({ more: 'x'.repeat(MAX_PROGRAM_CHARACTERS) }),
    /more than 1048576 characters/,
  ],
  'text, in keys': [
    program({ more: longKeys(MAX_PROGRAM_CHARACTERS - 100) }),
    program({ more: longKeys(MAX_PROGRAM_CHARACTERS) }),
    /more than 1048576 characters/,
  ],
  depth: [
    program({ more: deep(MAX_PROGRAM_DEPTH - 1) }),
    program({ more: deep(MAX_PROGRAM_DEPTH) }),
    /more than 1000 levels deep/,
  ],
  arguments: [
    program({}, call(MAX_ARGUMENTS)),
    program({}, call(MAX_ARGUMENTS + 1)),
    /gives a call 33 arguments, and 32 is the most/,
  ],
}

describe('a program as big as it may be runs, and a bigger one does not', () => {
  for (const [limit, [allowed, refused, why]] of Object.entries(LIMITS)) {
    it(`${limit}: given to run`, async () => {
      expect((await vm.run(allowed, {})).result).toEqual({ ok: 1 })
      await expect(vm.run(refused, {})).rejects.toThrow(why)
    })
    if (limit.includes('says it is long')) continue
    it(`${limit}: started by another, stored, and compiled by a host`, async () => {
      for (const body of [
        'const r = agentRun({ agentId: given, input: {} }); return { ok: 1 }',
        'const r = storeProcedure({ ast: given }); return { ok: 1 }',
        "const r = runCode({ code: 'x', args: {} }); return { ok: 1 }",
      ]) {
        const { ast } = transpile(`function f({ given }) { ${body} }`)
        const over = async (given: any) =>
          (
            await vm.run(
              ast,
              { given },
              {
                fuel: 1e5,
                maxHeapBytes: 1 << 28,
                capabilities: {
                  code: { transpile: () => given },
                  procedures: createProcedureStore({ maxAstBytes: 1 << 22 }),
                } as any,
              }
            )
          ).error?.message
        expect([body, await over(allowed)]).toEqual([body, undefined])
        expect(await over(refused)).toMatch(why)
      }
    })
  }
})

it('one that holds itself is refused, and an accessor is refused and not run', async () => {
  const cyclic: any = { op: 'varSet', key: 'x' }
  cyclic.value = cyclic
  await expect(vm.run(program({}, cyclic), {})).rejects.toThrow(/holds itself/)
  let read = 0
  const step = {
    op: 'varSet',
    key: 'x',
    get value() {
      return ++read
    },
  }
  await expect(vm.run(program({}, step), {})).rejects.toThrow(/accessor/)
  expect(read).toBe(0)
})

it('nothing but a method is read from a prototype', async () => {
  let read = 0
  const list: unknown[] = []
  Object.defineProperty(list, 0, { enumerable: true, get: () => ++read })
  const inherited = program({}, { op: 'varSet', key: 'x', value: list })
  class Steps extends Array {}
  class Point {
    x = 1
    norm() {}
  }
  for (const each of [
    Object.create(inherited),
    program({ more: Object.create({ op: 'seq' }) }),
    program({ more: new Map() }),
    // whose parent has no parent, so it isn't the language's
    Object.create(Object.assign(Object.create(null), program({}))),
    Object.create(Object.create(null, { steps: { get: () => (read++, []) } }), {
      op: { value: 'seq', enumerable: true },
    }),
    program({ more: Object.setPrototypeOf([1], ['a']) }),
  ])
    await expect(vm.run(each, {})).rejects.toThrow(/inherits data/)
  expect(read).toBe(0)
  // made with no prototype, or in another realm
  const other = runInNewContext(`(${JSON.stringify(program({}))})`)
  for (const each of [
    Object.assign(Object.create(null), program({})),
    other,
    program({ more: new Date() }),
    program({ more: new Point() }),
    program({ more: Steps.from([1]) }),
  ])
    checkProgram(each)
})

it('a host can ask without running it', () => {
  checkProgram(program({}))
  for (const [, refused, why] of Object.values(LIMITS))
    expect(() => checkProgram(refused)).toThrow(why)
})

it('and is told what a run would be', async () => {
  const text = JSON.stringify(program({}))
  for (const bad of [
    null,
    undefined,
    5,
    {},
    [],
    text,
    { $ajs: 2, op: 'return' },
    { $ajs: 99, op: 'seq', steps: [] },
  ]) {
    expect(() => checkProgram(bad)).toThrow()
    await expect(vm.run(bad as any, {})).rejects.toThrow()
  }
})

describe(`one that is refused has paid for the look${PACE_TAG}`, () => {
  // 300 places that share a list of 300: refused, caught, and given again
  const CALLS: Record<string, string> = {
    agentRun: 'agentRun({ agentId: given, input: {} })',
    'agentRun, by a token': "agentRun({ agentId: 'proc_x', input: {} })",
    storeProcedure: 'storeProcedure({ ast: given })',
    runCode: "runCode({ code: 'x', args: {} })",
  }
  // (no program holds a date by then: it has crossed as text, which its copies pay for)
  for (const [name, call] of Object.entries(CALLS))
    for (const shape of ['lists', 'objects', 'dates'])
      if (name !== 'storeProcedure' || shape !== 'dates')
        it(`${name}, of ${shape}`, async () => {
          const part =
            shape === 'lists'
              ? Array(300).fill(0)
              : shape === 'dates'
              ? Array(150).fill(new Date(0))
              : keyed(300)
          const given = program({
            more: Array(shape === 'dates' ? 340 : 300).fill(part),
          })
          const { ast } = transpile(`function f({ given }) {
          let n = 0
          while (true) { try { const r = ${call} } catch (e) { n = n + 1 } }
          return { n }
        }`)
          let us = Infinity
          for (let i = 0; i < 3 && !withinPace(us, 100); i++) {
            const t = performance.now()
            const r = await vm.run(
              { ...ast, inputSchema: undefined } as any,
              { given },
              {
                fuel: 2_000,
                capabilities: {
                  code: { transpile: () => given },
                  procedures: { ...createProcedureStore(), get: () => given },
                } as any,
              }
            )
            expect(r.error?.message).toBe('Out of Fuel')
            us = Math.min(us, ((performance.now() - t) * 1000) / r.fuelUsed)
          }
          expect({ us, ok: withinPace(us, 100) }).toMatchObject({ ok: true })
        })
})

describe('a name a program writes', () => {
  const ident = (name: string) => ({ $expr: 'ident', name })
  const NAMES: Record<string, (name: string) => unknown[]> = {
    'varSet, then read': (name) => [
      { op: 'varSet', key: name, value: 1 },
      { op: 'varSet', key: 'x', value: ident(name) },
    ],
    constSet: (name) => [{ op: 'constSet', key: name, value: 1 }],
    "a step's result": (name) => [
      { op: 'split', str: 'a,b', sep: ',', result: name },
    ],
    "map's as": (name) => [
      { op: 'map', items: [1], as: name, steps: [], result: 'x' },
    ],
  }
  for (const [row, steps] of Object.entries(NAMES))
    it(`${row}: ${MAX_NAME} characters, and no more`, async () => {
      const at = async (n: number) =>
        (await vm.run(program({}, ...steps('n'.repeat(n))), {})).error?.message
      expect(await at(MAX_NAME)).toBeUndefined()
      expect(await at(MAX_NAME + 1)).toMatch(
        /513 characters long, and 512 is the most/
      )
    })
  it('a method: one too long is refused for its length, and not looked up', async () => {
    const at = async (method: string) =>
      (
        await vm.run(
          program(
            {},
            {
              op: 'varSet',
              key: 'x',
              value: {
                $expr: 'methodCall',
                object: { $expr: 'literal', value: 'a' },
                method,
                arguments: [],
              },
            }
          ),
          {}
        )
      ).error?.message
    expect(await at('n'.repeat(MAX_NAME + 1))).toMatch(
      /513 characters long, and 512 is the most/
    )
    expect(await at('n'.repeat(MAX_NAME))).not.toMatch(/characters long/)
  })
  it('a key is data, and may be longer if the run allows it', async () => {
    const key = 'https://example.com/' + 'k'.repeat(2000)
    const { ast } = transpile(
      'function f({ key }) { const o = {}\n o[key] = 1\n return { n: o[key] } }'
    )
    expect((await vm.run(ast, { key }, { maxKeyLength: 2100 })).result).toEqual(
      {
        n: 1,
      }
    )
  })
})

describe('the compiler', () => {
  const answers = async (body: string) => {
    const { ast } = transpile(`function f() { ${body} }`)
    const r = await vm.run(ast, {}, { fuel: 1e4 })
    expect(r.error?.message).toBeUndefined()
    expect(r.result).toEqual(new Function(body)())
  }
  const many = (n: number, item: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => item(i)).join(', ')
  // one call each, until a call took no more than 32 arguments
  for (const n of [30, 31, 32, 33, 64, 100]) {
    it(`{ ...a, … } of ${n}`, () =>
      answers(
        `const a = { k1: 'a', z: 1 }; return { o: { ${many(n, (i) =>
          i % 3 ? `k${i % 7}: ${i}` : '...a'
        )} } }`
      ))
    it(`[...a, …] of ${n}`, () =>
      answers(
        `const a = [7, 8]; return { l: [${many(n, (i) =>
          i % 3 ? String(i) : '...a'
        )}] }`
      ))
    it(`{ [a]: … } of ${n}`, () =>
      answers(
        `const a = 'k'; return { o: { ${many(n, (i) =>
          i % 3 ? `k${i % 7}: ${i}` : `[a + ${i}]: ${i}`
        )} } }`
      ))
  }
  const refused = (source: string) => {
    try {
      transpile(source)
    } catch (e: any) {
      return e as { message: string; line: number }
    }
    throw new Error('it was compiled')
  }
  it('says which call has too many arguments', () => {
    const values = many(33, String)
    for (const body of [
      `const x = Math.max(${values})`,
      `const x = []\n  x.push(${values})`,
    ]) {
      const { message, line } = refused(
        `function f() {\n  ${body}\n  return { x }\n}`
      )
      expect(message).toMatch(/at most 32 arguments, and this one has 33/)
      expect(line).toBe(body.includes('\n') ? 3 : 2)
    }
  })
  it('says which name is too long', () => {
    const at = (n: number) =>
      `function f() {\n  const ${'n'.repeat(n)} = 1\n  return {}\n}`
    transpile(at(500))
    const { message, line } = refused(at(501))
    expect(message).toMatch(/501 characters long, and 500 is the most/)
    expect(line).toBe(2)
  })
  it('compiles a chain of 900, and says what to do with a longer one', async () => {
    const sum = (n: number) =>
      `function f() { const x = 1\n return { n: ${Array(n)
        .fill('x')
        .join(' + ')} } }`
    const r = await vm.run(transpile(sum(900)).ast, {}, { fuel: 1e4 })
    expect(r.result).toEqual({ n: 900 })
    expect(refused(sum(1100)).message).toMatch(/A long chain of \+ or else if/)
  })
})

it('no list a program can make long is spread into a call in our source', () => {
  const BOUNDED: Record<string, string> = {
    'ajs/builders.ts: [name]': "a call's, as the source has it",
    'ajs/link.ts: itemOf': 'two names',
    'ajs/lower.ts: before.push': 'the few steps of one loop',
    'ajs/parse.ts: node': 'what one statement is made of',
    'vm/runtime.ts: Array.of': "a call's, at most 32",
    'vm/runtime.ts: String.fromCharCode':
      "a call's, the digits of a number, or 32,768 at a time",
    'vm/runtime.ts: String.fromCodePoint': "a call's, at most 32",
    'vm/runtime.ts: fn': "a call's, at most 32",
    'vm/runtime.ts: fn.apply': "a call's, at most 32",
  }
  const src = join(import.meta.dir, '..')
  const found = new Set<string>()
  const called = (node: ts.CallExpression | ts.NewExpression, tree: any) =>
    node.expression.getText(tree).replace('(receiver as any)', '')
  for (const file of readdirSync(src, { recursive: true }) as string[]) {
    if (!file.endsWith('.ts') || /\.(test|probe)\.ts$/.test(file)) continue
    const text = readFileSync(join(src, file), 'utf8')
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const look = (node: ts.Node): void => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        for (const each of node.arguments ?? [])
          if (ts.isSpreadElement(each))
            found.add(`${file}: ${called(node, tree)}`)
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'apply'
        )
          found.add(`${file}: ${called(node, tree)}`)
      }
      ts.forEachChild(node, look)
    }
    look(tree)
  }
  expect([...found].sort()).toEqual(Object.keys(BOUNDED).sort())
})
