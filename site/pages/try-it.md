<!--{"order": 10, "title": "Try it", "headTitle": "Try the tosijs virtual machine in your browser", "description": "Run a program in the virtual machine, in this page: one that answers, and one that never ends and runs out of fuel."}-->

# Try it

These run in this page, on the virtual machine's own source. Change the code and run it again.

## A run

```js:inline
import { AgentVM } from 'tosijs-vm/ast'
import { transpile } from 'tjs-lang/lang'

const { ast } = transpile(`
  function total({ rate = 0.5, lines = [{ price: 1.5, qty: 1 }] }) {
    const net = lines.reduce((sum, line) => sum + line.price * line.qty, 0)
    return { net, tax: net * rate }
  }
`)

const { result, fuelUsed } = await new AgentVM().run(
  ast,
  { rate: 0.255, lines: [{ price: 20, qty: 2 }] },
  { fuel: 100 }
)

const out = document.createElement('pre')
out.textContent = JSON.stringify({ result, fuelUsed }, null, 2)
preview.append(out)
```

## A program that never ends

It runs out of fuel, and the failure comes back as `error`. Nothing is thrown.

```js:inline
import { AgentVM } from 'tosijs-vm/ast'
import { transpile } from 'tjs-lang/lang'

const { ast } = transpile(`
  function forever({ n = 0 }) {
    while (true) { n = n + 1 }
    return { n }
  }
`)

const { error, fuelUsed } = await new AgentVM().run(ast, { n: 0 }, { fuel: 100 })

const out = document.createElement('pre')
out.textContent = JSON.stringify({ error: error.message, fuelUsed }, null, 2)
preview.append(out)
```
