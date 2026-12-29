/**
 * What a pattern leaves behind as it searches, a step at a time. tosijs-pattern makes the lists a
 * pattern describes inside one call, which nothing can look into, so they are allowed for by the step.
 */
/**
 * What a list being made may hold for each step it took: 29 bytes, measured, for a list of lists of
 * single characters.
 */
const BYTES_PER_LIST_STEP = 32

/** What a step of this pattern may leave behind in what the search is making. 0: nothing. */
export function bytesPerStep(pattern: unknown): number {
  let most = 0
  let captures = false
  let repeats = false
  const stack: unknown[] = [pattern]
  while (stack.length) {
    const v = stack.pop()
    if (v === null || typeof v !== 'object') continue
    const kind = (v as any).kind
    if (typeof kind === 'string') {
      if (kind === 'capture') captures = true
      else if (kind === 'repeat') repeats = true
      else if (!KEEPS_NOTHING.has(kind))
        most = Math.max(
          most,
          kind === 'indentedBlock' ? BYTES_PER_LINE_STEP : BYTES_PER_LIST_STEP
        )
    }
    if (Array.isArray(v)) for (const child of v) stack.push(child)
    else for (const k of Object.keys(v)) stack.push((v as any)[k])
  }
  // a repeat lists its items only where they capture; otherwise its value is the text
  return repeats && captures ? Math.max(most, BYTES_PER_LIST_STEP) : most
}
/**
 * The kinds of node that keep nothing for each step they take. Any other is taken to make a list, one
 * tosijs-pattern adds included; `pattern-memory.test.ts` measures those it has.
 */
export const KEEPS_NOTHING: ReadonlySet<string> = new Set([
  'anyChar',
  'balanced',
  'chars',
  'describedAs',
  'end',
  'followedBy',
  'integer',
  'lineEnd',
  'lineStart',
  'literal',
  'notFollowedBy',
  'notPrecededBy',
  'number',
  'oneOf',
  'precededBy',
  'sequence',
  'start',
  'startAt',
  'until',
])
/** An `indentedBlock` takes one step for an empty line, and keeps where it is and its text. */
const BYTES_PER_LINE_STEP = 96
