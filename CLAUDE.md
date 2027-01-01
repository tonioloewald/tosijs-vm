# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.
Read `AGENTS.md` for the shared ecosystem
practices; this file wins where they differ.

## What this is

**tosijs-vm** runs a program someone else wrote, with only what the host hands it. It was the AJS
virtual machine in [tjs-lang](https://github.com/tonioloewald/tjs-lang), and moved here on 2026-12-27.
tosijs-schema's computed types and the rest of the ecosystem's security model stand on it, so it has
one goal, in the owner's words: *"I want AJS, and specifically the AST-executing virtual machine, to be
rock solid."*

The plan is board card [#5978](https://virta.tosijs.net/?5978): the VM, then the compiler, then the projects that
use the old VM move here.

## Rules that are decided

1. **The VM is correct and safe; the compiler is friendly** (owner, 2026-10-03). The VM runs a program as
   written and owes nobody a helpful message. Preventing bad code and explaining the fix is the
   compiler's job. Don't add parameter checks or teaching errors to `src/vm`.
2. **Time is the host's** (owner, 2026-12-27). The VM promises confinement, right answers, bounded memory
   and that every run ends. Fuel limits steps, not time. A slow case is an ordinary bug, unless a small
   default input can stall a run for minutes.
3. **No dependencies.** tosijs-schema is meant to stand on this package. `ast-entry.test.ts` walks the
   imports.
4. **The VM holds no parser, and nothing in the package builds code from text** (no `eval`, no
   `new Function`). `ast-entry.test.ts` and `eval-no-transpile-execution.test.ts`.
5. **The stored format is a promise.** A program compiled by any version since `$ajs: 1` keeps its
   meaning. `src/vm/ast-fixtures` freezes it; a change to what the compiler writes appears there as a
   diff someone reviews.
6. **Correct beats fast, and breaking towards correct is fine.** Say BREAKING.
7. **"It was like that before" is no reason to leave a defect.**
8. **An absurd payload is refused, not priced** (owner, 2027-01-01). When an attack rests on a size no honest program
   has, add a hard limit, checked before anything reads, measures or builds from it. What could catch an honest user is
   a generous run option, and the error names it (`maxSchemaSize`). A limit on the program itself is fixed
   (`program-limits.ts`), so that a stored program runs the same everywhere.

## Working on the VM

`src/vm/runtime.ts` is the security-critical file. Before touching a budget, an atom or a method, read
[docs/vm-budgets.md](docs/vm-budgets.md). The rules it explains:

- Nothing allocates before it is charged; every byte that outlives its step is charged where it becomes
  reachable; everything that holds a program's values across nested steps is a root.
- A value crossing to or from the host is a copy the VM builds from what it read. A getter is never run.
- Where a program's text goes to code we don't own (the engine's `normalize`, the URL parser), it is
  bounded by LENGTH and charged the worst measured for that length. Don't replace a limit with a price.
- A new method, atom, native call, collection or guest-keyed write is on a list some test parses. The
  test fails until you add it there with the reason it is safe. Don't widen a bound or add an entry to
  make a test pass without asking what it found.

Read a test file's header before editing it, for what it guards. If one goes red, the change broke a promise:
updating the expectation is almost always wrong.

- **A bug gets a failing test first.** Build it from `transpile()` output wherever the compiler can
  express the program; hand-build only what it can't, and say so in the row.
- **Both engines.** V8 and JavaScriptCore differ in what is slow and what hashes. A row that measures
  runs on Bun and in a real `node` against `dist/`, so build first.
- **A pace is judged with `withinPace`** (`src/vm/pace-verdict.probe.ts`), never by comparing a clock with
  a ceiling yourself. GitHub's runner is too uneven to judge it; there the rows run and are not judged.
- **Unfixed weaknesses are not described in public** until a fix is released: not in commits, cards or
  tests. This repo is public.

## How a run works

`transpile()` (`src/ajs/core.ts`) or the builder writes a program as JSON, and `AgentVM.run`
(`src/vm/vm.ts`) runs it:

1. `admitRunOptions` (`admission.ts`) checks the budgets, `checkAstVersion` the format, and the arguments
   cross the **membrane** (`membraneValueFrom`), the copier every value to or from the host goes through.
2. Steps run as **atoms**, each made by `defineAtom` in `runtime.ts`: control flow, IO, VM services.
   Expressions inside a step go through `evaluateExpr` instead, and a method call there goes through the
   typed method table, which holds its operand types, allocation bound and work.
3. Both pay through `allocate()` and the run's fuel. A program's failure comes back as `error` in what `run`
   returns; `run` throws only for a host's mistake, such as a bad option.

Two formats are live. **Version 2**, from the compiler, writes data operations as method calls.
**Version 1**, from the builder and old stored programs, has an atom for each (`split`, `push`), over the
same gated primitives. A fix to one path usually needs checking on the other.

The VM checks schemas with its own code (`schema-check.ts`, `schema-kit.ts`), because tosijs-schema can't
be imported (rule 3). It is a dev dependency so that tests can hold the two to the same answers.

Comments and docs that cite a path missing here (`docs/reviews/…`, `lang/…`, `docs/vm-package.md`) mean
tjs-lang's, not a file someone deleted.

## Layout

- `src/vm/`: the VM. `public.ts` is the whole public surface, a written list.
- `src/ajs/`: the compiler, from source to a program: `tokens.ts` → `parse.ts` (ESTree, with types) → `link.ts`
  (copies in what a program imports) → `types-of.ts`
  (contracts) → `lower.ts` (common forms as simpler ones) → `emit.ts`. No regular expressions (owner, 2026-12-31): a scan that keeps its state, or
  tosijs-pattern. `corpus/` holds the 189 programs tjs-lang's documentation showed.
- `src/pattern/`: `tosijs-vm/pattern`, text search atoms written on the public surface, as a host's are.
- `site/`: the doc site, https://vm.tosijs.net. `gh workflow run pages.yml` deploys it, and so does a
  release tag.
- `grok/`: asks a model that is told nothing about AJS for TypeScript, and counts what AJS refuses. Run it
  before and after a change to the language (owner, 2026-12-28). `grok/results/` holds the readings.
- `src/builder.ts`: the fluent builder (`vm.Agent`); it writes version 1.

## Commands

```sh
bun run build               # dist/ast.js, dist/pattern.js, types; dist/test/ for the Node rows. FIRST
bun test                    # the suite, about 10 minutes. Run nothing heavy beside it: some rows are timed
bun run typecheck
bun run format              # prettier; format:check looks
bun run site                # the doc site into .site/; --serve also serves it. docs/ is its SOURCE
bun run build:emoji-ranges  # and build:identifier-ranges: tables from the engine's Unicode data
bun run release:ready       # records a run of the suite; commit it alone, tag that
```

One file, or one test:

```sh
bun test src/vm/ast-fixtures.test.ts
bun test src/vm/ast-fixtures.test.ts -t 'v1'
```

- **Without `dist/`, Node rows skip or pass locally** and fail only in CI. With a stale one they test old
  code. Rebuild after changing `src`.
- `typecheck` doesn't cover `*.test.ts`.
- `HOSTILE_PACE_ONLY=<regex>` narrows `hostile-pace.test.ts` to some rows. `FUZZ_SEED`/`FUZZ_N`
  (`guest-fuzz`), `SCHEMA_SEED`/`SCHEMA_N` (`schema-check`), `ANSWERS_SEED`/`ANSWERS_N` (`js-answers`) and
  `MEMORY_SEED`/`MEMORY_N` (`memory-search`) replay or widen the generated cases.
- `UPDATE_AST_FIXTURES=1` and `UPDATE_CORE_ATOM_INPUTS=1`, each with its own test file, regenerate
  `ast-fixtures/v2.json` and `core-atom-inputs.ts`. Read the diff. `v1.json` and
  `v2-0.14.1.json` are frozen: never regenerate them.

A pre-commit hook runs the typecheck and Prettier. Never bypass it with `--no-verify`.

**Commit to `main`; no pull requests** (owner, 2026-12-28), until tasks run in parallel in this repo. One
card per commit, and push once the full suite passes here. If CI then goes red, fix that first. Use a
local branch only for what must not land yet: unfinished work, a change waiting on the owner, or a
security fix that stays private until its release.

Work is tracked on the **Virta board**.
