<!--{"pin": "top", "order": 0, "headTitle": "tosijs-vm: run a program you didn't write, safely", "description": "A small JavaScript virtual machine for programs you didn't write: metered, confined to what you hand it, with its inputs and result checked."}-->

# tosijs-vm

Runs a program you didn't write. It can reach only what you hand it, it is metered, and what goes
in and comes out is checked. It has no dependencies, and doesn't need the rest of tosijs.

> **This is a release candidate**: `npm install tosijs-vm@rc`. It has the VM alone. Until
> [its compiler](#the-language) is ready to go with it, compile with
> [tjs-lang](https://www.npmjs.com/package/tjs-lang), where both come from.

```js
import { AgentVM } from 'tosijs-vm/ast'
import { transpile } from 'tjs-lang/lang' // for now

const { ast } = transpile(`
  function total({ rate = 0.5, lines = [{ price: 1.5, qty: 1 }] }) {
    const net = lines.reduce((sum, line) => sum + line.price * line.qty, 0)
    return { net, tax: net * rate }
  }
`)

const { result, error, fuelUsed } = await new AgentVM().run(
  ast,
  { rate: 0.255, lines: [{ price: 20, qty: 2 }] },
  { fuel: 100 }
)
// result: { net: 40, tax: 10.2 }
```

A compiled program is JSON. Compile it where the source is, store it or send it, and run it
somewhere that holds no parser.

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
| `tosijs-vm/ast` | The VM: `AgentVM`, `defineAtom`, and what a host or an atom author needs |
| `tosijs-vm/pattern` | Text search for programs, over [tosijs-pattern](https://www.npmjs.com/package/tosijs-pattern) (install it too). There are no regular expressions |
| `tosijs-vm` | `Eval`, `SafeFunction` and `transpile`. Not in this version |

## The language

Programs are written in **AJS**: functions, `if`, loops, `try`/`catch`, template strings, spread, and
the usual methods of strings, arrays and objects, meaning what they do in JavaScript. It is smaller
than JavaScript: no classes, regular expressions, `await` or destructuring, and `xs.map((x) => …)` is a
statement of its own (`const ys = xs.map(…)`). The compiler refuses the rest and says what to write
instead. A call to something you provided waits for its answer by itself.

`transpile` turns that source into a program: JSON, which the VM runs. It is a step of its own, so the
VM holds no parser and never sees source.

The compiler is in this repository, in `src/ajs`, and isn't in the package yet. It came from tjs-lang,
and its parser is being replaced by one that reads TypeScript's types. For now, the language is
described in [tjs-lang's guide](https://github.com/tonioloewald/tjs-lang/blob/main/DOCS-AJS.md).

**Until then, write a guard as an `if`:** `if (!ok) { Error('denied') }`. tjs-lang's compiler has dropped
`ok || Error('denied')` with only a warning, and the program carried on; and `console.error` doesn't
stop a program there. [The changelog](CHANGELOG.md) lists what else will differ.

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
