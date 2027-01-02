/**
 * `Eval` and `SafeFunction`: compile a program someone else wrote and run it, in one call.
 *
 * They compile here, in the host, and hand the VM what the compiler wrote: the VM takes no source.
 */

import { addAll } from './add-all'
import { AgentVM, type AgentVMOptions } from '../vm/vm'
import { ATOM_CAPABILITY } from '../vm/atom-capabilities'
import {
  sourceBytesOver,
  DEFAULT_MAX_SOURCE_BYTES,
  unknownOption,
} from '../vm/admission'
import { transpile } from './core'
import { admitsUndefined } from './json-schema'
import { parse, type Import, type Parsed } from './parse'
import { tokenize } from './tokens'
import { TranspileError } from './types'
import { FORBIDDEN_KEYS_SET } from '../forbidden-keys'
import { builtins, systemClock, systemRandom } from '../vm/runtime'
import { BUILTIN_GLOBALS, BUILTIN_OBJECTS } from './emit'

/**
 * The VMs Eval and SafeFunction run on when the caller names no atoms, one per set of
 * capabilities. The key is built from `ATOM_CAPABILITY`'s capability names, so there are
 * finitely many (a table keyed by a caller's own `coreAtoms` list would not be: those VMs are
 * built per call and kept nowhere).
 */
const _vms = new Map<string, AgentVM<Record<string, never>>>()

/**
 * The atoms code gets when its caller names none: the pure core, and each effectful atom
 * whose capability the caller handed over (owner, 2026-12-09). The capability IS the grant.
 * `httpFetch` also comes with `fetchPolicy.domains`, which turns on the VM's own fetch for
 * those domains with no `fetch` capability. An atom that reads no capability (`memoize`, the
 * console atoms) is one the caller names with `coreAtoms`.
 */
function atomsFor(
  capabilities: SafeCapabilities,
  fetchPolicy: FetchPolicy | undefined
): string[] {
  const granted = (capability: string) =>
    (capabilities as Record<string, unknown>)[capability] != null ||
    (capability === 'fetch' &&
      Array.isArray(fetchPolicy?.domains) &&
      fetchPolicy.domains.length > 0)
  return [
    'pure',
    ...Object.entries(ATOM_CAPABILITY)
      .filter(([, needs]) => needs !== null && granted(needs))
      .map(([op]) => op),
  ]
}

/** The VM for a call: the caller's `coreAtoms` exactly, or the atoms its capabilities bring. */
function getVM(
  coreAtoms: AgentVMOptions['coreAtoms'] | undefined,
  capabilities: SafeCapabilities,
  fetchPolicy: FetchPolicy | undefined
): AgentVM<Record<string, never>> {
  if (coreAtoms !== undefined) return new AgentVM({}, { coreAtoms })
  const names = atomsFor(capabilities, fetchPolicy)
  const key = names.join(',')
  let vm = _vms.get(key)
  if (!vm) _vms.set(key, (vm = new AgentVM({}, { coreAtoms: names })))
  return vm
}

/**
 * What code is told when it calls a core atom the call did not bring. With no `coreAtoms`
 * the atoms follow the capabilities, so the remedy is the capability; with `coreAtoms` it is
 * the list.
 */
const missingAtom =
  (coreAtoms: AgentVMOptions['coreAtoms'] | undefined) =>
  (name: string): string | undefined => {
    if (coreAtoms !== undefined)
      return `'${name}' is not among the atoms this call names (coreAtoms). Add it: coreAtoms: ['pure', '${name}'].`
    const needs = (ATOM_CAPABILITY as Record<string, string | null>)[name]
    if (needs === undefined) return undefined
    if (needs === null)
      return `'${name}' is an atom a call has only by name: pass coreAtoms: ['pure', '${name}'] (with coreAtoms, name every atom the code calls).`
    return (
      `'${name}' needs the '${needs}' capability, which this call was not given: pass capabilities: { ${needs} }` +
      (name === 'httpFetch'
        ? ', or set fetchPolicy.domains to use the built-in fetch.'
        : '.')
    )
  }

/**
 * Walk an AST and wrap return values in { __result: value } objects.
 * This lets Eval/SafeFunction return arbitrary values through the VM,
 * which enforces strict object returns for agent composability.
 */
