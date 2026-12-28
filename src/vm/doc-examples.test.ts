/**
 * THE EXAMPLES IN THE VM'S OWN DOCUMENTATION COMPILE (#3839).
 *
 * The `/*#` comments in `runtime.ts` are where an author looks up an atom. Three of their examples
 * were programs AJS refuses: `llmPredict` called with positional arguments, `memoize` given a
 * function, and a `try` round `fetch`. Every example is compiled here, with the names it reads and
 * does not declare as its inputs. One that isn't AJS is listed with what it is; a builder's is built.
 *
 * It can't see whether an example DOES what the text says, or a capability it forgets to mention.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { transpile } from '../ajs/core'
import { AgentVM } from './ast'

const text = readFileSync(join(import.meta.dir, 'runtime.ts'), 'utf8')

const examples = [...text.matchAll(/\/\*#\n([\s\S]*?)\*\//g)].flatMap((doc) =>
  [...doc[1].matchAll(/```(\w*)\n([\s\S]*?)```/g)].map((fence, i) => ({
    name: `${/^## (.*)$/m.exec(doc[1])?.[1]} (${i + 1})`,
    language: fence[1],
    code: fence[2],
  }))
)

/** Written with the builder, or by the host. */
const NOT_AJS: Record<string, 'builder' | 'host'> = {
  'memoize (1)': 'builder',
  'cache (1)': 'builder',
  'console.log / console.warn / console.error (2)': 'host',
}

/** Compiles `code`, taking each name it reads and does not declare as an input. */
function compile(code: string) {
  const inputs: string[] = []
  for (;;) {
    const source = /^\s*function /m.test(code)
      ? code
      : `function example({ ${inputs.join(', ')} }) {\n${code}\n}`
    try {
      return transpile(source).ast
    } catch (e: any) {
      const missing = /^'(\w+)' is not defined/.exec(e.message)?.[1]
      if (!missing || inputs.includes(missing)) throw e
      inputs.push(missing)
    }
  }
}

describe('the examples in runtime.ts', () => {
  it('are found, and every exception is one of them', () => {
    expect(examples.length).toBeGreaterThan(15)
    const names = examples.map((e) => e.name)
    expect(new Set(names).size).toBe(names.length)
    expect(Object.keys(NOT_AJS).filter((n) => !names.includes(n))).toEqual([])
    expect([...new Set(examples.map((e) => e.language))]).toEqual([
      'javascript',
    ])
  })

  for (const { name, code } of examples)
    if (NOT_AJS[name] === undefined)
      it(`${name} compiles`, () => {
        expect(compile(code)).toBeDefined()
      })
    else if (NOT_AJS[name] === 'builder')
      it(`${name} builds`, () => {
        const vm = new AgentVM({}, { coreAtoms: 'all' })
        const build = new Function(
          'vm',
          'city',
          code.replace(/^vm\./m, 'return vm.')
        )
        expect(build(vm, 'Oulu').toJSON().steps.length).toBe(1)
      })
})
