/** The committed table is what the engine says today, and a name is read as the engine reads it. */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { render } from '../../scripts/build-identifier-ranges'
import { isNamePart, isNameStart } from './tokens'

describe('what a name is written with', () => {
  it('the table is fresh', () =>
    expect(
      readFileSync(join(import.meta.dir, 'identifier-ranges.ts'), 'utf8')
    ).toBe(render()))

  it('every character is taken as JavaScript takes it', () => {
    const start = /^[\p{ID_Start}$_]$/u
    const part = /^[\p{ID_Continue}$\u200c\u200d]$/u
    const wrong: string[] = []
    for (let code = 0; code <= 0x10ffff; code++) {
      const c = String.fromCodePoint(code)
      if (isNameStart(c) !== start.test(c) || isNamePart(c) !== part.test(c))
        wrong.push(code.toString(16))
    }
    expect(wrong.slice(0, 5)).toEqual([])
  })
})