function wrapReturnValues(node: any): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) wrapReturnValues(child)
    return
  }
  if (node.op === 'return' && 'value' in node) {
    node.value = { __result: node.value }
  }
  // A CALLBACK's `return` returns from the callback, not from the snippet, and boxing it
  // handed `map` a `{ __result }` per element: `[1, 2].map(v => { return v * k })` came back
  // `[null, null]`. Only the snippet's own control flow is walked.
  if (CALLBACK_OPS.has(node.op) && !node.loop) return
  // Recurse into steps (seq, scope, loops), branches (if/else), try/catch, etc. `try` and
  // `catch` were missing, so a `return` inside either went unboxed.
  if (node.steps) wrapReturnValues(node.steps)
  if (node.then) wrapReturnValues(node.then)
  if (node.else) wrapReturnValues(node.else)
  if (node.body) wrapReturnValues(node.body)
  if (node.try) wrapReturnValues(node.try)
  if (node.catch) wrapReturnValues(node.catch)
  if (node.finally) wrapReturnValues(node.finally)
}

/** Ops whose `steps` are a callback body, with a `return` of their own — unless marked
 * `loop` (a for...of body, whose `return` IS the snippet's). */
const CALLBACK_OPS = new Set(['map', 'reduce', 'sort', 'memoize', 'cache'])

/**
 * Eval and SafeFunction grant the real clock and random source unless the caller says
 * otherwise (#4091): they are the convenience doors, and `Date.now()` in eval'd code is
 * expected to work. A caller's own `clock`/`random` wins, and passing `undefined` for one
 * withholds it (the key is present, so the default does not fill it in).
 */
function withSystemSources(capabilities: SafeCapabilities): SafeCapabilities {
  return { clock: systemClock, random: systemRandom, ...capabilities }
}

/** Capabilities that can be injected into SafeFunction/Eval */
export interface SafeCapabilities {
  /**
   * HTTP access for the `httpFetch` atom. **Return the response BODY as plain data** — parsed
   * JSON, or text — **not a `Response`**: every capability return crosses a membrane that builds
   * a fresh copy of JSON data plus `Date` before it reaches guest code, and a `Response` is
   * neither, so it is rejected (as are `Map`, `Set`, typed arrays, `RegExp` and `Error`).
   * So `capabilities: { fetch: globalThis.fetch }` never works; wrap it:
   *
   * ```ts
   * fetch: (url, init) =>
   *   fetch(url, { ...init, redirect: 'error', credentials: 'omit' }).then((r) => r.json())
   * ```
   *
   * `init` is chosen by the guest, after the VM admits its shape (http/https, GET/HEAD unless
   * `fetchPolicy.methods` allows more, a closed header list). Your fetch owns the destination:
   * check the hostname, or set `fetchPolicy.domains`.
   *
   * This used to be typed `typeof globalThis.fetch`, which invited exactly that call, and the
   * README's own example made it (0.14.0 docs review). TypeScript cannot forbid it —
   * `Promise<Response>` is assignable to `Promise<unknown>` — so the contract lives here.
   */
  fetch?: (url: string, init?: Record<string, unknown>) => Promise<unknown>
  /** Console for logging */
  console?: Pick<typeof console, 'log' | 'warn' | 'error'>
  /**
   * The clock guest `Date.now()` and `Date()` read (#4091). Granted by default as the real
   * one (`systemClock`); pass your own to control time, or `undefined` to withhold it.
   */
  clock?: { now: () => number }
  /**
   * The random source guest `Math.random()`, `random` and `uuid` read (#4091). Granted by
   * default as `systemRandom`; pass a seeded one to replay a run, or `undefined` to withhold it.
   */
  random?: { next: () => number }
  /** Additional capabilities to expose */
  [key: string]: unknown
}

/**
 * The HOST's fetch policy for a run, kept apart from guest `context` (which becomes guest variables).
 * Forwarded to `vm.run`'s run context: `domains` → `allowedFetchDomains`, `methods` →
 * `allowedFetchMethods`, `headers` → `allowedRequestHeaders`. Without it, `httpFetch` admits GET
 * and HEAD and a closed list of headers; a domain allowlist applies to a host `fetch` only when set.
 * (Before this, Eval and SafeFunction could not declare any of these: rc.2 pre-tag re-review 6.)
 */
export interface FetchPolicy {
  domains?: string[]
  methods?: string[]
  headers?: string[]
  /** Allow loopback/private destinations an allowlist names (#3991). Off unless `true`. */
  privateNetwork?: boolean
}

