/**
 * What the compiler takes, gives and says.
 */

import type { SeqNode } from '../builder'

// ============================================================================
// Type System Types
// ============================================================================

/** What a type written in a program means (`types-of.ts`). */
export interface TypeDescriptor {
  /** of a `catch`'s name: it holds the error's message */
  caught?: true
  /** @internal It was given what was caught, and may hold something else. */
  mayBeCaught?: true
  /** @internal A member an error has was read of it. */
  readAsError?: true
  kind:
    | 'string'
    | 'number'
    | 'integer'
    | 'non-negative-integer'
    | 'boolean'
    | 'null'
    | 'undefined'
    | 'any'
    | 'array'
    | 'object'
    /** `Record<string, T>`: any names, each with a value of `items` */
    | 'record'
    | 'union'
    /** `'a' | 'b'`: one of `values` */
    | 'literal-union'
    /** a type the host named in `schemas`: `schema` is its JSON Schema */
    | 'schema'
  /** of an array or a record */
  items?: TypeDescriptor
  /** of an object: its members */
  shape?: Record<string, TypeDescriptor>
  /** of a union */
  members?: TypeDescriptor[]
  values?: unknown[]
  schema?: object
  /** a variable that a call on this name built: a `Set` has other methods than a list */
  madeBy?: 'Set' | 'Schema'
}

/** A parameter of the entry function, or a member of the object it takes apart. */
export interface ParameterDescriptor {
  name: string
  type: TypeDescriptor
  required: boolean
  default?: any
  description?: string
  /** Checked, and not a variable of the program: `({ a }: { a: string; b: string })` says b */
  unread?: boolean
  /** where it stands */
  loc?: { start: number; end: number }
}

/** Describes a function's complete signature */
export interface FunctionSignature {
  name: string
  description?: string
  parameters: Record<string, ParameterDescriptor>
  returns?: TypeDescriptor
}

// ============================================================================
// Transpiler Options and Results
// ============================================================================

/** Options for the transpile function */
export interface TranspileOptions {
  /** @internal What `parse(source)` gave, when the caller has it already. */
  parsed?: unknown
  /** @internal The caller boxes the result (`Eval`), so it need not be an object. */
  anyResult?: boolean
  /**
   * Refuse source over this many bytes BEFORE parsing it (default: no cap — trusted source).
   * Set it when transpiling UNTRUSTED source in-process: compiling runs before any budget. `DEFAULT_MAX_SOURCE_BYTES` (8KB) is the value
   * the VM's own entries use. Better still, transpile on the caller's side or in a worker.
   */
  maxSourceBytes?: number
  /**
   * The host's atoms (e.g. `vm.atoms`). Each atom call is checked against its declared
   * `inputSchema` (input names and required inputs), so a bad parameter fails HERE, with a message,
   * rather than running. Core atoms are checked without this; pass it for your own atoms.
   */
  atoms?: Record<string, { op: string; inputSchema?: unknown }>
  /**
   * What to say when the source calls a core atom that `atoms` (a VM's whole set) lacks. The
   * default names `coreAtoms`; `Eval` and `SafeFunction` name the capability instead, because
   * there the atoms follow the capabilities. Return `undefined` for the default.
   */
  missingAtom?: (name: string) => string | undefined
  /**
   * Compile-time builders, by the name the source uses: `{ pattern }` from tosijs-pattern. A
   * call chain on one whose arguments are all written out (`pattern.text('$').number()`) is RUN
   * by the transpiler, and what it builds (its `toJSON()`) is written into the agent as data;
   * a `const` built this way can be used in building another. The builder never reaches the
   * VM. See `src/ajs/builders.ts`.
   *
   * This runs the builder's code on what the source says: if the source is not yours, hand it
   * only builders that are safe on untrusted input.
   */
  builders?: Record<string, unknown>
  /**
   * Names the HOST puts in scope without a declaration in the source, such as `Eval`'s context
   * keys. A read of any other undeclared name is a transpile error (#4002).
   */
  globals?: readonly string[]
  /**
   * Types the source may use by name, each a JSON Schema or what tosijs-schema builds:
   * `{ Order }` for `function f(order: Order)`. They are written into the program as its contract.
   */
  schemas?: Record<string, unknown>
  /**
   * What the source may `import` from, by name, each the source of a library: `{ money: 'export function …' }`.
   * What the program uses is copied into it when it is compiled, and nothing is loaded when it runs.
   */
  libraries?: Record<string, string>
  /** Filename for error messages */
  filename?: string
}

/** Result of transpilation */
export interface TranspileResult {
  /** The Agent99 AST */
  ast: SeqNode
  /** The function signature with types */
  signature: FunctionSignature
  /** Warnings (non-fatal issues) */
  warnings: TranspileWarning[]
}

/** A non-fatal warning during transpilation */
export interface TranspileWarning {
  message: string
  line: number
  column: number
  source?: string
}

// ============================================================================
// Error Types
// ============================================================================

/** Base class for transpiler errors with source location */
/** A message repeats a word of the source no longer than this, and is no longer than that. */
const WORD_CHARS = 120
const MESSAGE_CHARS = 900

/**
 * A refusal's message, kept short whatever the source: a host may show it, log it or hand it to a
 * model, and a program may hold a name as long as itself (#4952).
 */
function briefly(message: string): string {
  if (message.length <= WORD_CHARS) return message
  let out = ''
  let word = 0
  for (let i = 0; i < message.length && out.length < MESSAGE_CHARS; i++) {
    const c = message[i]
    word = c === ' ' || c === '\n' ? 0 : word + 1
    if (word <= WORD_CHARS) out += c
    else if (word === WORD_CHARS + 1) out += '…'
  }
  return out.length < MESSAGE_CHARS ? out : out + '…'
}

