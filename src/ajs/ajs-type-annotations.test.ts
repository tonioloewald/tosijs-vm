/**
 * Bare type names (`x: string`, `n: number`) are the types they name, on every path that compiles a
 * signature: what a model writes first. tjs-lang read a signature as EXAMPLES, and these as names for them.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from './core'
import { AgentVM } from '../vm/ast'

describe('a bare type name is a type — the path grokkability measures', () => {
  // These are the exact two spellings the grokkability harness used to rewrite before
  // measuring. If either regresses, the harness would have quietly papered over it again.
  const SPELLINGS: [string, string, unknown, unknown][] = [
    [
      'string',
      `function agent({ city }: { city: string }) { return { out: city } }`,
      'Oslo',
      4,
    ],
    [
      'number',
      `function agent({ n }: { n: number }) { return { out: n } }`,
      2.5,
      'x',
    ],
    [
      'boolean',
      `function agent({ b }: { b: boolean }) { return { out: b } }`,
      true,
      'yes',
    ],
  ]

  for (const [label, source, good, bad] of SPELLINGS) {
    it(`transpiles \`: ${label}\` without repair`, () => {
      expect(() => transpile(source)).not.toThrow()
    })
    // It only ever TRANSPILED: the member was read as a JavaScript rename (to a variable named
    // `string`), never imported, and read undefined (#4002 found it). It must RUN, checked.
    it(`\`: ${label}\` is a typed input that runs`, async () => {
      const { ast } = transpile(source)
      const key = Object.keys(transpile(source).signature.parameters)[0]!
      const vm = new AgentVM()
      expect((await vm.run(ast, { [key]: good }, { fuel: 50 })).result).toEqual(
        {
          out: good,
        }
      )
      expect(
        (await vm.run(ast, { [key]: bad }, { fuel: 50 })).error
      ).toBeDefined()
    })
  }
})
