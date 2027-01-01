<!--{"pin": "top", "order": 0, "headTitle": "tosijs-vm: run a program you didn't write, safely", "description": "A small JavaScript virtual machine for programs you didn't write: metered, confined to what you hand it, with its inputs and result checked."}-->

# tosijs-vm

Runs a program you didn't write. It can reach only what you hand it, it is metered, and what goes
in and comes out is checked. It has no dependencies, and doesn't need the rest of tosijs.

> **This is a release candidate**: `npm install tosijs-vm@rc`.

```js
import { Eval } from 'tosijs-vm'

const { result, error, fuelUsed } = await Eval({
  code: `function total(rate: number, lines: Line[]): { net: number; tax: number } {
    const net = lines.reduce((sum, line) => sum + line.price * line.qty, 0)
    return { net, tax: net * rate }
  }`,
  args: { rate: 0.255, lines: [{ price: 20, qty: 2 }] },
  schemas: {
    // JSON Schema, or what tosijs-schema builds
    Line: {
      type: 'object',
      properties: { price: { type: 'number' }, qty: { type: 'integer' } },
      required: ['price', 'qty'],
    },
  },
})
// result: { net: 40, tax: 10.2 }
```

The program is [a subset of TypeScript](https://vm.tosijs.net/ajs/). What it takes is checked before it runs,
and what it returns before you see it. It can `import` from
[libraries you give it](https://vm.tosijs.net/ajs/#libraries).

To compile once and run often, or to run somewhere that holds no parser, take the two steps apart:

```js
import { transpile } from 'tosijs-vm'
import { AgentVM } from 'tosijs-vm/ast'

const { ast } = transpile('function twice(n: number) { return { n: n * 2 } }')
const { result } = await new AgentVM().run(ast, { n: 21 }, { fuel: 100 })
// result: { n: 42 }
```

A compiled program is JSON: store it or send it.

## What it promises

- **Confinement.** A program has no `fetch`, no storage, no globals and no way to reach your
  objects. You pass the capabilities it may use, and every value crossing that line is a copy.
- **Right answers.** What a program says is what runs, as JavaScript would run it, but stricter: `==`
  converts nothing, and a method refuses an argument of the wrong type.
- **Bounded memory** (`maxHeapBytes`, 24 MB by default, for a host with 128 MB). This is an estimate: the engine can
  hold two and a half times as much, so [leave headroom](https://vm.tosijs.net/vm-budgets/#leave-headroom).
- **Every run ends.** Fuel limits the steps a program takes.

**The memory limit is not proven against a hostile program yet.** Our reviews of this version kept finding
ways past it, and there may be more. If the people who write your programs may be hostile, run each in a worker
or a process that has a memory limit of its own.

**Fuel limits steps, not time.** Run other people's programs where you can end them: a worker, a
process, or a function its platform stops at a time limit. [docs/vm-budgets.md](https://vm.tosijs.net/vm-budgets/)
has every limit, its default and what it means.

## Entries

| Import | What it has |
| --- | --- |
| `tosijs-vm` | `Eval`, `SafeFunction` and `transpile`, and all of `tosijs-vm/ast` |
| `tosijs-vm/ast` | The VM alone, with no parser: `AgentVM`, `defineAtom`, and what a host or an atom author needs |
| `tosijs-vm/pattern` | Text search for programs, over [tosijs-pattern](https://www.npmjs.com/package/tosijs-pattern) (install it too). There are no regular expressions |

## The language

Programs are written in **AJS**: functions, `if`, loops, `try`/`catch`, template strings, destructuring, and the usual
methods of strings, lists and objects, meaning what they do in TypeScript. The compiler refuses the rest and
says what to write instead. A call to something you provided waits for its answer by itself.
[The language](https://vm.tosijs.net/ajs/) has all of it.

**From tjs-lang?** Most programs compile as they are. A signature that gives an example (`rate: 0.5`) needs a type
(`rate: number`); [the changelog](CHANGELOG.md) lists what else differs.

## Giving a program something to do

```js
import { AgentVM, defineAtom } from 'tosijs-vm/ast'

const lookup = defineAtom(
  'lookup',
  { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] },
  { type: 'object', properties: { price: { type: 'number' } }, required: ['price'] },
  async ({ sku }) => ({ price: await priceOf(sku) }),
  { effects: 'io' }
)

const vm = new AgentVM({ lookup })
```

A new VM has the pure core and your atoms. Ours that reach outside, such as `httpFetch`, are there
only if you name them: `new AgentVM({}, { coreAtoms: ['pure', 'httpFetch'] })`.

## Security

Found a way past one of its limits? Please don't open an issue:
[SECURITY.md](https://github.com/tonioloewald/tosijs-vm/blob/main/SECURITY.md) says how to report it privately.

## Licence

Code: Apache-2.0. Documentation: CC0 ([LICENSE-CONTENT](https://github.com/tonioloewald/tosijs-vm/blob/main/LICENSE-CONTENT)).