export class TranspileError extends Error {
  line: number
  column: number
  source?: string
  filename?: string
  /** The message without the ` at file:line:column` suffix `message` carries. */
  bareMessage: string
  /**
   * The diagnostic code (`src/ajs/diagnostics.ts`) when the site names one, such as `var`
   * or `date-object`; a reporter falls back to `syntax-error` / `compile-error`.
   */
  code?: string

  constructor(
    message: string,
    location: { line: number; column: number },
    source?: string,
    filename?: string
  ) {
    const loc = `${filename || '<source>'}:${location.line}:${location.column}`
    message = briefly(message)
    super(`${message} at ${loc}`)
    this.name = 'TranspileError'
    this.bareMessage = message
    this.line = location.line
    this.column = location.column
    this.source = source
    this.filename = filename
  }
}

/** Syntax error during parsing */
export class SyntaxError extends TranspileError {
  constructor(
    message: string,
    location: { line: number; column: number },
    source?: string,
    filename?: string
  ) {
    super(message, location, source, filename)
    this.name = 'SyntaxError'
  }

  /**
   * Format the error with source context for better debugging
   * Shows the problematic line with a caret pointing to the error location
   */
  formatWithContext(contextLines = 2): string {
    if (!this.source) return this.message

    const lines = this.source.split('\n')
    const errorLine = this.line - 1 // 0-indexed
    const startLine = Math.max(0, errorLine - contextLines)
    const endLine = Math.min(lines.length - 1, errorLine + contextLines)

    const output: string[] = []
    const lineNumWidth = String(endLine + 1).length

    // Add context before
    for (let i = startLine; i <= endLine; i++) {
      const lineNum = String(i + 1).padStart(lineNumWidth)
      const marker = i === errorLine ? '>' : ' '
      output.push(`${marker} ${lineNum} | ${lines[i]}`)

      // Add caret pointing to error column
      if (i === errorLine) {
        const caretPadding = ' '.repeat(lineNumWidth + 4 + this.column)
        output.push(`${caretPadding}^ ${this.message.split(' at ')[0]}`)
      }
    }

    return output.join('\n')
  }
}

// ============================================================================
// Transform Context
// ============================================================================

/** Context passed through the transformer */
export interface TransformContext {
  /** Current scope depth */
  depth: number
  /** Variables declared in current scope with their types */
  locals: Map<string, TypeDescriptor>
  /** Which of this scope's `locals` are `const`: assigning one is refused (#4107) */
  consts?: Set<string>
  /**
   * This scope's `const`s that a compile-time builder built (`options.builders`), with the
   * LIVE value each was built as, so that a later chain can use one as a piece.
   */
  built?: Map<string, unknown>
  /** Builder calls made so far for this source, shared by every scope (a ceiling applies). */
  builderCalls?: { n: number }
  /** Parent scope's context (for scope chain) */
  parent?: TransformContext
  /** Function parameters */
  parameters: Map<string, ParameterDescriptor>
  /** Registered atom names */
  atoms: Set<string>
  /** Accumulated warnings */
  warnings: TranspileWarning[]
  /** Source code for error messages */
  source: string
  /** Filename */
  filename: string
  /** Options */
  options: TranspileOptions
  /**
   * Helper functions (top-level functions declared before the entry function).
   * Calls to these names emit `callLocal` instead of treating them as atom calls.
   */
  helpers?: Map<string, any /* FunctionDeclaration */>
  /**
   * Cache of transformed helper bodies. Lazily populated as helpers are
   * referenced from the entry function (or from other helpers).
   */
  helperSteps?: Map<string, { steps: any[]; paramNames: string[] }>
  /**
   * Names of helpers currently being transformed. Used to detect direct or
   * transitive recursion.
   */
  helperTransforming?: Set<string>
  /** What each function says it returns, by name (`types-of.ts`) */
  results?: Map<string, TypeDescriptor>
  /** Compiling a helper's or a callback's body: its `return` is not the agent's. */
  inner?: boolean
  /**
   * Inside a helper with a declared result, its name and the result's JSON Schema: each
   * `return` checks its value against it (2026-11-14). Cleared in callback bodies, whose
   * `return` is the callback's, not the helper's.
   */
  returnCheck?: { name: string; schema: unknown }
}

/** Create a child context for nested scopes */
export function createChildContext(parent: TransformContext): TransformContext {
  return {
    depth: parent.depth + 1,
    locals: new Map(),
    parent,
    parameters: parent.parameters,
    atoms: parent.atoms,
    warnings: parent.warnings,
    source: parent.source,
    filename: parent.filename,
    options: parent.options,
    helpers: parent.helpers,
    helperSteps: parent.helperSteps,
    helperTransforming: parent.helperTransforming,
    builderCalls: parent.builderCalls,
    results: parent.results,
    returnCheck: parent.returnCheck,
    inner: parent.inner,
  }
}

/** Look up a variable in the scope chain */
export function lookupVariable(
  name: string,
  ctx: TransformContext
): TypeDescriptor | undefined {
  // Check locals first
  if (ctx.locals.has(name)) {
    return ctx.locals.get(name)
  }
  // Check parameters
  if (ctx.parameters.has(name)) {
    return ctx.parameters.get(name)?.type
  }
  // Check parent scope
  if (ctx.parent) {
    return lookupVariable(name, ctx.parent)
  }
  return undefined
}

// ============================================================================
// AST Node Helpers
// ============================================================================

/** Where a node of the tree begins. */
export function getLocation(node: {
  loc?: { start: { line: number; column: number } } | null
}): { line: number; column: number } {
  if (node.loc) {
    return { line: node.loc.start.line, column: node.loc.start.column }
  }
  return { line: 1, column: 0 }
}
