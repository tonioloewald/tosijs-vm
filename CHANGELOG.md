<!--{"order": 30, "headTitle": "tosijs-vm changelog: what differs from tjs-lang's VM", "description": "What changed in each version of tosijs-vm, starting with what differs from the virtual machine in tjs-lang 0.14."}-->

# Changelog

## [Unreleased]

- **BREAKING: a key has at most 256 characters**: of an object, a store, `cache` or `memoize`, in what a program makes,
  what you give it and what a capability returns. It was 16,383 for a store, and had no limit in an object. A longer one
  ends the run (in what a capability returns, or a text given to `JSON.parse`, it is an error the program may catch), and the error says how to allow it:
  the run option `maxKeyLength` goes up to 16,000. To look something up by a long text, such as a long web address, use
  `hash({ value: text })` as the key, or a `Set`. A store that has longer keys needs the option to read them, and
  `checkProgram` doesn't look at keys: a stored program with a longer one written in it is refused when it gets there.
- **BREAKING: what `console.log` and `console.warn` report is cut at 512 characters**, and says so. The run option
  `maxConsoleLength` goes up to 100,000. An object that is cut is text in the trace.
- `Eval` and `SafeFunction` take `maxKeyLength`.
- **BREAKING: a condition in the fluent builder (`vm.Agent`) means what it means in source.** `.if('u.profile?.email', …)` works: `?.`
  was refused. `===` is `===` and not `==`, `==` binds looser than `<`, and a path in `vars`
  (`{ count: 'counter.value' }`) is used. What it doesn't take is an error: it passed over characters it didn't know.
- Two prices had too little room to spare. Reading a schema costs 0.00075 fuel for each key and item, and not 0.0005, and
  the check of a program that another starts costs 0.0005 for each part, and not 0.0004.

## [0.1.1]

- **The types are found under TypeScript's older `moduleResolution: node10`**, which is what `module: commonjs` has
  unless told otherwise. It reads no `exports`, and found none for any entry.
- **An object with number-like names (`{ '200': 12 }`) costs more fuel**: a third more for the table an engine keeps of
  those names, where a program makes one and where it crosses to or from the host. Crossing took up to 106 µs a unit of
  fuel on Node, and the limit we hold the VM to is 100.

## [0.1.0]

The first release. It is everything below under the release candidates, and, since rc.3:

- **BREAKING: a program has a size limit**, checked once before it runs: 50,000 parts, 1,048,576 characters, 1,000
  levels, 32 arguments to a call and 512 characters in a name. Of 998 real programs the largest was 5 KB, 20 levels
  deep. Past a limit `vm.run` throws, and the compiler says where. A stored program past one no longer runs:
  `checkProgram(program)`, which is new, says so without running it. See
  [How big a program may be](https://github.com/tonioloewald/tosijs-vm/blob/main/docs/vm-budgets.md#how-big-a-program-may-be).
- **BREAKING: a program passed as an object, and not as JSON, is refused if one of its lists has an empty place, or if
  an object in it inherits anything but methods.**
- **BREAKING: a schema may nest 32 deep, not 64, and every key in it counts towards the 10,000 it may have**, one set to
  `undefined` too. The run options `maxSchemaDepth` and `maxSchemaSize` set other limits, up to 500 and
  100,000, and the error names them. `Eval` and `SafeFunction` take both.
- A program started by `agentRun` or `runCode`, or stored, costs 0.0004 fuel for each of its parts: about 0.04 for an
  ordinary one.

## [0.1.0-rc.3]

Everything below under rc.2, which was tagged and never published, and:

- **Security: the memory limit held too little on Node.** An engine may keep a list with many empty places as a table,
  at several times the memory. A program could make such lists by writing far past a list's end
  (`xs[xs.length + 1100] = 1`), or with `push` or `concat` on a list that was mostly empty. Given 8,000 fuel or more, it
  could hold 164 MB under the 24 MB limit. It could also hold up the host for 30 seconds on the default fuel, where no
  timeout could stop it. 0.1.0-rc.0 and rc.1 have this. Update.
- **BREAKING: a list has no empty places**, which closes all of that. What a write passes over is `undefined`, and so is
  what a list from the host leaves out. So `forEach`, `map` and `Object.keys` don't skip them, as they do in JavaScript.
- **Security: a list in a program must be one.** A program passed as an object, not as JSON, could give a call a list
  of 60 million places with nothing in them, and one step took 0.8 GB on Node, and more on Bun. So could a text of some
  megabytes where `varsImport` or `varsExport` takes its names (1.3 GB). 0.1.0-rc.0 and rc.1 have both.
- **A helper's parameters may have defaults, be left out, and be taken apart**: `function greet(name: string,
  { polite = true } = {})`. A default was accepted and ignored: the helper got `undefined`.
- **BREAKING: `Eval` and `SafeFunction` give `undefined` for a program that ends without `return`.** They gave `{}`,
  which is true in an `if`. An agent you run with `vm.run` still returns `{}`.
- **`[...x]` works where `x` is a Set the compiler can't see is one, and splits a string**, as in JavaScript. Both
  stopped the program, as did a Set's `forEach` whose callback writes to a list or an object. (An object with a
  `length` spreads too, as `Array.from` reads it; JavaScript refuses that.)

## [0.1.0-rc.2]

- **Libraries: `import { withVat } from 'money'`.** `Eval`, `SafeFunction` and `transpile` take
  `libraries: { money: '…source…' }`. What the program uses is copied into it when it is compiled, so the stored format
  and the VM don't change. See
  [Libraries](https://github.com/tonioloewald/tosijs-vm/blob/main/docs/ajs.md#libraries).
- `const add = (a: number, b: number) => a + b` before the functions is a helper. It was refused.
- **`sort` and `toSorted` take a comparison**: `items.sort((a, b) => a.price - b.price)`. Equal items keep their order.
  It must give a number: `(a, b) => a > b`, which Node accepts and sorts wrongly, is refused. Each comparison
  is paid for: 1,000 numbers take about 400 fuel, of the 1,000 a run has unless you give it more.
- A program that uses it has a step, `sort`, that rc.1's VM doesn't know and refuses. Update a host before you give it
  one.
- **A helper can be given by name as a callback**: `items.map(total)`, `xs.sort(byPrice)`. A helper that takes two
  parameters gets the index too, as in JavaScript.
- **`xs[i] = v` costs the same however long the list is.** It cost as much as the whole list, so setting 1,000 items
  took 8,400 fuel. It takes about 600 now.
- **`o[key] = v` costs the same however many names the object has**, so grouping and counting work at a useful size:
  1,000 different words took 4,500 fuel and take about 600. Names that are numbers, such as `o[1234]`, cost as before:
  an engine keeps those in a table that grows with all of them.
- `flatMap` with an index takes a callback that is only a call to a helper. It was refused.

## [0.1.0-rc.1]

**The compiler**: `tosijs-vm` has `Eval`, `SafeFunction` and `transpile`, and all of `tosijs-vm/ast`. It has no
dependencies, and the time it takes is bounded: a source of 8 KB, the most `Eval`
takes unless you raise it, compiles or is refused in under a tenth of a second.

### If you compile with tjs-lang

Import from `tosijs-vm`. Of the 189 programs in tjs-lang's docs, 178 compile as they are, to the same steps. The rest are
refused, saying what to write:

- **BREAKING: a signature has types, not examples.** `rate: 0.5` is `rate: number`, `rows: [{ n: 0 }]` is
  `rows: { n: int }[]`, and `{ city: '' }` is `{ city }: { city: string }`. In TypeScript `rate: 0` means exactly 0,
  so it is refused rather than quietly change what your program accepts. Defaults (`limit = 5`) work as before.
  [scripts/example-types.ts](https://github.com/tonioloewald/tosijs-vm/blob/main/scripts/example-types.ts)
  rewrites a file for you.
- **BREAKING: a default is a `number`**, as TypeScript has it. `limit = 5` accepted only whole numbers. For those,
  write `limit: int = 5`.
- **A type on a variable or a callback is accepted**, and is for your editor. A type nobody declared is refused.
- **More of TypeScript compiles**, to the steps you would have written by hand: `for (;;)`, `break`, `continue`, `switch`,
  destructuring, `o.a = v`, `{ [k]: v }`, `some`, `every`, `flatMap`, `forEach`, `map`'s index, `new Set`,
  `throw new Error`, `push(...xs)`, `Math.max(...xs)`, a fixed `const` before the functions, and a callback or a
  call to a helper or the host inside an expression. Each was refused. `String(x)`, `Number(x)`, `Boolean(x)` and
  `filter(Boolean)` were too, or stopped the program when it ran, as operators on bits did: those are now refused.
- **`e.message` in a `catch` is the message.** It was `undefined`, because what a `catch` gives is the message itself.
  `e.stack` and `instanceof` are refused, but for `e instanceof Error`. A helper or an object you give `e` to has
  the string: give it `e.message`.
- **`schemas: { Order }`** gives a program types by name, from the host. They are written into what is compiled.
- **BREAKING: an option nobody knows is refused**, by `Eval`, `SafeFunction` and `transpile`. A misspelt limit was
  ignored. `Eval` and `SafeFunction` take `maxHeapBytes`.
- **`const x = 'x'` holds its text.** A variable whose value was its own name read as `undefined`.
- **`if (n > 0) return f(n)` works without braces.** It compiled to a program that stopped there. If you stored a
  program that has either of these two, compile it again.
- **`Eval` runs a whole program**, with `args`, as well as an expression or statements. `context` still works.
- **`SafeFunction`** takes types too: `params: ['rate: number']`, `returns: 'Quote'`. A parameter that isn't given is
  absent, so its default holds.
- `ajs`, `createAgent`, `extractTDoc` and the builder aren't exported. `transpile(source).ast` is what `ajs` gave.

The section "Not in this version" below lists what else the compiler does differently. It holds now.

### The VM

- **`Schema.isValid` checks a union.** `Schema.isValid('a', Schema.union([Schema.string, Schema.number]))` was false, and
  so was a check against `Schema.const`. `filter` had the same fault.

## [0.1.0-rc.0]

The virtual machine from tjs-lang, as a package of its own. It starts from tjs-lang's unreleased 0.15
work with 0.14.10's schema checks merged in.

### If you use the VM from tjs-lang 0.14

Both versions of the format are read as before, so programs you have stored still run. A few get another
answer, or an error, where the old one was wrong. Look for BREAKING below. What differs:

- **Import** `AgentVM` and `defineAtom` from `tosijs-vm/ast`.
- **A VM has the pure core and your own atoms.** Name ours that reach outside:
  `new AgentVM({}, { coreAtoms: ['pure', 'httpFetch'] })`, or `coreAtoms: 'all'`.
- **`vm.run` takes a compiled program, never source.**
- **No regular expressions.** Search text with string methods, or with `tosijs-vm/pattern`. A stored
  program that holds one is refused, saying so.
- **The LM Studio atoms stay in tjs-lang** (`llmPredictBattery`, `llmVision` and the vector store's).
  To write your own, `admitTools` and `admitResponseFormat` check what a program hands a model.
- **An atom's own schemas are checked by the VM**, and a check of its input or result is paid for from the
  run's fuel. A schema may use only the keywords the VM checks; `defineAtom` refuses another by name.
- **A version 1 `return` pays for the names it lists**, 0.003 fuel each, and what it copies counts
  against `maxHeapBytes`.
- **A run refused while its `inputSchema` is being read reports the fuel that took** in `fuelUsed`, which
  was 0. And `fuelUsed` is never more than the run was given.
- **Failures are not reported to TJS's flight recorder.** `run` returns them.
- **BREAKING: an option the VM doesn't know is refused**, by `vm.run`, `new AgentVM`,
  `defineAtom` and `createProcedureStore`, naming the nearest it does know. A misspelt ceiling was ignored.
- **BREAKING: a date's `isBefore`, `isAfter` and `diff` refuse text that is not a date**, as `Date()`
  does. They answered `false`, `false` and `NaN`.
- **BREAKING: `Error()` inside an expression raises.** Around a `return` or in a callback the error was
  lost: a `try` didn't catch it, and the program carried on. Its message follows the statement's rule too:
  a number or a boolean is its text, and an object or an array is refused by name.
- **BREAKING: `maxHeapBytes` is 24 MB by default.** It was 64 MB, with which a program could run a host of
  128 MB out of memory. A program that needs more is refused: pass `maxHeapBytes` to `vm.run`.
  A `tosijs-vm/pattern` search for a quoted string, or for a list, is refused once it has taken about 250,000
  steps: some 90,000 characters of plain text.
- **BREAKING: `createProcedureStore` keeps 8 MB by default.** It was 64 MB. A program that doesn't fit is
  refused: pass a larger `maxBytes`.
- **BREAKING: more counts against `maxHeapBytes`**, as in tjs-lang from 0.14.14; earlier versions let a
  program hold several times its ceiling. What counts now: each name a program binds, about 400 bytes;
  each key of an object with more than 16, 88 bytes and its text, when the object is built as well as
  while it is held; the copy of its input a sub-agent gets; and with `trace: true`, the events and the
  copies they keep. A run that came close to its ceiling may be refused: raise `maxHeapBytes`. Building
  objects with many keys also takes more fuel, up to twice as much.
- **BREAKING: values count against `maxHeapBytes` at what the engines hold for them.** An empty object
  counts for 56 bytes and an empty list for 176, where both were 16; text has 32 bytes on top; a
  number 8, or 16 if it is a fraction; and each new order or choice of names among a run's objects 288 a name. An object with
  number-like names counts for the list the engine makes of them, up to 12 KB for one name, and a list that
  was longer counts at its longest. A run of many small objects may need about three times the ceiling it
  had.
- **BREAKING: what the VM itself holds for a program counts too**: a return waiting for its `finally`, a
  list a loop is reading, an entry in the run's own cache, a `memoize` key, and what a traced step returned.
- **`maxHeapBytes` is still an estimate.** The guide says how to leave
  [headroom](https://vm.tosijs.net/vm-budgets/#leave-headroom).
- **BREAKING: a step that fails binds nothing.** The variable it would have set keeps its value.
- **BREAKING: a bare call to a host's atom takes nothing from it.** Its return went into the trace unchecked.
- **BREAKING: `omit` refuses text**, as `merge` does.
- **A value that holds itself ends the run with an error** in `flat` and in a host atom's cost function.
  Both could hang.
- **BREAKING: some answers that differed from JavaScript's are now the same**, for stored programs too:
  - `return undefined`, or a `return` of a field that isn't there, returns. It carried on with the next step.
  - `reduce` takes a `null` or `undefined` its callback gives. It kept the value before.
  - `find` gives `undefined` when nothing matches, and `map` where its callback gives nothing. Both gave
    `null`. A program that tests `=== null` needs `== null`; a result with such a field no longer has it
    once it is JSON.
  - A callback that returns nothing no longer picks up a variable called `result` from around it.
  - Reading a member of `null` or `undefined` is an error. It gave `undefined`: write `a?.b` for that. The
    rest of a chain is then skipped too, so `a?.b.c` is safe.
  - `Object.assign` changes its first argument and returns it. It returned a new object, and made one of an
    array.
  - `map`, `filter`, `find` and `reduce` don't visit what a callback adds to the list. A version 1 `map` still
    does: a `for...of` was stored as one, and nothing tells them apart.
  - A `reduce` may come to `NaN`; that failed the run.
  - `map` gives as many items as the list had when it began, and `find` looks at as many, whatever a
    callback takes off the list.
  - An agent's `return` of something other than an object can be caught, as any other error can.
- `'abc'.replace('a')` replaces with the text `undefined`, as in JavaScript. It failed in the engine's words.
- **BREAKING: `multipleOf` must be above 0**, and `add` on a date takes finite numbers.
- **BREAKING: `runCode` checks the `inputSchema` and `outputSchema`** of the program it runs, as `agentRun` does.
- `Schema.fromExample` takes an example with a field called `type`; `Date()` takes a JavaScript `Date` the
  host passed in; years before 1000 are written with four digits; and the `template` atom reads an
  expression for its `vars`.
- **BREAKING: `defineAtom` refuses a schema `format` the VM doesn't check**, such as `ipv6` or `time`. It
  was accepted and never enforced. The VM checks `email`, `uuid`, `ipv4`, `date`, `date-time` and `emoji`.
- **BREAKING: `context.requestDepth` must be a whole number, 0 or more**, or `httpFetch` is refused. If you
  read it from a request's header, check it there: `NaN` switched the guard against endless calls off.
- **BREAKING: `hash` never returns a weaker digest than it was asked for.** Where there is no WebCrypto, as
  on a page served over plain http, SHA-256 still works and the others are refused. All returned a 32-bit
  number.
- **Text a program builds with `+` holds what it counts.** Built a piece at a time it held twelve times
  that.
- **A call refused for its size costs fuel** for looking at what it was given. It was free, and a program can
  catch the refusal and ask again: a `Set` of a long list ran 25 times slower than its fuel allows for. And
  `Object.assign` takes its fuel as it goes: naming one wide object a thousand times held Node for seconds.
- **Every text counts 32 bytes besides its characters**, a single letter too: a run could hold 4 times
  `maxHeapBytes` in short ones.
- **A value counts while a step moves it.** `list.unshift(other.pop())` near the ceiling could forget what it
  moved, and hold 3.5 times `maxHeapBytes`. So could `splice` and `Object.assign`.
- **What the run's own store and a trace's errors keep counts.** Values given to `storeSet` without a store of
  the host's, and the text of an error in a trace, could be many times `maxHeapBytes`.
- **The VM also measures what a run holds each time it has built a quarter of `maxHeapBytes`**, not only when
  its count reaches the ceiling. A run that builds a lot costs a little more fuel.
- **What the VM itself holds while other steps run counts**, when the program has let go of it: an error or a
  `return` that waits for its `finally`, a loop's item, `reduce`'s value so far, a sub-agent's program. Calls inside each other could hold many times `maxHeapBytes` this way.
- **BREAKING: a sub-agent runs a copy of a program its caller made**, which counts, and costs fuel to make.
  Changing the original while it runs changes nothing. One that holds itself is refused.
- **BREAKING: a reply from `agent.run` whose `error` or `result` can't be read is refused**: a getter, or a field
  of the reply's class. A failure given so was taken for a success. Return `{ result, error, fuelUsed }` as
  plain data. `cache` runs its steps again for an entry like that.
- **A value refused for its size is let go of.** Calls inside each other could each keep one.
- **BREAKING: each step that runs others counts 3 KB while it runs**, about what the engines take. Only deep
  nesting under a small ceiling notices: 170 blocks or calls inside each other reach 1 MB. A ceiling of some
  tens of kilobytes has room for little else.
- **BREAKING: an error that waited for a `finally` reaches the host without its `cause`**, which could be the
  host's own object, of any size. Its message and `op` are as they were.
- **With `trace: true`, a text a name let go of counts once for each step around it**, so a traced program that
  sets a name to a large text inside nested blocks can be refused where an untraced one is not.
- **What `console.log` and `console.warn` keep counts.** With `trace: true` a program could hold any number of
  times `maxHeapBytes` in logged text, and short warnings counted a fraction of their size.
- `Date(d).add(amounts)` costs fuel for each name in `amounts`.
- `JSON.parse` costs fuel for reading its text even when what it would build is refused, and `agentRun`
  refuses a reply whose `error` is a getter.
- A list that was added to at its front or inside counts half as long again, for the room Bun leaves in it.
- **`patternFindAll`, `patternSplit` and `patternReplaceAll` stop at `maxHeapBytes`** as they find matches,
  and each match costs fuel for the memory it takes. `patternReplaceAll` searches twice, and pays for both.
  A pattern that makes lists is stopped there too, as it makes them, and each capture of a match counts.
- **A program nested thousands of blocks deep runs.** Blocks of version 1 overflowed the stack at about 600.
- **`isBlockedUrl` reads more ways to write a private address**, and no longer blocks a name that only
  starts like one, such as `10.example.com`.
- **A trace event's `input` is a copy.** It was the program's own object, so a host that edited one, to
  redact it say, changed what the program did when run again.
- **`agentRun`, `runCode`, `memoize` and `cache` have no timeout of their own.** They had one second, so a
  sub-agent that waited longer failed. The run's `timeoutMs` still ends them, and `timeoutOverrides` applies.
- **Strings that write numbers, and numbers, no longer slow a run on Node.** V8 finds some of them slowly
  in a native Map or Set and while parsing JSON: 16,000 ids that are multiples of 65,536 took 559 ms to
  return, and take 2. A guest Set charges 64 bytes more for each number, or string of up to ten digits, it
  holds. `JSON.parse` of invalid text that holds such a string gives one plain message, not the engine's.
  Parsing JSON made of short records takes about a third longer than it did; its fuel is the same.

### Not in this version: what the compiler will change

This version has no compiler: it came in 0.1.0-rc.1. With tjs-lang 0.14's, these programs still do what each
entry says they **did**. Two matter for safety: write a guard as `if (!ok) { Error('denied') }`, never
`ok || Error('denied')`, and stop a program with `Error()`, not `console.error`.

- **BREAKING: an expression used as a statement runs.** `ok || Error('no')`, `ok && storeSet(…)`
  and `ok ? xs.push(1) : 0` were dropped with a warning, and the program carried on. They now do what
  JavaScript does. A program already compiled is unchanged until you compile it again.
- **BREAKING: `delete` and `void` are refused**, with what to write. `delete o.a` as a statement
  did nothing; elsewhere it failed when the program ran.
- **BREAKING: a callback parameter that `map`, `filter`, `find` or `reduce` doesn't pass is
  refused**, as is one that isn't a plain name. `xs.map((x, i) => i)` read an outer `i` when there was one.
- **A compile error is short whatever the source.** It has at most 900 characters, and repeats at most 120
  of any one word. A long name was repeated whole.
- **BREAKING: `console.error` stops the program**, as `Error()` does and as the docs always
  said. It did nothing. A program already compiled is unchanged until you compile it again.
- **BREAKING: a bare `return` in a callback or a helper gives `undefined`**, and so does a block that ends
  without one, whatever it named a variable. It gave `{}`, or a variable called `result`.
- `Object.assign` as a statement is no longer warned about: it changes its first argument.
- **`console.log` and `console.warn` reach the host** when its VM has `consoleLog` and `consoleWarn` and it
  compiles with `atoms: vm.atoms`: both add to the trace, and `warn` to `warnings`. They did nothing,
  though the docs said they reported. A VM without those atoms ignores them, as before.
