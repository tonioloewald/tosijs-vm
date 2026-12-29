/**
 * WHAT A PATTERN ATOM BUILDS IS ALLOWED FOR AS IT IS BUILT.
 *
 * tosijs-pattern lists every match before it hands back one, and a one-letter pattern on a long text
 * is a hundred thousand matches: 142 MB under a 1 MB ceiling. So the atoms find one match at a time,
 * and stop where the ceiling does. The answers must still be the library's own, which is the other
 * half of this file. Peak memory is measured in a process of its own; not timed.
 */
import { describe, it, expect } from 'bun:test'
import { pattern } from 'tosijs-pattern'
import { transpile } from '../ajs/core'
import { AgentVM } from '../vm/ast'
import { counted, patternAtoms } from './index'

const vm = new AgentVM(patternAtoms)
const compile = (call: string) =>
  transpile(
    `function f({ p = null, t = '' }) { const r = ${call}\n return { r } }`,
    { atoms: vm.atoms as any }
  ).ast
const CALLS = {
  findAll: compile('patternFindAll({ pattern: p, text: t })'),
  split: compile('patternSplit({ pattern: p, text: t })'),
  replaceAll: compile(
    "patternReplaceAll({ pattern: p, text: t, with: '<x>' })"
  ),
}

describe('a list of matches stops at the ceiling', () => {
  for (const [name, ast] of Object.entries(CALLS))
    it(name, async () => {
      const args = {
        p: pattern.text('a').toJSON() as any,
        t: 'a'.repeat(100_000),
      }
      const r = await vm.run(ast, args, { fuel: 1e5, maxHeapBytes: 1 << 20 })
      expect(String(r.error?.message)).toMatch(/Heap limit exceeded/)
      // it stopped early: finding all of them takes far more
      expect(r.fuelUsed).toBeLessThan(200)
      const small = await vm.run(
        ast,
        { ...args, t: 'a'.repeat(500) },
        { fuel: 1e5, maxHeapBytes: 1 << 20 }
      )
      expect(small.error).toBeUndefined()
    })
})

describe('a list the pattern itself makes stops there too', () => {
  const rows = pattern
    .listOf(pattern.listOf(pattern.digit(), { separatedBy: ',' }).as('row'), {
      separatedBy: ';',
    })
    .as('rows')
  const parse = compile('patternParse({ pattern: p, text: t })')
  const run = (t: string, maxHeapBytes: number) =>
    vm.run(parse, { p: rows.toJSON() as any, t }, { fuel: 1e5, maxHeapBytes })

  it('before the library has made it', async () => {
    const before = counted.steps
    const r = await run('1;'.repeat(100_000) + '1', 1 << 20)
    expect(String(r.error?.message)).toMatch(/Heap limit exceeded/)
    // the text takes 700,000 steps, and each may hold 29 bytes: a megabyte has room for 36,000
    expect(counted.steps - before).toBeLessThan(60_000)
  })
  it('and is what it was, however often it began again', async () => {
    for (const n of [1, 1_000, 20_000]) {
      const t = '1,2;'.repeat(n) + '3'
      const r = await run(t, 64 << 20)
      expect(r.error).toBeUndefined()
      expect((r.result as any).r.value).toEqual((rows.parse(t) as any).value)
    }
  })
})

describe("and gives the library's answers", () => {
  const texts = ['', 'aaa', 'a1b22c333', 'x😀y😀z', '$3 and $45, $6', '  a  b ']
  const patterns = {
    'a letter': pattern.text('a'),
    digits: pattern.digits(),
    'maybe digits, so an empty match': pattern.optional(pattern.digits()),
    'a number after a sign': pattern.startAfter('$').number().as('n'),
    'an emoji': pattern.text('😀'),
  }
  for (const [name, p] of Object.entries(patterns))
    it(name, async () => {
      for (const t of texts) {
        const args = { p: p.toJSON() as any, t }
        const got = async (ast: any) => {
          const r = await vm.run(ast, args, { fuel: 1e5 })
          expect(r.error).toBeUndefined()
          return (r.result as any).r
        }
        const plain = (x: unknown) => JSON.parse(JSON.stringify(x))
        expect(plain(await got(CALLS.findAll))).toEqual(plain(p.findAll(t)))
        expect(await got(CALLS.split)).toEqual(p.split(t))
        expect(await got(CALLS.replaceAll)).toBe(p.replaceAll(t, '<x>'))
      }
    })
})
