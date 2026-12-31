/**
 * An AJS object literal with a computed key has that key, and is not silently renamed (#3989).
 *
 * `{ [k]: 1 }` with `k = 'z'` returned `{ k: 1 }`: the emitter read the key expression's NAME as
 * the key. The VM's object node has fixed string keys, so a key known only at run time is compiled as
 * `Object.fromEntries([[k, v]])`, which runs through the method table (`lower.ts`).
 *
 * Rows run transpile() output, as CLAUDE.md asks of VM tests.
 */
import { describe, it, expect } from 'bun:test'
import { transpile } from './core'
import { AgentVM } from '../vm/ast'

const vm = new AgentVM()

describe('computed object keys in AJS', () => {
  it('a key known only at run time is the key', async () => {
    const { ast } = transpile(
      `function f({ k = 'z' }) { const o = { [k]: 1 }\n return { o, [k]: 2 } }`
    )
    expect((await vm.run(ast, { k: 'y' }, { fuel: 100 })).result).toEqual({
      o: { y: 1 },
      y: 2,
    })
  })

  it('a literal computed key still works', async () => {
    const { ast } = transpile(
      `function f({}) { const o = { ['a b']: 1 }\n return { o } }`
    )
    expect((await vm.run(ast, {}, { fuel: 100 })).result).toEqual({
      o: { 'a b': 1 },
    })
  })

  it('so does what it stands for', async () => {
    const { ast } = transpile(
      `function f({ k = 'z' }) { const o = Object.fromEntries([[k, 1]])\n return { o } }`
    )
    expect((await vm.run(ast, { k: 'z' }, { fuel: 100 })).result).toEqual({
      o: { z: 1 },
    })
  })
})
