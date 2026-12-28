/**
 * `console.log` and `console.warn` reach a host that asked for them, and change nothing else;
 * `console.error` stops the program, wherever it runs (#4968).
 *
 * The docs promised all three, and all three did nothing. A host asks by granting the atoms and compiling
 * with them; otherwise a program that logs must still run. `console.error` stops because this is a strict
 * environment: a program that has said it failed does not go on to a result (owner, 2026-12-28).
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from './core'
import { AgentVM, defineAtom } from '../vm/ast'
import { s } from 'tosijs-schema'

const asking = new AgentVM(
  {},
  { coreAtoms: ['pure', 'consoleLog', 'consoleWarn'] }
)

const run = async (
  statement: string,
  vm: AgentVM<any> = asking,
  atoms = true
) => {
  const { ast } = transpile(
    `function f(o) {\n${statement}\nreturn { a: 1 }\n}`,
    atoms ? { atoms: vm.atoms as any } : {}
  )
  const r = await vm.run(ast, { o: { x: 1 } }, { trace: true })
  return {
    error: r.error?.message,
    result: r.result,
    warnings: r.warnings ?? [],
    traced: (r.trace ?? [])
      .filter((t) => t.op.startsWith('console.'))
      .map((t) => [t.op, (t.input as any).message]),
  }
}

describe('a VM with the console atoms', () => {
  const rows: Array<[string, unknown[], unknown[]]> = [
    [`console.log('a')`, [], [['console.log', 'a']]],
    [`console.info('a')`, [], [['console.log', 'a']]],
    [`console.warn('a')`, ['a'], [['console.warn', 'a']]],
    // a string that is a variable's name is still that string
    [`console.warn('o')`, ['o'], [['console.warn', 'o']]],
    [`console.warn(o.x + 1)`, ['2'], [['console.warn', 2]]],
    [`console.log('o is', o)`, [], [['console.log', ['o is', { x: 1 }]]]],
    [`o.x > 0 && console.warn('a')`, ['a'], [['console.warn', 'a']]],
    [`o.x > 1 && console.warn('a')`, [], []],
    [
      `const y = [1, 2].map((v) => { console.log(v); return v })`,
      [],
      [
        ['console.log', 1],
        ['console.log', 2],
      ],
    ],
  ]
  for (const [statement, warnings, traced] of rows)
    it(statement, async () => {
      expect(await run(statement)).toEqual({
        error: undefined,
        result: { a: 1 },
        warnings,
        traced,
      } as any)
    })
})

describe('nothing is reported, and the program runs', () => {
  const quiet = { error: undefined, result: { a: 1 }, warnings: [], traced: [] }
  for (const m of ['log', 'info', 'warn']) {
    it(`console.${m} in a VM without the atoms`, async () => {
      expect(await run(`console.${m}('a', o)`, new AgentVM())).toEqual(quiet)
    })
    it(`console.${m} compiled without saying which atoms the VM has`, async () => {
      expect(await run(`console.${m}('a', o)`, asking, false)).toEqual(quiet)
    })
  }
  it('no arguments', async () => {
    expect(await run('console.log()')).toEqual(quiet)
  })
  it("a host's own atom of that name that takes something else", async () => {
    const consoleWarn = defineAtom(
      'consoleWarn',
      s.object({ text: s.string }),
      undefined,
      async () => undefined,
      { docs: 'x', cost: 1 }
    )
    expect(
      await run(`console.warn('a')`, new AgentVM({ consoleWarn }))
    ).toEqual(quiet)
  })
})

describe('console.error stops the program', () => {
  const rows: Array<[string, string]> = [
    [`console.error('a')`, 'a'],
    [`console.error('a ' + o.x)`, 'a 1'],
    [`console.error('o')`, 'o'],
    [`console.error('Failed:', o)`, '["Failed:",{"x":1}]'],
    [`console.error({ x: o.x })`, '{"x":1}'],
    [`console.error()`, 'Error'],
    [`o.x > 0 && console.error('a')`, 'a'],
    [`const y = console.error('a')`, 'a'],
    [`const y = o.x > 0 ? console.error('a') : 1`, 'a'],
    [`const y = [1, console.error('a')]`, 'a'],
    [`const y = [1].map((v) => console.error('a'))`, 'a'],
    [`const y = [1].filter((v) => console.error('a'))`, 'a'],
    [`const y = [1].map((v) => { console.error(v); return v })`, '1'],
    [
      `try { console.error('a') } catch (e) { Error('caught ' + e) }`,
      'caught a',
    ],
    [`if (o.x > 0) { return console.error('a') }`, 'a'],
  ]
  for (const [statement, message] of rows)
    for (const [where, vm, atoms] of [
      ['a VM that asks', asking, true],
      ['a default VM', new AgentVM(), true],
      ['atoms not given', new AgentVM(), false],
    ] as const)
      it(`${statement}, ${where}`, async () => {
        expect((await run(statement, vm, atoms)).error).toBe(message)
      })

  it('and one that is not reached does not', async () => {
    expect((await run(`o.x > 1 && console.error('a')`)).result).toEqual({
      a: 1,
    })
  })
  it('a list spread into it is refused, or stops: never ignored', async () => {
    const refusedOr = await run(`console.error(...[1, 2])`).catch((e) => ({
      error: String(e.message),
    }))
    expect(refusedOr.error).toBeTruthy()
  })
  it('a program already compiled keeps its meaning', async () => {
    const old = {
      $ajs: 2,
      op: 'seq',
      steps: [
        {
          op: 'evaluate',
          value: {
            $expr: 'methodCall',
            object: { $expr: 'ident', name: 'console' },
            method: 'error',
            arguments: [{ $expr: 'literal', value: 'a' }],
          },
        },
        { op: 'return', value: { a: 1 } },
      ],
    }
    expect((await new AgentVM().run(old as any, {})).result).toEqual({ a: 1 })
  })
})
