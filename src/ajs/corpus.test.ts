/**
 * Every program tjs-lang's documentation shows (2026-12-27) still compiles, and TypeScript reads
 * all but a known few of them as TypeScript.
 *
 * The corpus is what the TypeScript-syntax parser will be held to: a program people were taught
 * to write either keeps working, or is refused with what to write instead, and the list of those
 * is short and written down.
 */
import { describe, it, expect } from 'bun:test'
import ts from 'typescript'
import { patternBuilders } from '../pattern/index'
import { transpile } from './core'
import programs from './corpus/tjs-lang-docs.json'

/** Why each is not TypeScript as it stands: a member given an example, where TypeScript renames. */
const NOT_TYPESCRIPT = /\{ [\w, :.'"-]*: ([-+]?\d|'|\[|\{)/

describe('the documented programs', () => {
  it('apparatus: they are here', () =>
    expect(programs.length).toBeGreaterThan(180))

  it('every one compiles', () => {
    const refused = programs.flatMap(({ from, source }) => {
      try {
        transpile(source, { builders: patternBuilders })
        return []
      } catch (e) {
        return [`${from}: ${(e as Error).message.split('\n')[0]}`]
      }
    })
    expect(refused).toEqual([])
  })

  it('TypeScript reads all but three as TypeScript', () => {
    const not = programs.filter(({ source }) => {
      const file: any = ts.createSourceFile(
        'p.ts',
        source,
        ts.ScriptTarget.Latest
      )
      return file.parseDiagnostics.length > 0
    })
    expect(not.filter(({ source }) => !NOT_TYPESCRIPT.test(source))).toEqual([])
    expect(not.length).toBe(3)
  })
})