/** The run context a FetchPolicy becomes. */
function fetchContext(
  policy: FetchPolicy | undefined
): Record<string, unknown> | undefined {
  if (!policy) return undefined
  return {
    ...(policy.domains && { allowedFetchDomains: policy.domains }),
    ...(policy.methods && { allowedFetchMethods: policy.methods }),
    ...(policy.headers && { allowedRequestHeaders: policy.headers }),
    ...(policy.privateNetwork === true && { allowPrivateNetwork: true }),
  }
}

/**
 * Every name used as an IDENTIFIER in a parsed program — references and bindings, including
 * inside template interpolations. Not a non-computed member property (`a.config`) or object
 * key (`{ config: 1 }`), which name no variable, and never a string literal. Iterative, so a
 * deeply nested (but size-capped) program cannot overflow the stack.
 */
function identifiersIn(program: unknown): Set<string> {
  const names = new Set<string>()
  const stack: any[] = [program]
  while (stack.length) {
    const n = stack.pop()
    if (!n || typeof n !== 'object') continue
    if (Array.isArray(n)) {
      for (const x of n) stack.push(x)
      continue
    }
    if (n.type === 'Identifier') names.add(n.name)
    for (const k of Object.keys(n)) {
      if (k === 'loc' || k === 'start' || k === 'end') continue
      if (
        !n.computed &&
        ((n.type === 'MemberExpression' && k === 'property') ||
          (n.type === 'Property' && k === 'key' && !n.shorthand))
      )
        continue
      const v = n[k]
      if (v && typeof v === 'object') stack.push(v)
    }
  }
  return names
}

/** Names a context key may never rebind: global values and the VM's builtins. */
const SHADOW_PROOF = new Set([
  'NaN',
  'Infinity',
  'undefined',
  'globalThis',
  'arguments',
  'eval',
  ...BUILTIN_OBJECTS,
  ...BUILTIN_GLOBALS,
])
/** The lines and the function a snippet is put in, taken back out of an error's place. */
function atItsOwnLine(e: unknown, code: string): unknown {
  if (!(e instanceof TranspileError)) return e
  // (one in a library is where it says)
  if (e.filename !== undefined && e.filename !== '<source>') return e
  const last = code.split('\n').length
  const line = e.line - 1
  const at =
    line > last
      ? { line: last, column: code.length - code.lastIndexOf('\n') - 1 }
      : { line, column: e.column }
  return new TranspileError(e.bareMessage, at, code)
}

/** Only the function it was put in: text that closes it and opens another is no snippet. */
function parseWrapped(source: string, inner: number): Parsed {
  const parsed = parse(source)
  const { body } = parsed.ast
  const fn: any = body[0]
  if (
    body.length !== 1 ||
    fn.body.body.length !== inner ||
    fn.end !== source.length
  )
    throw parsed.errorAt(source.length, "Unexpected '}'")
  return parsed
}

/** Statements that begin with imports: those, and the text with spaces in their place, so that each keeps its own. */
function withoutImports(code: string): { imports: Import[]; rest: string } {
  let first
  try {
    first = tokenize(code).tokens
  } catch {
    // (said where the whole is read)
  }
  if (
    first?.[0].text !== 'import' ||
    first[0].kind !== 'name' ||
    first[1].text === '('
  )
    return { imports: [], rest: code }
  const { imports, ast } = parse(code, undefined, true)
  const rest =
    Array.from(code.slice(0, ast.end), (c) =>
      c === '\n' || c === '\r' ? c : ' '.repeat(c.length)
    ).join('') + code.slice(ast.end)
  return { imports, rest }
}
/** The same imports, of a source that has `code` `by` characters further on. */
const movedBy = (by: number, imports: Import[]): Import[] =>
  imports.map((each) => ({
    ...each,
    start: each.start + by,
    names: each.names.map((name) => ({ ...name, start: name.start + by })),
  }))

const ENTRY = '__eval'

