/**
 * What the compiler reads of a program beside its body: which functions it holds, the doc
 * comment above one, and where an offset is.
 */
import type { FunctionDeclaration, Program } from 'acorn'
import { SyntaxError } from './types'
import { blankDocComments, scanLiterals } from '../strip-comments'

/**
 * Extract top-level function declarations from the parsed program.
 *
 * Returns `{ entry, helpers }` where:
 *   - `entry` is the last function declaration (the agent's entry point)
 *   - `helpers` are all preceding function declarations, looked up by name
 *
 * This matches the natural "helpers first, agent last" pattern, including
 * the TOOL_LIBRARY use case where helper async wrappers are prepended
 * before the user-supplied agent function.
 *
 * Same top-level construct restrictions as `validateSingleFunction`:
 * imports, exports, and classes are rejected.
 */
export function extractFunctions(
  ast: Program,
  filename?: string
): { entry: FunctionDeclaration; helpers: Map<string, FunctionDeclaration> } {
  // Top-level construct checks (same as validateSingleFunction)
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') {
      throw new SyntaxError(
        'Imports are not supported. All atoms must be registered with the VM.',
        node.loc?.start || { line: 1, column: 0 },
        undefined,
        filename
      )
    }

    if (
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportDefaultDeclaration'
    ) {
      throw new SyntaxError(
        'Exports are not supported. The function is automatically exported.',
        node.loc?.start || { line: 1, column: 0 },
        undefined,
        filename
      )
    }

    if (node.type === 'ClassDeclaration') {
      throw new SyntaxError(
        'Classes are not supported. Agent99 uses functional composition.',
        node.loc?.start || { line: 1, column: 0 },
        undefined,
        filename
      )
    }
  }

  // A second pass, so the specific refusals above (imports, exports, classes) win over this one.
  for (const node of ast.body) {
    // Only the functions run: a top-level `const RATE = 2` or `console.log(…)` was accepted and
    // never executed, so a function reading RATE got a transpile error far from the cause, and a
    // top-level statement silently did nothing (#4103, Tonio 2026-11-14: refuse it where it is
    // declared). Directives ('use strict') and stray semicolons are not statements that run.
    if (
      node.type !== 'FunctionDeclaration' &&
      node.type !== 'EmptyStatement' &&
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
 * Is this gap only whitespace and line comments?
 *
 * A linear scan, not `/^(?:\s|\/\/[^\n]*)*$/`. That pattern is a quantifier inside a
 * quantifier — the shape `src/redos.ts` refuses to certify in a user predicate — and the
 * compiler enforcing a rule on user code that it does not follow itself is exactly what
 * `self-redos.test.ts` exists to stop. It also cost this project 90 seconds of a 116-second
 * transpile once already, in the module-directive detectors.
 *
 * The gap here is short, so this was low RISK rather than harmless; a linear scan is no
 * harder to read and cannot backtrack at all.
 */
function onlyGapFiller(gap: string): boolean {
  for (let i = 0; i < gap.length; i++) {
    const c = gap[i]
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') continue
    if (c === '/' && gap[i + 1] === '/') {
      const nl = gap.indexOf('\n', i)
      if (nl === -1) return true // trailing line comment runs to the end
      i = nl
      continue
    }
    return false
  }
  return true
}

/**
 * Every doc comment in a file, scanned ONCE.
 *
 * `extractTDoc` used to do `source.substring(0, func.start)` and then run a global
 * `matchAll` over that prefix — per function. Two O(N) operations inside an O(F) loop, so
 * O(F × N): 58 functions over a 176KB file cost **89ms of a 361ms transpile**, about a
 * quarter of it, and the JSDoc fallback below it did the same thing again for every
 * function WITHOUT a `/*#` block, which is nearly all of them.
 *
 * Now the comments are located once per source (through the memoized `scanLiterals`, which
 * the rest of the pipeline already pays for) and each function binary-searches for the
 * comment that ends nearest before it.
 *
 * Going through the scanner rather than a regex also makes it literal-correct for free: a
 * doc comment written inside a string is not a doc comment. The regex it replaces was one
 * of the three patterns on the self-ReDoS ratchet, and both of its quantifiers are gone.
 */
interface DocComment {
  /** Offset of the opening delimiter. */
  start: number
  /** Offset just past the closing delimiter. */
  end: number
  /** `'tdoc'` for a line-start `/*#`, `'jsdoc'` for `/**`. */
  kind: 'tdoc' | 'jsdoc'
  /** The text between the delimiters, past the `#` for a tdoc block. */
  body: string
}

const docCommentCache = new Map<string, DocComment[]>()

function docComments(source: string): DocComment[] {
  const hit = docCommentCache.get(source)
  if (hit) return hit
  const out: DocComment[] = []
  for (const r of scanLiterals(source)) {
    if (r.kind !== 'block-comment') continue
    const inner = source.slice(r.innerStart, r.innerEnd)
    if (inner.startsWith('#')) {
      // A tdoc block only counts at the start of a line — `x = 1 /*# … */` is a trailing
      // comment, not documentation.
      const lineStart = source.lastIndexOf('\n', r.start) + 1
      if (!/^[ \t]*$/.test(source.slice(lineStart, r.start))) continue
      out.push({
        start: r.start,
        end: r.end,
        kind: 'tdoc',
        body: inner.slice(1),
      })
    } else if (inner.startsWith('*')) {
      out.push({
        start: r.start,
        end: r.end,
        kind: 'jsdoc',
        body: source.slice(r.start, r.end),
      })
    }
  }
  // Bounded, like the mask memo: a transpile touches a handful of sources, and holding
  // every one seen forever would be a leak dressed as a cache.
  if (docCommentCache.size > 24) docCommentCache.clear()
  docCommentCache.set(source, out)
  return out
}

/** The last doc comment ending at or before `pos`, or undefined. */
function docCommentBefore(
  blocks: DocComment[],
  pos: number,
  kind: 'tdoc' | 'jsdoc'
): DocComment | undefined {
  let found: DocComment | undefined
  let lo = 0
  let hi = blocks.length - 1
  let idx = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (blocks[mid].end <= pos) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  for (let i = idx; i >= 0; i--) {
    if (blocks[i].kind === kind) {
      found = blocks[i]
      break
    }
  }
  return found
}

/**
 * Extract TDoc comment from before a function
 *
 * TJS doc comments use /\*# ... \*\/ syntax and preserve full markdown content.
 * Legacy JSDoc (/\*\* ... \*\/) is supported as a fallback.
 */
export function extractTDoc(
  source: string,
  func: FunctionDeclaration
): {
  description?: string
  params: Record<string, string>
} {
  const result: { description?: string; params: Record<string, string> } = {
    params: {},
  }

  if (!func.loc) return result

  // `/# … #/` doc comments are blank here (offsets kept, so `func` still indexes the text).
  // The emitters pass the text `preprocess` blanked; this is public, and on a raw file a doc
  // comment was code to the lexer: one apostrophe in it hid the block comments below it, and
  // the function lost its description (0.14.7 review, M4).
  source = blankDocComments(source)
  const blocks = docComments(source)

  // TJS doc comment: /*# … */ immediately above the function. Located by binary search
  // rather than by re-scanning the file prefix — see `docComments`.
  const tdoc = docCommentBefore(blocks, func.start, 'tdoc')
  if (tdoc) {
    // Only attach if nothing but whitespace and line comments sits between the doc and
    // the function. This slice is the GAP, not the whole prefix.
    const afterBlock = source.slice(tdoc.end, func.start)
    if (onlyGapFiller(afterBlock)) {
      let content = tdoc.body

      // Remove common leading whitespace (like dedent)
      const lines = content.split('\n')
      const minIndent = lines
        .filter((line) => line.trim().length > 0)
        .reduce((min, line) => {
          const indent = line.match(/^(\s*)/)?.[1].length || 0
          return Math.min(min, indent)
        }, Infinity)

      if (minIndent > 0 && minIndent < Infinity) {
        content = lines.map((line) => line.slice(minIndent)).join('\n')
      }

      result.description = content.trim()
      return result
    }
  }

  // Fall back to JSDoc: /** … */, which must be the last thing before the function.
  const jsdocBlock = docCommentBefore(blocks, func.start, 'jsdoc')
  if (!jsdocBlock) return result
  if (!/^\s*$/.test(source.slice(jsdocBlock.end, func.start))) return result

  const jsdoc = jsdocBlock.body

  // Extract description (first non-tag content)
  const description = jsdocDescription(jsdoc)
  if (description !== undefined) result.description = description.trim()

  // Extract @param tags
  const paramRegex = /@param\s+(?:\{[^}]+\}\s+)?(\w+)\s*-?\s*(.*)/g
  let match
  while ((match = paramRegex.exec(jsdoc)) !== null) {
    result.params[match[1]] = match[2].trim()
  }

  return result
}

const isSpace = (c: string) => /\s/.test(c)

/**
 * The first line of a JSDoc comment's description: exactly what
 * `jsdoc.match(/\/\*\*\s*\n?\s*\*?\s*([^@\n][^\n]*)/m)?.[1]` returns, computed in one pass.
 * That regex backtracks cubically on a run of newlines followed by `@` (three adjacent `\s*`
 * with only optional items between): 8 KB of source took over two minutes, before any budget,
 * reachable from Eval (0.14.4 security review). Its leftmost-greedy result is reproduced here,
 * quirks included, and held to it by a differential test.
 */
export function jsdocDescription(jsdoc: string): string | undefined {
  for (
    let at = jsdoc.indexOf('/**');
    at >= 0;
    at = jsdoc.indexOf('/**', at + 1)
  ) {
    const i = at + 3
    let a = i
    while (a < jsdoc.length && isSpace(jsdoc[a])) a++
    const ok = (c: number) =>
      c < jsdoc.length && jsdoc[c] !== '@' && jsdoc[c] !== '\n'
    const line = (c: number) => {
      const end = jsdoc.indexOf('\n', c)
      return jsdoc.slice(c, end < 0 ? jsdoc.length : end)
    }
    // With a star after the first whitespace run: its trailing whitespace, longest first, then
    // the star itself (which always qualifies).
    if (jsdoc[a] === '*') {
      const b = a + 1
      let e = b
      while (e < jsdoc.length && isSpace(jsdoc[e])) e++
      for (let c = e; c >= b; c--) if (ok(c)) return line(c)
      return line(a)
    }
    if (ok(a)) return line(a)
    // Otherwise the last whitespace before `a` that is not a newline.
    for (let c = a - 1; c >= i; c--) if (jsdoc[c] !== '\n') return line(c)
  }
  return undefined
}

/** `{ line, column }` of an offset in `source`. */
export function locAt(
  source: string,
  pos: number
): { line: number; column: number } {
  let line = 1
  let column = 0
  for (let i = 0; i < pos && i < source.length; i++) {
    if (source[i] === '\n') {
      line++
      column = 0
    } else {
      column++
    }
  }
  return { line, column }
}
