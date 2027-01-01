/**
 * `sort` with a comparison (board #4128), held to this engine's own. The comparison is the program's: it may
 * change the list, fail, allocate, or never agree with itself, and the sort ends, pays and stays within bounds.
 */
import { describe, expect, it } from 'bun:test'
import { transpile } from '../index'
import { AgentVM } from './vm'

const run = async (source: string, args = {}, options = {}) => {
  const { ast } = transpile(source)
  return new AgentVM().run(ast, args, { fuel: 1e6, ...options })
}
const inBody = (body: string) => `function f({ xs = [] as any }) { ${body} }`
const random = (seed: number) => () =>
  (seed = (seed * 48271) % 2147483647) / 2147483647

describe('sort with a comparison', () => {
  it('gives what this engine gives, equal items in the order they had', async () => {
    const next = random(7)
    for (let round = 0; round < 150; round++) {
      const xs = Array.from({ length: Math.floor(next() * 40) }, (_, at) => ({
        at,
        k: Math.floor(next() * 6),
      }))
      const expected = xs.toSorted((a, b) => a.k - b.k)
      for (const f of ['a.k - b.k', '{ const d = a.k - b.k; return d }']) {
        const r = await run(
          inBody(
            `const ys = xs.toSorted((a, b) => ${f}); const same = xs.sort((a, b) => ${f}); return { xs, ys, same }`
          ),
          { xs }
        )
        expect(r.result).toEqual({
          xs: expected,
          ys: expected,
          same: expected,
        })
      }
    }
  })

  it('undefined goes last and is never compared, and a hole after that', async () => {
    const body = `const l = [3, undefined, 1]; Object.assign(l, { 5: 2 })
      const ys = l.toSorted((a, b) => a - b); l.sort((a, b) => a - b)
      return { l: l.map((x) => x === undefined ? 'u' : x), ys: ys.map((x) => x === undefined ? 'u' : x), n: l.length, keys: Object.keys(l) }`
    const r = await run(inBody(body))
    const l: any[] = [3, undefined, 1]
    Object.assign(l, { 5: 2 })
    l.sort((a, b) => a - b)
    expect(r.error).toBeUndefined()
    expect((r.result as any).ys).toEqual([1, 2, 3, 'u', 'u', 'u'])
    expect((r.result as any).n).toBe(6)
    expect((r.result as any).keys).toEqual(Object.keys(l))
  })

  it('sorts what it began with, whatever the comparison does to the list', async () => {
    for (const change of ['xs.pop()', 'xs.push(0)', 'xs.splice(0, 9)'])
      for (const f of [
        `${change} === 77 ? 0 : a - b`,
        `{ ${change}; return a - b }`,
      ]) {
        const r = await run(inBody(`xs.sort((a, b) => ${f}); return { xs }`), {
          xs: [3, 1, 2],
        })
        expect((r.result as any).xs.slice(0, 3)).toEqual([1, 2, 3])
      }
  })

  it('a comparison that fails, or gives no number, leaves the list alone', async () => {
    for (const f of [
      'a.x.y',
      "'1'",
      'null',
      'undefined',
      'a < b ? true : false',
      "{ throw new Error('no') }",
      '{ }',
    ]) {
      const r = await run(
        inBody(
          `try { xs.sort((a, b) => ${f}) } catch (e) { return { xs, failed: true } } return { xs }`
        ),
        { xs: [3, 1, 2] }
      )
      expect([f, r.result]).toEqual([f, { xs: [3, 1, 2], failed: true }])
    }
  })

  it('ends when the comparison never agrees with itself', async () => {
    for (const f of ['1', '-1', '0 / 0', 'Math.sin(a * 1000 + b)']) {
      const r = await run(inBody(`xs.sort((a, b) => ${f}); return { xs }`), {
        xs: Array.from({ length: 200 }, (_, i) => i),
      })
      expect(r.error).toBeUndefined()
      expect((r.result as any).xs.toSorted((a: any, b: any) => a - b)).toEqual(
        Array.from({ length: 200 }, (_, i) => i)
      )
    }
  })

  it('pays for each comparison, and stops when the fuel is gone', async () => {
    const next = random(3)
    const of = (n: number) => Array.from({ length: n }, next)
    for (const f of ['a - b', '{ return a - b }']) {
      const body = inBody(`xs.sort((a, b) => ${f}); return { n: 1 }`)
      const small = (await run(body, { xs: of(500) })).fuelUsed
      const large = (await run(body, { xs: of(4000) })).fuelUsed
      // eight times the items, each in a third more comparisons
      expect(large / small).toBeGreaterThan(8)
      expect(large / small).toBeLessThan(16)
      const r = await run(body, { xs: of(4000) }, { fuel: 400 })
      expect(r.error?.message).toMatch(/Out of Fuel/)
    }
  })

  it('what a comparison makes is garbage by the next', async () => {
    // 2,000 comparisons or more, each with a text of 40 KB, in 4 MB
    const r = await run(
      inBody(
        "xs.sort((a, b) => 'x'.repeat(20000).length - 20000 + a - b); return { first: xs[0] }"
      ),
      { xs: Array.from({ length: 400 }, (_, i) => 400 - i) },
      { maxHeapBytes: 4 * 1024 * 1024 }
    )
    expect(r.error).toBeUndefined()
    expect(r.result).toEqual({ first: 1 })
  })

  it('stops at the time limit', async () => {
    const r = await run(
      inBody('xs.sort((a, b) => a - b); return { n: 1 }'),
      { xs: Array.from({ length: 30000 }, random(5)) },
      { fuel: 1e9, timeoutMs: 5 }
    )
    expect(r.error?.message).toMatch(/abort|time/i)
  })

  it('what the comparison took off the list comes back, and counts', async () => {
    // five lists of 320 KB, each empty while the next is made. At the bottom the texts make the VM measure what is
    // held, which finds none of them; then all are refilled, and there is no room for 7 MB more
    const source = (after: string) => `function go(n, all) {
  if (n <= 0) {
    let t = ''
    for (let i = 0; i < 60; i++) { t = 'x'.repeat(50000 + i) }
    return 0
  }
  const l = [2, 1].concat(Array.from({ length: 39998 }))
  all.push(l)
  l.sort((a, b) => { l.splice(0, 40000); const q = go(n - 1, all); return a - b })
  return 0
}
function f() {
  const all = []
  const q = go(5, all)
  ${after}
  const more = Array.from({ length: 850000 })
  return { n: all.length, more: more.length }
}`
    const options = { fuel: 1e7, maxHeapBytes: 8e6 }
    const r = await run(source(''), {}, options)
    expect(r.error?.message).toMatch(/heap/i)
    // and it is the lists that are too much: without them there is room
    const fits = await run(source('all.splice(0, 5)'), {}, options)
    expect(fits.error).toBeUndefined()
  })

  it('leaves the program as it was: a list written in it is sorted as a copy', async () => {
    const { ast } = transpile(
      'function f() { const r = [3, 1, 2].sort((a, b) => a - b); r.push(9); return { r } }'
    )
    // hand-built: the list itself, and not an expression that makes one
    const raw = {
      $ajs: 2,
      op: 'seq',
      steps: [
        {
          op: 'sort',
          items: [3, 1, 2],
          left: 'a',
          right: 'b',
          order: {
            $expr: 'binary',
            op: '-',
            left: { $expr: 'ident', name: 'a' },
            right: { $expr: 'ident', name: 'b' },
          },
          result: 'r',
        },
        { op: 'return', value: { r: { $expr: 'ident', name: 'r' } } },
      ],
    } as any
    for (const program of [ast, raw]) {
      const before = JSON.stringify(program)
      for (let i = 0; i < 2; i++) {
        const { result } = await new AgentVM().run(program, {})
        expect((result as any).r.slice(0, 3)).toEqual([1, 2, 3])
      }
      expect(JSON.stringify(program)).toBe(before)
    }
  })

  it('takes an order or steps, and not both or neither', async () => {
    // hand-built: the compiler writes one of them
    const order = { $expr: 'literal', value: 0 }
    for (const by of [{}, { order, steps: [] }]) {
      const r = await new AgentVM().run(
        {
          $ajs: 2,
          op: 'seq',
          steps: [{ op: 'sort', items: [2, 1], left: 'a', right: 'b', ...by }],
        } as any,
        {}
      )
      expect(r.error?.message).toMatch(/order or steps/)
    }
  })
})
