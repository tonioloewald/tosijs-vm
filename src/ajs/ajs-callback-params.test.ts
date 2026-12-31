/**
 * A callback of `map`, `filter`, `find` or `reduce` gets the item (and `reduce`'s total), and
 * nothing else (#3993). A second parameter was ignored: `xs.map((x, i) => i)` read an outer `i` when
 * there was one, and gave `[9, 9]` for `[0, 1]`. A destructured one did the same with its names. `map`'s
 * index, that of `find`, `some`, `every` and `forEach`, and a destructured item are compiled now (`lower.test.ts` holds them to JavaScript); the rest are
 * refused.
 *
 * What it cannot see: a parameter the callback never uses is refused too, though it would do no harm.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from './core'
import { AgentVM } from '../vm/vm'

const compile = (body: string) =>
  transpile(`function f({ xs = [1] }) {
    const i = 9
    const a = 8
    ${body}
  }`)

describe('a callback parameter AJS does not pass', () => {
  for (const call of [
    'xs.filter((x, i) => i > 0)',
    'xs.map((x, ...i) => i)',
    'xs.reduce((sum, x, i) => sum + i, 0)',
  ])
    it(`${call} is refused, naming the parameter and the way to count`, () => {
      expect(() => compile(`const r = ${call}\n return { r }`)).toThrow(
        /'i'.*[^]*for \(const x of xs\)/
      )
    })

  for (const call of [
    'xs.map((a = 1) => a)',
    'xs.map((...a) => a)',
    'xs.map(({ a, ...rest }) => a)',
  ])
    it(`${call} is refused`, () => {
      expect(() => compile(`const r = ${call}\n return { r }`)).toThrow(
        /plain name/
      )
    })

  it('an index and a destructured item are its own, not an outer name', async () => {
    const { ast } = compile(`
      const at = xs.map((x, i) => i)
      const made = xs.map(function (x, i) { return i })
      const own = xs.map((x) => ({ a: x })).map(({ a }) => a)
      const found = xs.find((x, i) => i === 1)
      const some = xs.some((x, i) => i === 9)
      const every = xs.every((x, i) => i < 2)
      const seen = []
      xs.forEach((x, i) => { seen.push(i) })
      return { at, made, own, found, some, every, seen }`)
    const { result } = await new AgentVM().run(ast, { xs: [5, 6] })
    expect(result).toEqual({
      at: [0, 1],
      made: [0, 1],
      own: [5, 6],
      found: 6,
      some: false,
      every: true,
      seen: [0, 1],
    })
  })

  it('the ones it does pass work, and so does the count it suggests', async () => {
    const { ast } = compile(`
      const m = xs.map((x) => x + 1)
      const s = xs.reduce((sum, x) => sum + x, 0)
      const none = xs.map(() => 0)
      let at = 0
      let r = []
      for (const x of xs) {
        r = [...r, at]
        at = at + 1
      }
      return { m, s, none, r }`)
    const { result } = await new AgentVM().run(ast, { xs: [5, 6] })
    expect(result).toEqual({ m: [6, 7], s: 11, none: [0, 0], r: [0, 1] })
  })

  it('the message is bounded, whatever the source', () => {
    const long = 'k'.repeat(3000)
    for (const p of [`x, i, ${long}`, `{ ...${long} }`])
      try {
        compile(`const r = xs.map((${p}) => 1)\n return { r }`)
        throw new Error('compiled')
      } catch (e: any) {
        expect(e.message).toMatch(/'map'/)
        expect(e.message.length).toBeLessThan(600)
      }
  })
})
