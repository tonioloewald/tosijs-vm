/**
 * Every program tjs-lang's documentation shows (2026-12-27) still compiles, but for the few whose signature
 * gives an example where TypeScript has a type. Those are refused, saying what to write, and compile as
 * `scripts/example-types.ts` rewrites them.
 */
import { describe, it, expect } from 'bun:test'
import ts from 'typescript'
import { modernize } from '../../scripts/example-types'
import { patternBuilders } from '../pattern/index'
import { transpile } from './core'
import programs from './corpus/tjs-lang-docs.json'

describe('the documented programs', () => {
  it('apparatus: they are here', () =>
    expect(programs.length).toBeGreaterThan(180))

  const compiles = (source: string): string | undefined => {
    try {
      transpile(source, { builders: patternBuilders })
    } catch (e) {
      return (e as Error).message
    }
  }

  it('all but eleven compile as they are, and those say what to write', () => {
    const refused = programs.flatMap(({ source }) => compiles(source) ?? [])
    expect(refused.length).toBe(11)
    for (const message of refused)
      expect(message).toMatch(
        /as a type is that one value\. For any \w+, write \w+|A type stands after the whole pattern/
      )
  })

  it('all compile once their examples are types, and TypeScript reads them all', () => {
    for (const { from, source } of programs) {
      const now = compiles(source) ? modernize(source) : source
      expect([from, compiles(now)]).toEqual([from, undefined])
      const file: any = ts.createSourceFile('p.ts', now, ts.ScriptTarget.Latest)
      expect(file.parseDiagnostics).toEqual([])
    }
  })
})
