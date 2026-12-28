/**
 * `hash` hands the engine a name from its own list, never a program's text (#5543).
 *
 * `crypto.subtle.digest` converts and normalizes whatever name it is given before refusing it, and a
 * program chose that text: a million characters of it cost 10 ms a call. This watches what arrives.
 */
import { describe, it, expect, spyOn } from 'bun:test'
import { transpile } from '../ajs/core'
import { AgentVM } from './ast'

const LISTED = [
  'SHA-1',
  'SHA-224',
  'SHA-256',
  'SHA-384',
  'SHA-512',
  'SHA3-256',
  'SHA3-384',
  'SHA3-512',
]

/** Every name the engine was given while a program hashed with `algorithm`. */
async function namesFor(algorithm: unknown) {
  const spy = spyOn(crypto.subtle, 'digest')
  try {
    const { ast } = transpile(
      `function f({ a }) { const h = hash({ value: 'x', algorithm: a }); return { h } }`
    )
    const r = await new AgentVM().run(ast, { a: algorithm })
    return {
      names: spy.mock.calls.map((c) => c[0] as unknown),
      error: r.error?.message,
    }
  } finally {
    spy.mockRestore()
  }
}

describe('the algorithm hash asks for', () => {
  for (const name of LISTED)
    for (const written of [name, name.toLowerCase()])
      it(`${written} arrives as ${name}`, async () => {
        expect((await namesFor(written)).names).toEqual([name])
      })

  it('none given is SHA-256', async () => {
    expect((await namesFor(undefined)).names).toEqual(['SHA-256'])
  })

  const refused: Record<string, unknown> = {
    'a digest it does not list': 'MD5',
    'a listed name with a space': 'SHA-256 ',
    'a name every object has': 'toString',
    'a long text': '\ud800'.repeat(100_000),
    'a long text that starts with a name': 'SHA-256' + 'x'.repeat(100_000),
    'a character that upper-cases to more': 'ﬀ-256',
    'an object': { name: 'SHA-256' },
    'a list': ['SHA-256'],
    'a number': 256,
  }
  for (const [what, algorithm] of Object.entries(refused))
    it(`${what} is refused, and the engine is not asked`, async () => {
      const { names, error } = await namesFor(algorithm)
      expect(names).toEqual([])
      expect(error).toBeTruthy()
    })
})
