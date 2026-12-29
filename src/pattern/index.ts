/**
 * `tosijs-vm/pattern`: text search for AJS agents, as a battery a host opts in to.
 *
 * Regular expressions left the VM in 0.15: their cost is hard to bound and their mistakes are
 * quiet. What replaces them is Pattern (tosijs-pattern): a pattern is DATA (JSON, a closed set
 * of node kinds), run by an engine with no backtracking and a step budget. That is the shape
 * the VM's boundary already carries, so these atoms are ordinary host atoms, written on the
 * VM's public surface alone, the way a host writes its own:
 *
 *   - the pattern arrives as a checked copy, and tosijs-pattern validates it (its own limits
 *     on size, depth and text) before anything runs;
 *   - every engine step is billed to the run's fuel, and a call can take no more steps than
 *     the fuel left can pay for;
 *   - results go back as copies.
 *
 * Opt in by registering them: `new AgentVM(patternAtoms)`. tosijs-pattern is a peer
 * dependency, needed only by a host that imports this entry.
 */
import {
  fromJSON,
  pattern,
  PatternBudgetError,
  type Options,
} from 'tosijs-pattern'
// The VM by its package name, as a host imports it: the bundle keeps it EXTERNAL, so the atoms
// are defined by the one VM the host's AgentVM comes from, never by a second copy.
import {
  allocate,
  defineAtom,
  AgentError,
  type RuntimeContext,
} from 'tosijs-vm/ast'

/**
 * For this package's own compiler, which is not in this version; tjs-lang's ignores `builders`. Until
 * then build the pattern in the host, and pass `pattern.text('$').number().as('amount').toJSON()` to
 * the program as an argument.
 *
 * What to hand the transpiler so that an agent's source can build its patterns in place:
 * `transpile(source, { atoms: vm.atoms, builders: patternBuilders })`. A chain such as
 * `pattern.text('$').number().as('amount')` is then run when the agent is compiled, and the
 * agent carries the pattern as data (`src/ajs/builders.ts`).
 */
export const patternBuilders = Object.freeze({ pattern })

/**
 * Fuel one engine step costs: 250 steps a fuel. Set by measurement, to the VM's own standard
 * (at most 100 µs of work per fuel in the worst case, the ceiling its string scans are held
 * to). A plain step is 16 to 90 ns here and the costliest shapes tosijs-pattern measures are
 * about 14 times a plain one, so the worst case is about 80 µs a fuel and ordinary searching 4
 * to 22. `pattern-atoms.test.ts` holds the ceiling.
 */
export const FUEL_PER_PATTERN_STEP = 0.004

/**
 * Fuel for reading (validating) one object or array of a pattern's JSON, charged before it is
 * read. Reading is linear, at about 1.5 µs a node cold.
 */
export const FUEL_PER_PATTERN_NODE = 0.02

/**
 * The most steps one call may take, whatever fuel is left (8,000 fuel's worth). An engine call
 * cannot yield, so this bounds how long one call holds the thread: about a tenth of a second
 * of ordinary searching. A search that needs more is made in pieces.
 */
export const MAX_STEPS_PER_CALL = 2_000_000

/**
 * Work done, counted: a test asks how many steps a call took, where timing it would only
 * suggest it. A number, added to by every call.
 */
export const counted = { steps: 0 }

/** Nodes in a pattern as JSON: every object and array, counted without recursion. */
function nodesIn(pattern: unknown): number {
  let n = 0
  const stack: unknown[] = [pattern]
  while (stack.length) {
    const v = stack.pop()
    if (v === null || typeof v !== 'object') continue
    n++
    // an input is the copy the boundary made: no cycle, and bounded in size as a tree
    if (Array.isArray(v)) for (const child of v) stack.push(child)
    // by `Object.keys`: on V8 `Object.values` is slow for keys chosen to be (src/vm/own-keys.ts)
    else for (const k of Object.keys(v)) stack.push((v as any)[k])
  }
  return n
}

/** Does the pattern make a list as it searches: the items of a list, or the cells of a table? */
function makesLists(pattern: unknown): boolean {
  const stack: unknown[] = [pattern]
  while (stack.length) {
    const v = stack.pop()
    if (v === null || typeof v !== 'object') continue
    if (LISTING.has((v as any).kind)) return true
    if (Array.isArray(v)) for (const child of v) stack.push(child)
    else for (const k of Object.keys(v)) stack.push((v as any)[k])
  }
  return false
}
const LISTING: ReadonlySet<unknown> = new Set(['separatedBy', 'columns'])

/** What every atom here costs before it runs: a base, and the pattern's reading. */
const readingCost = (input: { pattern?: unknown }): number =>
  0.1 + nodesIn(input.pattern) * FUEL_PER_PATTERN_NODE

type Pattern = ReturnType<typeof fromJSON>

type Limits = Options & { maxSteps: number; meter: { steps: number } }

/** Makes one call of the library's, with the limits it is to keep to. */
type Search = <T>(call: (limits: Limits) => T) => T

