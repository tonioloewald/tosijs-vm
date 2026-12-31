/**
 * GOLDEN AST FIXTURES — the AJS AST format, frozen (docs/ajs-native-vm.md constraint #4).
 *
 * - `ast-fixtures/v2.json`: for each SOURCE, the exact AST the transpiler emits and the result
 *   it produces. A change to what the emitter writes is a format change; it must show up here
 *   as a reviewed diff, never slip through as "the tests still pass". Regenerate deliberately:
 *   `UPDATE_AST_FIXTURES=1 bun test src/vm/ast-fixtures.test.ts`, then READ the diff.
 * - `ast-fixtures/v1.json`: hand-written v1 ASTs and the results they must keep producing.
 *   ASTs are persisted (a host's `procedures` store), so v1's meaning is a promise, not a default.
 * - `ast-fixtures/v2-0.14.1.json`: v2 ASTs as an EARLIER transpiler wrote them, frozen, with
 *   the results that release's VM gave. When the emitter starts writing a different contract
 *   for a source, the stored AST keeps the one it carries. Never regenerated.
 * - `ast-fixtures/v2-0.1.0-rc.0.json`: the same, for the program to which tosijs-vm's own parser gives
 *   another contract: a default of `[1, 2]` is a list of numbers, where tjs-lang wrote integers.
 *
 * Why this exists: the first v2 emitter compiled `m[i]` to `m["undefined"]` and the whole
 * suite (6,228 tests) passed. A frozen corpus of shapes is what catches that class.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { transpile } from '../ajs/core'
import { AgentVM } from './vm'
import { AgentVM as AstVM } from './ast'
import { astVersionOf } from './ast-version'
import { systemClock, systemRandom } from './system-sources'

const GRANTED = { clock: systemClock, random: systemRandom }

const DIR = join(import.meta.dir, 'ast-fixtures')
const load = (f: string) => JSON.parse(readFileSync(join(DIR, f), 'utf8'))

describe('v2 fixtures: the emitter writes exactly this, and it means exactly this', () => {
  const fixtures = load('v2.json')
  const update = process.env.UPDATE_AST_FIXTURES === '1'
  if (update) {
    for (const f of fixtures) f.ast = transpile(f.source).ast
    writeFileSync(
      join(DIR, 'v2.json'),
      JSON.stringify(fixtures, null, 2) + '\n'
    )
  }
  it('the corpus is non-trivial (apparatus)', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(7)
  })
  for (const f of fixtures) {
    it(`${f.name}: emitted AST is unchanged`, () => {
      expect(transpile(f.source).ast).toEqual(f.ast)
      expect(astVersionOf(f.ast)).toBe(2)
    })
    it(`${f.name}: runs to the recorded result`, async () => {
      // fixtures that read the clock or random source are granted the real ones (#4091)
      const r = await new AgentVM({}, { coreAtoms: 'all' }).run(f.ast, f.args, {
        capabilities: GRANTED,
      })
      expect(r.error ? { error: r.error.message } : r.result).toEqual(f.result)
    })
  }
})

describe('persisted v2 fixtures: an AST an earlier release wrote keeps its meaning', () => {
  // `ast-fixtures/v2-0.14.1.json`: ASTs exactly as the 0.14.1 transpiler wrote them, with the
  // results the 0.14.1 VM gives (checked against it when the file was made). The transpiler
  // writes different contracts for these sources since 0.14.2 (#4639 closed the nullable
  // literal set; an optional member admits a key holding `undefined`), but a stored AST
  // carries its own contract, and the VM runs it as written: `open-nullable-set-as-written`
  // still accepts 'K', because the contract 0.14.1 wrote said "any string".
  const fixtures = [...load('v2-0.14.1.json'), ...load('v2-0.1.0-rc.0.json')]
  it('the corpus is non-trivial (apparatus)', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(5)
  })
  for (const f of fixtures)
    it(f.name, async () => {
      expect(['0.14.1', '0.1.0-rc.0']).toContain(f.writtenBy)
      expect(astVersionOf(f.ast)).toBe(2)
      const r = await new AstVM().run(f.ast, f.args, { capabilities: GRANTED })
      expect(r.error ? { error: r.error.message } : r.result).toEqual(f.result)
    })
})

describe('v1 fixtures: stored v1 ASTs keep their meaning', () => {
  for (const f of load('v1.json'))
    it(`${f.name}`, async () => {
      expect(astVersionOf(f.ast)).toBe(1)
      // fixtures that read the clock or random source are granted the real ones (#4091)
      const r = await new AgentVM({}, { coreAtoms: 'all' }).run(f.ast, f.args, {
        capabilities: GRANTED,
      })
      expect(r.error ? { error: r.error.message } : r.result).toEqual(f.result)
    })
})
