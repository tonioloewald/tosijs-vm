/**
 * The procedure store's defaults, and the ratio the docs give for them (0.14.5 pre-release
 * review, nit). 0.14.5 moved the ceilings from JSON characters to estimated memory (1 MB per
 * procedure, 64 MB a store; 8 MB since tosijs-vm 0.1.0) on the claim that a transpiled program estimates at a fixed multiple
 * of its JSON, so the same programs still fit. The docs said "7 to 10 times"; measured, it was 5
 * to 9. This pins the defaults and the band over every documented program, so a change to either the
 * estimate or the defaults restates the docs.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from '../ajs/core'
import programs from '../ajs/corpus/tjs-lang-docs.json'
import { modernize } from '../../scripts/example-types'
import { patternBuilders } from '../pattern/index'
import { procedureBytes } from './runtime'
import {
  DEFAULT_MAX_AST_SIZE,
  DEFAULT_MAX_PROCEDURES,
  DEFAULT_MAX_STORE_BYTES,
  DEFAULT_PROCEDURE_TTL,
  createProcedureStore,
} from './procedure-store'

describe('procedure store defaults', () => {
  it('are 1000 procedures, 1 MB a procedure, 8 MB a store, an hour', () => {
    expect(DEFAULT_MAX_PROCEDURES).toBe(1000)
    expect(DEFAULT_MAX_AST_SIZE).toBe(1024 * 1024)
    expect(DEFAULT_MAX_STORE_BYTES).toBe(8 * 1024 * 1024)
    expect(DEFAULT_PROCEDURE_TTL).toBe(60 * 60 * 1000)
  })

  // the constants above are what the docs name; these are what a store made with no options does
  it('hold in a store made with no options', () => {
    let now = 0
    const make = () => createProcedureStore({ clock: { now: () => now } })
    const MB = 1024 * 1024

    expect(() => make().put({}, { bytes: MB + 1 })).toThrow('limit of 1048576')

    const full = make()
    for (let i = 0; i < 8; i++) full.put({}, { bytes: MB })
    expect(() => full.put({}, { bytes: 1 })).toThrow('8388608 bytes held')

    const many = make()
    for (let i = 0; i < 1000; i++) many.put({}, { bytes: 1 })
    expect(() => many.put({}, { bytes: 1 })).toThrow('1000 procedures')

    const store = make()
    // asked for longer, it is still an hour
    const token = store.put({}, { bytes: 1, ttlMs: 1e12 }) as string
    now = 60 * 60 * 1000
    expect(store.get(token)).toEqual({})
    now++
    expect(store.get(token)).toBeUndefined()
  })

  it('a transpiled program estimates at 5 to 11 times its JSON', () => {
    const ratios = programs.map(({ source }) => {
      const { ast } = transpile(modernize(source), {
        builders: patternBuilders,
      })
      const json = JSON.stringify(ast).length
      return procedureBytes(ast, json) / json
    })
    ratios.sort((a, b) => a - b)
    expect(ratios.length).toBeGreaterThan(40) // apparatus
    expect(ratios[0]).toBeGreaterThanOrEqual(4.5)
    expect(ratios[ratios.length - 1]).toBeLessThanOrEqual(11)
    const median = ratios[ratios.length >> 1]
    expect(median).toBeGreaterThanOrEqual(6)
    expect(median).toBeLessThanOrEqual(7.5)
  })
})
