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
import { patternAtoms } from './index'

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
