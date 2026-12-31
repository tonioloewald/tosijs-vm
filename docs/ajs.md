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

Parameters may be taken apart, and have defaults. A default gives the type:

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

- `const`, `let`, functions, `if`, `while`, `for (const x of xs)`, `try`/`catch`/`finally`, `return`
- Arithmetic, comparison, `&&`, `||`, `??`, `?.`, `? :`, template strings, and spread in a list or an object
- The usual methods of strings, lists and objects, `Math`, `JSON`, `Object`, `Number`, `Date()` and `Set()`
- `map`, `filter`, `find` and `reduce` with an arrow function, as a statement of their own:
  `const names = users.map((u) => u.name)`

**A call to something the host provides waits for its answer.** There is no `await`:

```ts
function price(sku: string) {
  const res = httpFetch({ url: `https://example.com/${sku}` })
  if (!res.price) {
    Error('no price')
  }
  return { price: res.price }
}
```

## What differs from TypeScript

- **`Error('…')` stops the program**, unless a `try` catches it. So does `console.error`. There is no `throw`.
- **`==` converts nothing**: it is `===`.
- **Nothing is changed in place** but by `push` and the other methods that do. For `o.a = 1` write
  `o = { ...o, a: 1 }`, and for `xs[i] = v`, `xs = xs.with(i, v)`.
- **`sort()` takes no comparator.** It sorts as text, as JavaScript's does without one: 10 comes before 9.
- **No regular expressions.** Use string methods, or the atoms of `tosijs-vm/pattern`.
- **No `new`, classes, `switch`, `for (;;)`, `break`, `continue`, or destructuring outside the parameters.**
  Several of these will come. Until then the compiler says what to write.
