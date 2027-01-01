/** The compiler: `transpile` turns a program into what the VM runs. */
import { admitProgram } from '../vm/program-limits'
import { sourceBytesOver, unknownOption } from '../vm/admission'
import type { SeqNode } from '../builder'
import {
  TranspileError,
  type TranspileOptions,
  type TranspileResult,
  type FunctionSignature,
} from './types'
import { docOf, extractFunctions, namedArrows } from './source'
import { parse, type Parsed } from './parse'
import { contractsOf } from './types-of'
import { link } from './link'
import { constantsOf, lower } from './lower'
import { transformFunction } from './emit'
import { admitsUndefined, typeDescriptorToJSONSchema } from './json-schema'

export * from './types'

/**
 * Compiles a program written in AJS, a subset of TypeScript, into the JSON the VM runs.
 *
 * The types of the entry function's parameters and result, and of a helper's result, are checked when it
 * runs. `schemas` are types the source may use by name.
 */
export function transpile(
  source: string,
  options: TranspileOptions = {}
): TranspileResult {
  const wrong = unknownOption(options, Object.keys(OPTIONS))
  if (wrong) throw new Error(`transpile: ${wrong}`)
  const maxSourceBytes = options.maxSourceBytes
  if (maxSourceBytes !== undefined) {
    const over = sourceBytesOver(source, maxSourceBytes)
    if (over !== null)
      throw new Error(
        `Source is ${over} bytes, over the ${maxSourceBytes}-byte limit (maxSourceBytes).`
      )
  }
  try {
    return compiled(source, options)
  } catch (e) {
    // A chain of thousands (`a + a + …`) is as deep as it is long, and the stack is the engine's: how deep it
    // goes differs. (Nesting is limited where it is read, `MAX_DEPTH`.)
    if (!(e instanceof RangeError)) throw e
    throw new TranspileError(
      'This program has something too long or too deep to compile, such as a chain of thousands of operators: ' +
        'give parts of it names',
      { line: 1, column: 0 },
      source,
      options.filename
    )
  }
}

const OPTIONS: Record<keyof Required<TranspileOptions>, true> = {
  parsed: true,
  anyResult: true,
  maxSourceBytes: true,
  atoms: true,
  missingAtom: true,
  builders: true,
  globals: true,
  schemas: true,
  libraries: true,
  filename: true,
}

function compiled(source: string, options: TranspileOptions): TranspileResult {
  const own =
    (options.parsed as Parsed | undefined) ?? parse(source, options.filename)
  // (what it imports has functions too, and none of them is what runs)
  if (
    own.imports.length &&
    !own.ast.body.some((node) => node.type === 'FunctionDeclaration')
  )
    throw own.errorAt(0, 'Source must contain a function declaration')
  namedArrows(own.ast, false)
  const { parsed, placed } = link(own, source, options)
  try {
    return compiledWhole(parsed, source, options)
  } catch (e) {
    throw placed(e)
  }
}

function compiledWhole(
  parsed: Parsed,
  source: string,
  options: TranspileOptions
): TranspileResult {
  const shared = constantsOf(parsed.ast)
  const { entry, helpers } = extractFunctions(
    parsed.ast,
    options.filename,
    shared.statements
  )
  const contracts = contractsOf(parsed, entry, helpers.values(), options)
  lower([...helpers.values(), entry], shared.constants)
  const { ast, signature, warnings } = transformFunction(
    entry,
    source,
    options,
    helpers,
    contracts,
    docOf(parsed.before(entry.start))
  )
  // The entry is the LAST function. One that another function calls is almost certainly a helper written
  // after the agent (#4107), and the agent's arguments would reach the wrong function.
  const entryName = entry.id!.name
  const caller = [...helpers.values()].find((h) => callsName(h.body, entryName))
  if (caller)
    warnings.push({
      message:
        `'${entryName}' is the entry (the last function), but '${caller.id?.name}' calls it ` +
        `as a helper. If '${caller.id?.name}' is the agent, move it to the end of the file.`,
      line: caller.loc?.start.line ?? 1,
      column: caller.loc?.start.column ?? 0,
    })
  // what the VM would refuse is said where it was written
  try {
    admitProgram(ast, 'transpile')
  } catch (e) {
    throw new TranspileError(
      (e as Error).message,
      {
        line: entry.loc?.start.line ?? 1,
        column: entry.loc?.start.column ?? 0,
      },
      source,
      options.filename
    )
  }
  return { ast: ast as SeqNode, signature, warnings }
}