/** A snippet as the program that gives its value: one expression, or statements that `return` it. */
function parseSnippet(whole: string): { source: string; parsed: Parsed } {
  const { imports, rest: code } = withoutImports(whole)
  const made = parseStatements(code)
  const { source, parsed } = made
  addAll(parsed.imports, movedBy(source.indexOf('\n') + 1, imports))
  return made
}
function parseStatements(code: string): { source: string; parsed: Parsed } {
  const expression = `function ${ENTRY}() { return (\n${code}\n) }`
  try {
    return { source: expression, parsed: parseWrapped(expression, 1) }
  } catch (notOne) {
    // Statements stand in a block of their own, so that they may declare a name an argument has.
    const statements = `function ${ENTRY}() { {\n${code}\n} }`
    let returns = false
    try {
      returns = tokenize(code).tokens.some(
        (t) => t.kind === 'name' && t.text === 'return'
      )
      const parsed = parseWrapped(statements, 1)
      if (returns) return { source: statements, parsed }
    } catch (e) {
      throw atItsOwnLine(returns ? e : notOne, code)
    }
    throw new TranspileError(
      'These are statements, and none of them says what to give back: end with `return …`',
      { line: 1, column: 0 },
      code
    )
  }
}

/** Is it a whole program, whose last function is what runs, or a snippet? */
function isProgram(code: string): boolean {
  let first
  try {
    first = tokenize(code).tokens
  } catch {
    return false
  }
  const word = (i: number) =>
    first[i]?.kind === 'name' ? first[i].text : undefined
  if (word(0) === 'interface' || (word(0) === 'type' && word(1) !== undefined))
    return true
  // It has a function of its own, a statement outside every bracket. (A snippet has none: AJS has no function
  // inside a function.) Constants and comments may come first
  let depth = 0
  return first.some((t, i) => {
    if (t.kind === 'template') {
      // a piece of it, from one hole to the next
      depth += (t.tail ? 0 : 1) - (t.head ? 0 : 1)
      return false
    }
    if (t.kind === 'punct') {
      if ('([{'.includes(t.text)) depth++
      else if (')]}'.includes(t.text)) depth--
      return false
    }
    if (depth !== 0 || word(i) !== 'function') return false
    const before = first[word(i - 1) === 'async' ? i - 2 : i - 1]
    const opening = word(i - 1) === 'async' ? first[i - 1] : t
    return (
      !before ||
      (before.kind === 'punct' &&
        (before.text === ';' || before.text === '}')) ||
      (opening.newline && before.text !== '=' && before.text !== '=>')
    )
  })
}

/** The program gives its result in a box, so that it may be any value and not only an object. */
function boxResult(ast: any, admitsNothing: boolean): void {
  wrapReturnValues(ast)
  if (ast.outputSchema)
    ast.outputSchema = {
      type: 'object',
      properties: { __result: ast.outputSchema },
      additionalProperties: false,
      ...(!admitsNothing && { required: ['__result'] }),
    }
}

/** Options for Eval */
export interface EvalOptions {
  /**
   * What to run: a program (`function total(rate: number, order: Order): Quote { … }`, its last function),
   * one expression, or statements that `return` a value.
   */
  code: string
  /**
   * By name: what the program's last function takes, checked against its types, or the variables a snippet
   * may read.
   */
  args?: Record<string, unknown>
  /** The same as `args`, by the name tjs-lang has for it. */
  context?: Record<string, unknown>
  /**
   * Types the code may use by name, each a JSON Schema or what tosijs-schema builds: `{ Order, Quote }`.
   * What a program says it takes is its own claim: check what you must rely on yourself too.
   */
  schemas?: Record<string, unknown>
  /**
   * What the code may `import` from, by name, each the source of a library: `{ money: 'export function …' }`.
   * Yours, not the sender's: `maxSourceBytes` doesn't count it.
   */
  libraries?: Record<string, string>
  /** Fuel budget (default: 1000) */
  fuel?: number
  /** Timeout in milliseconds, for the whole run (default: a minute, or more where an atom may take longer) */
  timeoutMs?: number
  /** Nested levels a value may have crossing in or out (`vm.run`'s `maxDepth`; default 2,000) */
  maxDepth?: number
  /** Keys and list items in one schema (`vm.run`'s `maxSchemaSize`; default 10,000) */
  maxSchemaSize?: number
  /** Schemas inside each other (`vm.run`'s `maxSchemaDepth`; default 32) */
  maxSchemaDepth?: number
  /** Characters in a key (`vm.run`'s `maxKeyLength`; default 256) */
  maxKeyLength?: number
  /** Characters of a console message that are kept (`vm.run`'s `maxConsoleLength`; default 512) */
  maxConsoleLength?: number
  /** The most a program may hold at once, in bytes (`vm.run`'s `maxHeapBytes`; default 24 MB). */
  maxHeapBytes?: number
  /** Capabilities to inject (fetch, console, etc.) */
  capabilities?: SafeCapabilities
  /**
   * Which core atoms the code may call (`AgentVMOptions.coreAtoms`). Leave it out and the
   * atoms follow the capabilities: the pure core, plus each atom whose capability you pass
   * (`fetch` brings `httpFetch`, `llm` brings `llmPredict`, the random source granted by
   * default brings `random` and `uuid`; the table is `ATOM_CAPABILITY`). Pass it and it is the
   * whole answer, as for `AgentVM`: use it to narrow, or to name an atom that reads no
   * capability (`memoize`, the console atoms). Since 0.15 (#5018).
   */
  coreAtoms?: AgentVMOptions['coreAtoms']
  /** The host's fetch policy for the run (see FetchPolicy); never visible to guest code. */
  fetchPolicy?: FetchPolicy
  /**
   * The most source taken, in bytes, refused BEFORE it is compiled (default 8 KB, `DEFAULT_MAX_SOURCE_BYTES`):
   * `fuel` and `timeoutMs` begin when the program runs. `0` for no limit, for source you trust.
   */
  maxSourceBytes?: number
  /**
   * Maximum bytes of ARGUMENT data accepted (default 4MB — `DEFAULT_ARGS_MAX_BYTES`). Context
   * values / arguments are copied into the sandbox before any code runs, so they are capped
   * like source. Strings count two bytes per character. Raise it only for trusted data.
   */
  argsMaxBytes?: number
}