/**
 * What a list being made may hold for each step it took: 29 bytes, measured, for a list of lists of
 * single characters.
 */
const BYTES_PER_LIST_STEP = 32
/** The steps a list is allowed for at first. */
const FIRST_LIST_STEPS = 4_000

/**
 * The library makes the lists a pattern describes as it searches, two million steps of them in one
 * call, and nothing can stop it on the way but the steps it may take. So such a pattern gets a few,
 * their memory allowed for first, and four times as many, from the start, each time they run out:
 * what is done again comes to a third at most.
 */
function searchWithin(
  ctx: RuntimeContext,
  op: string,
  lists: boolean,
  maxSteps: number,
  meter: { steps: number }
): Search {
  let allowed = lists ? 0 : maxSteps
  const allow = (steps: number) => {
    const next = Math.min(maxSteps, steps)
    allocate(ctx, (next - allowed) * BYTES_PER_LIST_STEP, op)
    allowed = next
  }
  return (call) => {
    if (lists && allowed === 0) allow(FIRST_LIST_STEPS)
    for (;;)
      try {
        return call({ meter, maxSteps: Math.max(1, allowed - meter.steps) })
      } catch (e) {
        if (!(e instanceof PatternBudgetError) || allowed >= maxSteps) throw e
        allow(4 * allowed)
      }
  }
}

/**
 * Run one operation of a pattern under the run's fuel: it may take the steps the remaining
 * fuel can pay for (and no more than `MAX_STEPS_PER_CALL`), and the steps it took are charged
 * however it ends.
 */
function metered<T>(
  ctx: RuntimeContext,
  op: string,
  pattern: unknown,
  run: (p: Pattern, search: Search) => T
): T {
  // tosijs-pattern refuses what is not a pattern, with a bounded message; the VM reduces any
  // error an atom throws where it enters guest scope
  const p = fromJSON(pattern)
  const fuel = ctx.fuel
  const affordable = fuel
    ? Math.floor(Math.max(0, fuel.current) / FUEL_PER_PATTERN_STEP)
    : MAX_STEPS_PER_CALL
  const maxSteps = Math.min(affordable, MAX_STEPS_PER_CALL)
  const meter = { steps: 0 }
  // the steps a call took are charged however it ended, once
  const charge = () => {
    counted.steps += meter.steps
    if (fuel) fuel.current -= meter.steps * FUEL_PER_PATTERN_STEP
  }
  let out: T
  try {
    out = run(p, searchWithin(ctx, op, makesLists(pattern), maxSteps, meter))
  } catch (e) {
    charge()
    if (e instanceof PatternBudgetError) {
      if (affordable <= MAX_STEPS_PER_CALL) {
        // the fuel is what ran out: leave none, so that a caught failure cannot try again
        if (fuel) fuel.current = Math.min(fuel.current, 0)
        throw new AgentError('Out of Fuel', op)
      }
      throw new AgentError(
        `The pattern took more than ${MAX_STEPS_PER_CALL} steps on this text. Search a ` +
          `shorter piece of it, or a more specific pattern.`,
        op
      )
    }
    throw e
  }
  charge()
  return out
}

/** A match as an object, its captures' two objects included, before its text. */
const MATCH_BYTES = 512
/** A piece of the text, in a list. */
const PIECE_BYTES = 64

/**
 * Every match, as `findAll` finds them, each allowed for as it is found. The library's own builds
 * the whole list first, and a short pattern on a long text is a hundred thousand matches.
 */
function* eachMatch(
  ctx: RuntimeContext,
  op: string,
  p: Pattern,
  text: string,
  search: Search
) {
  let from = 0
  while (from <= text.length) {
    const m = search((o) =>
      p.find(text, { meter: o.meter, maxSteps: o.maxSteps, from })
    )
    if (!m) return
    let chars = m.text.length
    for (const name of Object.keys(m.texts))
      chars += String((m.texts as Record<string, unknown>)[name]).length
    allocate(ctx, MATCH_BYTES + 2 * chars, op)
    yield m
    // an empty match is not found twice: the next try starts one whole character past it
    from =
      m.end > m.start
        ? m.end
        : m.end + ((text.codePointAt(m.end) ?? 0) > 0xffff ? 2 : 1)
  }
}

// --- schemas: plain JSON Schema, as a host would write them ----------------------------------

const TEXT = { type: 'string' }
/** A pattern is checked by tosijs-pattern, not by a schema: here it is any JSON value. */
const PATTERN = {}
const input = (
  more: Record<string, unknown> = {},
  required: string[] = []
) => ({
  type: 'object',
  properties: { pattern: PATTERN, text: TEXT, ...more },
  required: ['pattern', 'text', ...required],
  additionalProperties: false,
})
const MATCH = {
  type: 'object',
  properties: {
    text: TEXT,
    start: { type: 'integer' },
    end: { type: 'integer' },
    captures: { type: 'object', additionalProperties: {} },
    texts: { type: 'object', additionalProperties: TEXT },
    value: {},
  },
  required: ['text', 'start', 'end', 'captures', 'texts'],
  additionalProperties: false,
}