/**
 * Transpile AJS source and return just the AST.
 *
 * TRUSTED source only (your own): no size cap applies. For untrusted source, use
 * `transpile(source, { maxSourceBytes })` OUTSIDE the VM host, and run the AST with
 * `tosijs-vm/ast`, which holds no parser.
 */
export function ajs(strings: TemplateStringsArray, ...values: any[]): SeqNode
export function ajs(source: string): SeqNode
export function ajs(
  sourceOrStrings: string | TemplateStringsArray,
  ...values: any[]
): SeqNode {
  if (typeof sourceOrStrings === 'string') {
    return transpile(sourceOrStrings).ast
  }
  const source = sourceOrStrings.reduce(
    (acc, str, i) =>
      acc + str + (values[i] !== undefined ? String(values[i]) : ''),
    ''
  )
  return transpile(source).ast
}

/**
 * Create a function with attached signature for introspection.
 *
 * TRUSTED source only (your own): no size cap applies. For untrusted source, use
 * `transpile(source, { maxSourceBytes })` OUTSIDE the VM host, and run the AST with
 * `tosijs-vm/ast`, which holds no parser.
 */
export function createAgent(
  source: string,
  vm: {
    run: (ast: any, args: any, options?: any) => Promise<any>
    atoms?: Record<string, { op: string; inputSchema?: unknown }>
  },
  runOptions?: { fuel?: number; capabilities?: any },
  /** Compile-time builders the source may use (`{ pattern }`): see `TranspileOptions.builders`. */
  options?: {
    builders?: Record<string, unknown>
    /** What the source may import: see `TranspileOptions.libraries`. */
    libraries?: Record<string, string>
  }
): ((args: Record<string, any>) => Promise<any>) & {
  signature: FunctionSignature
  ast: SeqNode
} {
  // checked against the atoms of the VM it will run on (twenty-third re-review)
  const { ast, signature } = transpile(source, {
    atoms: vm.atoms,
    builders: options?.builders,
    libraries: options?.libraries,
  })

  const agent = async (args: Record<string, any>) => {
    const result = await vm.run(ast, args, runOptions)
    return result.result
  }

  ;(agent as any).signature = signature
  ;(agent as any).ast = ast

  return agent as any
}

/**
 * What a program takes, as a tool definition's `parameters`. A tool call is JSON, so what may be `undefined`
 * is only left out of `required`.
 */
export function toolParameters(sig: FunctionSignature): {
  type: 'object'
  properties: Record<string, any>
  required: string[]
} {
  const properties: Record<string, any> = {}
  const required: string[] = []
  for (const [paramName, param] of Object.entries(sig.parameters)) {
    properties[paramName] = typeDescriptorToJSONSchema(param.type, {
      jsonOnly: true,
    })
    if (param.description) properties[paramName].description = param.description
    if (param.required && !admitsUndefined(param.type)) required.push(paramName)
  }
  return { type: 'object', properties, required }
}

/**
 * Get tool definitions from a set of agent functions
 */
export function getToolDefinitions(
  agents: Record<string, { signature: FunctionSignature }>
): Array<{
  type: 'function'
  function: {
    name: string
    description?: string
    parameters: {
      type: 'object'
      properties: Record<string, any>
      required: string[]
    }
  }
}> {
  return Object.entries(agents).map(([name, agent]) => {
    const sig = agent.signature
    return {
      type: 'function' as const,
      function: {
        name,
        description: sig.description,
        parameters: toolParameters(sig),
      },
    }
  })
}

/** Does this subtree call `name(…)` directly? A plain walk: core.ts takes no walker dependency. */
function callsName(node: any, name: string): boolean {
  if (!node || typeof node !== 'object') return false
  if (
    node.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === name
  )
    return true
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue
    const v = node[key]
    if (
      Array.isArray(v) ? v.some((c) => callsName(c, name)) : callsName(v, name)
    )
      return true
  }
  return false
}