export { DEFAULT_MAX_SOURCE_BYTES }

/** What both take. An option we don't know is refused: a limit that is misspelt, or isn't one, was ignored. */
const SHARED_OPTIONS = {
  schemas: true,
  libraries: true,
  fuel: true,
  timeoutMs: true,
  maxDepth: true,
  maxSchemaSize: true,
  maxSchemaDepth: true,
  maxKeyLength: true,
  maxConsoleLength: true,
  maxHeapBytes: true,
  capabilities: true,
  coreAtoms: true,
  fetchPolicy: true,
  maxSourceBytes: true,
  argsMaxBytes: true,
} as const
const EVAL_OPTIONS: Record<keyof Required<EvalOptions>, true> = {
  ...SHARED_OPTIONS,
  code: true,
  args: true,
  context: true,
}
const SAFE_FUNCTION_OPTIONS: Record<keyof Required<SafeFunctionOptions>, true> =
  {
    ...SHARED_OPTIONS,
    body: true,
    params: true,
    returns: true,
  }
function knowsOptions(what: string, options: object, known: object): void {
  const wrong = unknownOption(options, Object.keys(known))
  if (wrong) throw new Error(`${what}: ${wrong}`)
}

/**
 * Refuses source over the limit before anything reads it. Bytes, not `length`: they are what a sender sends.
 */
function checkSourceSize(code: string, max: number, what: string): void {
  const bytes = sourceBytesOver(code, max)
  if (bytes !== null) {
    throw new Error(
      `${what} is ${bytes} bytes, over the ${max}-byte limit. Transpilation runs BEFORE ` +
        `fuel and timeout apply, so oversized source is refused rather than metered. ` +
        `Raise or disable it with maxSourceBytes if the source is trusted.`
    )
  }
}

/**
 * Safely evaluate code in a sandboxed VM with fuel metering
 */