/** A match as plain data: what it matched, where, and what it captured. */
const matchData = (m: {
  text: string
  start: number
  end: number
  captures: unknown
  texts: unknown
  value: unknown
}) => ({
  text: m.text,
  start: m.start,
  end: m.end,
  captures: m.captures,
  texts: m.texts,
  value: m.value,
})

const options = (docs: string) =>
  ({ docs, effects: 'pure', cost: readingCost, timeoutMs: 0 } as const)

/**
 * The Pattern atoms. Each takes `pattern` (a pattern as JSON: `pattern.….toJSON()` from
 * tosijs-pattern) and `text`.
 */
export const patternAtoms = {
  patternMatches: defineAtom(
    'patternMatches',
    input(),
    { type: 'boolean' },
    async ({ pattern, text }: { pattern: unknown; text: string }, ctx) =>
      metered(ctx, 'patternMatches', pattern, (p, search) =>
        search((o) => p.matches(text, o))
      ),
    options('Does the whole text match the pattern?')
  ),
  patternOccursIn: defineAtom(
    'patternOccursIn',
    input(),
    { type: 'boolean' },
    async ({ pattern, text }: { pattern: unknown; text: string }, ctx) =>
      metered(ctx, 'patternOccursIn', pattern, (p, search) =>
        search((o) => p.occursIn(text, o))
      ),
    options('Does the pattern match anywhere in the text?')
  ),
  patternFind: defineAtom(
    'patternFind',
    input({ from: { type: ['integer', 'null'], minimum: 0 } }),
    { anyOf: [{ type: 'null' }, MATCH] },
    async (
      {
        pattern,
        text,
        from,
      }: { pattern: unknown; text: string; from?: number | null },
      ctx
    ) =>
      metered(ctx, 'patternFind', pattern, (p, search) => {
        const m = search((o) =>
          p.find(text, {
            meter: o.meter,
            maxSteps: o.maxSteps,
            from: from ?? 0,
          })
        )
        return m ? matchData(m) : null
      }),
    options('The first match in the text (at or after `from`), or null.')
  ),
  patternFindAll: defineAtom(
    'patternFindAll',
    input(),
    { type: 'array', items: MATCH },
    async ({ pattern, text }: { pattern: unknown; text: string }, ctx) =>
      metered(ctx, 'patternFindAll', pattern, (p, search) => {
        const out = []
        for (const m of eachMatch(ctx, 'patternFindAll', p, text, search))
          out.push(matchData(m))
        return out
      }),
    options('Every match in the text, in order, none overlapping.')
  ),
  patternReplaceAll: defineAtom(
    'patternReplaceAll',
    input({ with: TEXT }, ['with']),
    TEXT,
    async (
      {
        pattern,
        text,
        with: replacement,
      }: { pattern: unknown; text: string; with: string },
      ctx
    ) =>
      metered(ctx, 'patternReplaceAll', pattern, (p, search) => {
        // Found once to allow for what replacing builds, and again to replace: the library lists
        // every match before it writes one.
        const inserts = replacement.split('{').length - 1
        for (const m of eachMatch(ctx, 'patternReplaceAll', p, text, search)) {
          let longest = 0
          for (const name of Object.keys(m.texts))
            longest = Math.max(
              longest,
              String((m.texts as Record<string, unknown>)[name]).length
            )
          allocate(
            ctx,
            2 * (replacement.length + inserts * longest) + 1,
            'patternReplaceAll'
          )
        }
        return search((o) => p.replaceAll(text, replacement, o))
      }),
    options(
      'The text with every match replaced. `with` is a template: {name} inserts a capture.'
    )
  ),
  patternSplit: defineAtom(
    'patternSplit',
    input(),
    { type: 'array', items: TEXT },
    async ({ pattern, text }: { pattern: unknown; text: string }, ctx) =>
      metered(ctx, 'patternSplit', pattern, (p, search) => {
        const out: string[] = []
        let last = 0
        for (const m of eachMatch(ctx, 'patternSplit', p, text, search)) {
          if (m.end === m.start) continue
          allocate(ctx, PIECE_BYTES + 2 * (m.start - last), 'patternSplit')
          out.push(text.slice(last, m.start))
          last = m.end
        }
        out.push(text.slice(last))
        return out
      }),
    options('The pieces of the text between matches.')
  ),
  patternParse: defineAtom(
    'patternParse',
    input(),
    { type: 'object', additionalProperties: {} },
    async ({ pattern, text }: { pattern: unknown; text: string }, ctx) =>
      metered(ctx, 'patternParse', pattern, (p, search) => {
        const r = search((o) => p.parse(text, o)) as any
        return r.ok
          ? { ok: true, value: r.value, captures: r.captures }
          : {
              ok: false,
              error: {
                at: r.error.at,
                line: r.error.line,
                column: r.error.column,
                expected: r.error.expected,
                message: r.error.message,
              },
            }
      }),
    options(
      'Match the whole text and say what it means, or where it stopped and what it expected.'
    )
  ),
}
