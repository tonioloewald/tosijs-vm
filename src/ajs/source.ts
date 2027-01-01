/**
 * What the compiler reads of a program beside its body: which functions it holds, the doc
 * comment above one, and where an offset is.
 */
import type { FunctionDeclaration, Program } from 'acorn'
import { SyntaxError } from './types'

/**
 * The top-level functions of the program.
 *
 * Returns `{ entry, helpers }` where:
 *   - `entry` is the last function declaration (the agent's entry point)
 *   - `helpers` are all preceding function declarations, looked up by name
 *
 * This matches the natural "helpers first, agent last" pattern, including
 * the TOOL_LIBRARY use case where helper async wrappers are prepended
 * before the user-supplied agent function.
 */
export function extractFunctions(
  ast: Program,
  filename?: string,
  /** top-level variables every function that reads one gets (`lower.ts`) */
  constants: ReadonlySet<unknown> = new Set()
): { entry: FunctionDeclaration; helpers: Map<string, FunctionDeclaration> } {
  for (const node of ast.body) {
    if (node.type === 'ClassDeclaration') {
      throw new SyntaxError(
        'Classes are not supported: write functions, and plain objects',
        node.loc?.start || { line: 1, column: 0 },
        undefined,
        filename
      )
    }
  }

  // A second pass, so the refusal above wins over this one.
  for (const node of ast.body) {
    // Only the functions run: a top-level `const RATE = 2` or `console.log(…)` was accepted and
    // never executed, so a function reading RATE got a transpile error far from the cause, and a
    // top-level statement silently did nothing (#4103, Tonio 2026-11-14: refuse it where it is
    // declared). Directives ('use strict') and stray semicolons are not statements that run.
    if (
      node.type !== 'FunctionDeclaration' &&
      node.type !== 'EmptyStatement' &&
      !constants.has(node) &&
      !(node.type === 'ExpressionStatement' && (node as any).directive)
    ) {
      throw new SyntaxError(
        node.type === 'VariableDeclaration'
          ? 'A top-level variable is never run: only the functions are. Declare it inside the ' +
            'entry function, or take it as a parameter.'
          : 'A top-level statement is never run: only the functions are. Move it into the entry ' +
            'function.',
        node.loc?.start || { line: 1, column: 0 },
        undefined,
        filename
      )
    }
  }

  const functions = ast.body.filter(
    (node): node is FunctionDeclaration => node.type === 'FunctionDeclaration'
  )

  if (functions.length === 0) {
    throw new SyntaxError(
      'Source must contain a function declaration',
      { line: 1, column: 0 },
      undefined,
      filename
    )
  }

  const entry = functions[functions.length - 1]
  const helpers = new Map<string, FunctionDeclaration>()

  for (let i = 0; i < functions.length - 1; i++) {
    const fn = functions[i]
    const name = fn.id?.name
    if (!name) {
      throw new SyntaxError(
        'Helper function must have a name',
        fn.loc?.start || { line: 1, column: 0 },
        undefined,
        filename
      )
    }
    if (helpers.has(name)) {
      throw new SyntaxError(
        `Duplicate helper function name: ${name}`,
        fn.loc?.start || { line: 1, column: 0 },
        undefined,
        filename
      )
    }
    if (name === entry.id?.name) {
      throw new SyntaxError(
        `Helper function cannot share a name with the entry function: ${name}`,
        fn.loc?.start || { line: 1, column: 0 },
        undefined,
        filename
      )
    }
    helpers.set(name, fn)
  }

  return { entry, helpers }
}

/**
 * `const add = (a, b) => a + b`, outside every function, is the function `add`: nothing runs before it is there. In a
 * program only those above its last function are, as the last is what runs.
 */
export function namedArrows(ast: Program, isLibrary: boolean): void {
  const last = isLibrary
    ? ast.body.length
    : ast.body.findLastIndex((node) => node.type === 'FunctionDeclaration')
  ast.body = ast.body.flatMap((node: any, i) => {
    if (
      i >= last ||
      node.type !== 'VariableDeclaration' ||
      node.kind !== 'const' ||
      !node.declarations.every(
        ({ id, init }: any) =>
          id.type === 'Identifier' &&
          !id.typeAnnotation &&
          init?.type === 'ArrowFunctionExpression'
      )
    )
      return [node]
    return node.declarations.map(({ id, init }: any) => {
      const { start, end, loc } = init.body
      return {
        ...init,
        type: 'FunctionDeclaration',
        id,
        expression: false,
        start: node.start,
        loc: node.loc,
        body:
          init.body.type === 'BlockStatement'
            ? init.body
            : {
                type: 'BlockStatement',
                start,
                end,
                loc,
                body: [
                  {
                    type: 'ReturnStatement',
                    start,
                    end,
                    loc,
                    argument: init.body,
                  },
                ],
              },
      }
    })
  })
}

export interface Doc {
  description?: string
  params: Record<string, string>
}

const isBlank = (text: string): boolean => text.trim() === ''

/** A line of a `/** … *\/` comment, without the star it begins with. */
const unstarred = (line: string): string => {
  const text = line.trim()
  return text.startsWith('*') ? text.slice(1).trim() : text
}

/** The word a text begins with, and what follows it. */
function firstWord(text: string): [string, string] {
  let end = 0
  while (end < text.length && !isBlank(text[end])) end++
  return [text.slice(0, end), text.slice(end).trim()]
}

/** `@param {type} name - what it is` */
function readParam(line: string, params: Record<string, string>): void {
  let [, rest] = firstWord(line)
  if (rest.startsWith('{')) {
    const close = rest.indexOf('}')
    if (close < 0) return
    rest = rest.slice(close + 1).trim()
  }
  const [name, said] = firstWord(rest)
  if (name) params[name] = said.startsWith('-') ? said.slice(1).trim() : said
}

/** The text of a doc comment with the indent its lines share taken off. */
function dedented(text: string): string {
  const lines = text.split('\n')
  let indent = Infinity
  for (const line of lines)
    if (!isBlank(line))
      indent = Math.min(indent, line.length - line.trimStart().length)
  return lines
    .map((line) => line.slice(indent))
    .join('\n')
    .trim()
}

/**
 * What the comment above a function says of it. `between` is the source from the token before the function
 * to the function, so it holds nothing but space and comments. A comment that begins with `/*#` is Markdown;
 * one that begins with two stars is JSDoc, and stands right above the function.
 */
export function docOf(between: string): Doc {
  let doc: Doc = { params: Object.create(null) }
  for (let at = 0; at < between.length; at++) {
    if (between[at] !== '/') continue
    if (between[at + 1] === '/') {
      const end = between.indexOf('\n', at)
      if (end < 0) break
      at = end
      continue
    }
    // (the path in `#!/usr/bin/env`)
    if (between[at + 1] !== '*') continue
    const end = between.indexOf('*/', at + 2)
    const text = between.slice(at + 2, end)
    const lineStart = between.lastIndexOf('\n', at) + 1
    doc = { params: Object.create(null) }
    if (text.startsWith('#') && isBlank(between.slice(lineStart, at)))
      doc.description = dedented(text.slice(1))
    else if (text.startsWith('*') && isBlank(between.slice(end + 2))) {
      for (const line of text.slice(1).split('\n').map(unstarred))
        if (line.startsWith('@param')) readParam(line, doc.params)
        else if (line && !line.startsWith('@')) doc.description ??= line
    }
    at = end + 1
  }
  return doc
}