export async function Eval(options: EvalOptions): Promise<{
  result: unknown
  fuelUsed: number
  error?: { message: string }
}> {
  const {
    code,
    args: given,
    context,
    schemas,
    libraries,
    fuel = 1000,
    timeoutMs,
    maxDepth,
    maxSchemaSize,
    maxSchemaDepth,
    maxKeyLength,
    maxConsoleLength,
    maxHeapBytes,
    capabilities = {},
    maxSourceBytes = DEFAULT_MAX_SOURCE_BYTES,
    argsMaxBytes,
    fetchPolicy,
    coreAtoms,
  } = options

  try {
    // First, and inside the try: nothing looks at the source before its length is known, and `Eval` gives an
    // error rather than throwing one.
    knowsOptions('Eval', options, EVAL_OPTIONS)
    if (typeof code !== 'string') throw new Error('Eval code must be a string')
    checkSourceSize(code, maxSourceBytes, 'Eval source')
    const granted = withSystemSources(capabilities)
    const vm = getVM(coreAtoms, granted, fetchPolicy)
    const input = { ...context, ...given }
    const compile = (source: string, parsed?: Parsed, globals?: string[]) =>
      transpile(source, {
        parsed,
        atoms: vm.atoms as any,
        missingAtom: missingAtom(coreAtoms),
        globals,
        schemas,
        libraries,
        anyResult: true,
      })

    let ast: any
    let args: Record<string, unknown> = input
    if (isProgram(code)) {
      const made = compile(code)
      ast = made.ast
      const { returns } = made.signature
      boxResult(ast, !returns || admitsUndefined(returns))
    } else {
      const { source, parsed } = parseSnippet(code)
      // The arguments become variables by name, and only the ones the code reads: never as text, and never
      // one named like a builtin (`Math`) or a global value, which stored code relies on.
      const used = identifiersIn(parsed.ast)
      for (const each of parsed.imports)
        for (const name of [each.all, ...each.names.map((n) => n.local)])
          used.delete(name!)
      const keys = Object.keys(input).filter(
        (k) =>
          used.has(k) &&
          !FORBIDDEN_KEYS_SET.has(k) &&
          !SHADOW_PROOF.has(k) &&
          !(k in builtins)
      )
      try {
        ast = compile(source, parsed, keys).ast
      } catch (e) {
        throw atItsOwnLine(e, code)
      }
      boxResult(ast, true)
      if (keys.length) ast.steps.unshift({ op: 'varsImport', keys })
      args = Object.fromEntries(keys.map((key) => [key, input[key]]))
    }
    const vmResult = await vm.run(ast, args, {
      fuel,
      timeoutMs,
      maxDepth,
      maxSchemaSize,
      maxSchemaDepth,
      maxKeyLength,
      maxConsoleLength,
      maxHeapBytes,
      capabilities: granted,
      argsMaxBytes,
      context: fetchContext(fetchPolicy),
    })

    // Unwrap the boxed result
    const raw = vmResult.result
    const result =
      raw && typeof raw === 'object' && '__result' in raw ? raw.__result : raw

    return {
      result,
      fuelUsed: vmResult.fuelUsed,
      error: vmResult.error
        ? { message: vmResult.error.message || String(vmResult.error) }
        : undefined,
    }
  } catch (err: any) {
    return {
      result: undefined,
      fuelUsed: fuel,
      error: { message: err.message || String(err) },
    }
  }
}

/** Options for SafeFunction */
export interface SafeFunctionOptions {
  /** The statements of the function, which `return` its value */
  body: string
  /** Its parameters, in order, each a name with or without its type: `['rate: number', 'order: Order']` */
  params?: string[]
  /** The type of what it returns: `'Quote'` */
  returns?: string
  /** Types it may use by name, as for `Eval` */
  schemas?: Record<string, unknown>
  /** What the body may `import` from, above its statements, as for `Eval` */
  libraries?: Record<string, string>
  /** Fuel budget per invocation (default: 1000) */
  fuel?: number
  /** Timeout in milliseconds, for the whole run (default: a minute, or more where an atom may take longer) */
  timeoutMs?: number
  /** Nested levels a value may have crossing in or out (`vm.run`'s `maxDepth`; default 2,000) */
  maxDepth?: number
  /** Keys and list items in one schema (`vm.run`'s `maxSchemaSize`; default 10,000) */
  maxSchemaSize?: number
  /** Schemas inside each other (`vm.run`'s `maxSchemaDepth`; default 32) */
  maxSchemaDepth?: number
  /** Characters in a key (`vm.run`'s `maxKeyLength`; default 256) */
  maxKeyLength?: number
  /** Characters of a console message that are kept (`vm.run`'s `maxConsoleLength`; default 512) */
  maxConsoleLength?: number
  /** The most a program may hold at once, in bytes (`vm.run`'s `maxHeapBytes`; default 24 MB). */
  maxHeapBytes?: number
  /** Capabilities to inject (fetch, console, etc.) */
  capabilities?: SafeCapabilities
  /**
   * Which core atoms the code may call (`AgentVMOptions.coreAtoms`). Leave it out and the
   * atoms follow the capabilities: the pure core, plus each atom whose capability you pass
   * (`fetch` brings `httpFetch`, `llm` brings `llmPredict`, the random source granted by
   * default brings `random` and `uuid`; the table is `ATOM_CAPABILITY`). Pass it and it is the
   * whole answer, as for `AgentVM`: use it to narrow, or to name an atom that reads no
   * capability (`memoize`, the console atoms). Since 0.15 (#5018).
   */
  coreAtoms?: AgentVMOptions['coreAtoms']
  /** The host's fetch policy for the run (see FetchPolicy); never visible to guest code. */
  fetchPolicy?: FetchPolicy
  /** Max bytes of `body` accepted, refused before transpilation. See EvalOptions. */
  maxSourceBytes?: number
  /**
   * Maximum bytes of ARGUMENT data accepted (default 4MB — `DEFAULT_ARGS_MAX_BYTES`). Context
   * values / arguments are copied into the sandbox before any code runs, so they are capped
   * like source. Strings count two bytes per character. Raise it only for trusted data.
   */
  argsMaxBytes?: number
}

