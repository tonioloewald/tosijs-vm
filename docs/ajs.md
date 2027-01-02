<!--{"order": 10, "headTitle": "AJS: the language tosijs-vm runs", "description": "AJS is a subset of TypeScript. What a program may say, which types are checked when it runs, and what to write instead of the rest."}-->

# The language

A program is written in **AJS**, a subset of TypeScript. Whatever AJS accepts, TypeScript accepts, so your
editor, Prettier and `tsc` work on it. What it leaves out is refused when you compile, saying what to write.

```ts
type Line = { price: number; qty: int; note?: string }

function net(lines: Line[]): number {
  const total = lines.reduce((sum, line) => sum + line.price * line.qty, 0)
  return total
}

function total(rate: number, lines: Line[]): { net: number; tax: number } {
  const sum = net(lines)
  return { net: sum, tax: sum * rate }
}
```

**The last function is the one that runs.** The host calls it with named values: `{ rate: 0.255, lines }`. Those
before it are its helpers. It returns an object (with `Eval` and `SafeFunction`, anything).

## Types

**The types of what the program takes and returns are checked when it runs**, and so is what a helper returns.
Types anywhere else are for you and your editor.

| Type | |
| --- | --- |
| `string`, `number`, `boolean`, `null` | |
| `int`, `uint` | a whole number; one that isn't negative. AJS adds these two |
| `T[]`, `Array<T>`, `Record<string, T>` | |
| `{ price: number; note?: string }` | these members, and no others |
| `A \| B`, `'low' \| 'high'` | |
| `A & B`, `interface A extends B` | of object types |
| `type` and `interface` | declared in the program |
| a name in `schemas` | from the host: a JSON Schema, or what [tosijs-schema](https://schema.tosijs.net) builds |
| `unknown`, `any`, `object` | not checked further |

Parameters may be taken apart, and have defaults, a helper's too. A default gives the type:

```ts
function search({ text, limit = 10 }: { text: string; limit?: int }) {
  return { text, limit }
}
```

- **One value is not a type here.** `rate: 0` is refused, because in tjs-lang it meant "a number". Write `number`,
  or a choice: `0 | 1`.
- **Tuples, functions, `Date`, `Map`, generics of your own, and a type that refers to itself** can't be checked
  yet, and are refused in what a program takes or returns.

**A program's types are its own claim.** If you must be sure of what one returns, check it with your own schema.

## What a program can say

- `const`, `let`, functions, `if`, `switch`, `for (const x of xs)`, `for (;;)`, `while`, `break`, `continue`,
  `try`/`catch`/`finally`, `throw new Error('…')`, `return`
- Arithmetic, comparison, `&&`, `||`, `??`, `?.`, `? :`, template strings, spread, destructuring, and writes such as
  `o.a = 1` and `xs[i] += 1`
- The usual methods of strings, lists and objects, `Math`, `JSON`, `Object`, `Date()`, `new Set()`, and `String(x)`,
  `Number(x)` and `Boolean(x)` of a text, a number, `true`, `false` or `null`
- `map` (with its index), `filter`, `find`, `some`, `every`, `flatMap`, `forEach`, `reduce`, and `sort` and
  `toSorted` with a comparison, each with an arrow function or the name of one of your helpers
- A `const` before the functions: a fixed value, `const RATE = 0.255`, or an arrow function

**A call to something the host provides waits for its answer.** There is no `await`:

```ts
function prices(skus: string[]) {
  const found = skus.map((sku) => httpFetch({ url: `https://example.com/${sku}` }))
  if (found.some((each) => !each.price)) {
    throw new Error('no price')
  }
  return { most: Math.max(...found.map((each) => each.price)) }
}
```

## Libraries

A program can `import` from the libraries its host gives it. A library is a TypeScript file in the same language, which
exports functions, constants and types:

```js
import { Eval } from 'tosijs-vm'

const money = `
const VAT = 0.255
const round = (n: number) => Math.round(n * 100) / 100
export type Price = { net: number }
export function withVat(price: Price): number { return round(price.net * (1 + VAT)) }
`
const { result } = await Eval({
  code: `
    import { withVat, type Price } from 'money'
    function total(prices: Price[]) { return prices.map(withVat).reduce((a, b) => a + b, 0) }
  `,
  args: { prices: [{ net: 10 }, { net: 2 }] },
  libraries: { money },
}) // 15.06
```

- **What the program uses is copied into it when it is compiled**, and nothing else of the library is. Nothing is loaded
  when it runs, and a program you stored doesn't change when the library does: compile it again for that.
- Names don't clash: a helper of yours called `round` and the library's are two functions.
- `import { a as b }`, `import * as money` and `import type` work, and a library can import another. There is no default
  export. The name you import from is one the host chose, not a file or a package.
- A library can call what the host provides, as the program can. It sees no variables of the program.
- `transpile` and `SafeFunction` take `libraries` too. An error in one names the library and its own line.
- Libraries are the host's, and `maxSourceBytes` doesn't count them: give only source you trust.

## How big it can be

A call takes at most 32 arguments, a name has at most 500 characters, and a chain of `+` at most about 990 terms. The
rest is in [How big a program may be](vm-budgets.md#how-big-a-program-may-be).

A key of an object or a store has at most 256 characters, unless the host allows more (`maxKeyLength`). To look
something up by a longer text, such as a long web address, use `hash({ value: text })` as the key, or keep the texts
in a `Set`.

## What differs from TypeScript

- **What a `catch` gives is the error's message**, a string. `e.message` is that too; it has no `stack`. Put in an
  object or given to a helper, it is that string: pass `e.message` where that is what you mean.
- **`==` converts nothing**: it is `===`, except that `null == undefined` is true, as it is in JavaScript.
- **A `sort` comparison gives a number**: `(a, b) => a - b`, and not `a > b`. Without a comparison, `sort()` sorts as
  text, as JavaScript's does: 10 comes before 9.
- A list has no empty places: after `const xs = []; xs[3] = 1`, `xs[0]` to `xs[2]` are there and are `undefined`, so
  `forEach` and `map` visit them, and `Object.keys(xs)` names them. JavaScript skips them. A list you pass in is filled
  the same way.
- **No operators on bits**, such as `&` and `<<`.
- **No regular expressions.** Use string methods, or the atoms of `tosijs-vm/pattern`.
- **A function is not a value.** Write a callback where it is used, or give a function of its own by name:
  `items.map(total)`.
- **No `Map`, classes, `for…in`, `do…while`, or `delete`**, and a `case` can't fall through to the next. The compiler says what to write.
- **A callback, or a call to a helper or the host, can't stand in a `while` test or after `?.`** Give its result a name first.
