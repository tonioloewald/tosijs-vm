/**
 * The instrument's positive controls: an answer known to be good scores as good, and one known to be
 * bad doesn't. No model is asked. Without these, a low score may be the judge's fault.
 */
import { describe, it, expect } from 'bun:test'
import { asAjs, asTypeScript, codeIn, featuresIn } from './run'
import { TASKS } from './tasks'

const task = (id: string) => TASKS.find((t) => t.id === id)!

const GOOD: Record<string, string> = {
  total: `function solve(orders, taxRate: number) {
  const net = orders.reduce((sum, order) => sum + order.price * order.qty, 0)
  return { net, tax: net * taxRate }
}`,
  grade: `function solve(score: number) {
  let grade = 'F'
  if (score >= 90) { grade = 'A' } else if (score >= 80) { grade = 'B' } else if (score >= 70) { grade = 'C' }
  return { grade }
}`,
  'first-gap': `function solve(ids: number[]) {
  let missing = 1
  while (ids.includes(missing)) { missing = missing + 1 }
  return { missing }
}`,
}

describe('the judge', () => {
  for (const [id, code] of Object.entries(GOOD))
    it(`${id}: a good answer is right, and the same in AJS`, async () => {
      expect(asTypeScript(code, task(id))).toBe(true)
      expect(await asAjs(code, task(id))).toEqual({ outcome: 'same' })
    })

  it('a wrong answer is not right', () => {
    expect(
      asTypeScript(`function solve() { return { grade: 'A' } }`, task('grade'))
    ).toBe(false)
    expect(asTypeScript('not code', task('grade'))).toBe(false)
  })

  it('a right answer that AJS lacks the syntax for is refused, with why', async () => {
    const code = `class A {}\nfunction solve(score: number) { return { grade: 'B' } }`
    expect(asTypeScript(code, task('grade'))).toBe(true)
    const { outcome, why } = await asAjs(code, task('grade'))
    expect(outcome).toBe('refused')
    expect(why).toBeTruthy()
  })

  it('finds the code in a fenced answer, and what it uses', () => {
    const code = codeIn(
      'Here:\n```ts\nexport function solve(a: number) { return a }\n```\nDone.'
    )
    expect(code).toBe('function solve(a: number) { return a }')
    expect(featuresIn(code)).toContain('parameter type')
    expect(featuresIn('xs.map((x, i) => i)')).toContain(
      '.map() callback, 2 parameter(s)'
    )
  })
})