/**
 * Create a reusable sandboxed function with fuel metering
 */
export async function SafeFunction(options: SafeFunctionOptions): Promise<
  (...args: unknown[]) => Promise<{
    result: unknown
    fuelUsed: number
    error?: { message: string }
  }>
> {
  const {
    body,
    params = [],
    returns,
    schemas,
    libraries,
    fuel = 1000,
    timeoutMs,
    maxDepth,
    maxSchemaSize,
    maxSchemaDepth,
    maxKeyLength,
    maxConsoleLength,
    maxHeapBytes,
    capabilities = {},
    maxSourceBytes = DEFAULT_MAX_SOURCE_BYTES,
    argsMaxBytes,
    fetchPolicy,
    coreAtoms,
  } = options

  knowsOptions('SafeFunction', options, SAFE_FUNCTION_OPTIONS)
  const granted = withSystemSources(capabilities)
  const vm = getVM(coreAtoms, granted, fetchPolicy)

  const head = `function __safeFn(${params.join(', ')})${
    returns === undefined ? '' : `: ${returns}`
  } {\n`
  // of the whole: `params` are source too
  checkSourceSize(`${head}${body}\n}`, maxSourceBytes, 'SafeFunction source')
  const { imports, rest } = withoutImports(body)
  const source = `${head}${rest}\n}`
  const parsed = parse(source)
  addAll(parsed.imports, movedBy(head.length, imports))
  const [fn, more] = parsed.ast.body as any[]
  if (more || fn.end !== source.length)
    throw parsed.errorAt(source.length, "Unexpected '}'")
  const names = fn.params.map((param: any) => {
    const target = param.type === 'AssignmentPattern' ? param.left : param
    if (target.type !== 'Identifier')
      throw parsed.errorAt(
        param.start,
        'A parameter of a SafeFunction is a name: take the object apart in the body'
      )
    return target.name as string
  })
  const { ast, signature } = transpile(source, {
    parsed,
    atoms: vm.atoms as any,
    missingAtom: missingAtom(coreAtoms),
    schemas,
    libraries,
    anyResult: true,
  })
  boxResult(ast, !signature.returns || admitsUndefined(signature.returns))

  return async (...args: unknown[]) => {
    const context: Record<string, unknown> = {}
    // one that isn't given is absent, so that its default holds
    for (let i = 0; i < names.length; i++)
      if (i < args.length) context[names[i]] = args[i]

    try {
      const vmResult = await vm.run(ast, context, {
        fuel,
        timeoutMs,
        maxDepth,
        maxSchemaSize,
        maxSchemaDepth,
        maxKeyLength,
        maxConsoleLength,
        maxHeapBytes,
        capabilities: granted,
        argsMaxBytes,
        context: fetchContext(fetchPolicy),
      })

      // Unwrap the boxed result
      const raw = vmResult.result
      const result =
        raw && typeof raw === 'object' && '__result' in raw ? raw.__result : raw

      return {
        result,
        fuelUsed: vmResult.fuelUsed,
        error: vmResult.error
          ? { message: vmResult.error.message || String(vmResult.error) }
          : undefined,
      }
    } catch (err: any) {
      return {
        result: undefined,
        fuelUsed: fuel,
        error: { message: err.message || String(err) },
      }
    }
  }
}
