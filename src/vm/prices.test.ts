/**
 * Every price the VM charges is charged, and as many times as it should be (#5543).
 *
 * A price fails in two directions. Too low, it shows on a clock, and the pace rows see it. Too high, or
 * never connected to anything, every clock reads green: two prices here had been left behind by the code
 * that used them. So each row runs a small program in the VM and in a copy where that ONE price is
 * doubled (`one-price-doubled.probe.ts`). The difference is that price's own charge, whatever else the
 * program pays, and it must be the price times the count the row states.
 *
 * The constants are found by parsing: every top-level number in a shipped file is a row here, or is in
 * NOT_PRICES with what it is. A new one fails until it is in one of them.
 *
 * What it cannot see: whether a price is the RIGHT one (the pace rows judge that); a number written where
 * it is used, or in a table (an atom's `cost`, `WEIGHT` in schema-check.ts); and a second use of a price
 * that no row's program reaches.
 */
import { describe, it, expect } from 'bun:test'
import { s } from 'tosijs-schema'
import { transpile } from '../ajs/core'
import { CONSTANTS, pricedVms, type Vm } from './one-price-doubled.probe'

const STEP = 0.00002 // FUEL_PER_METER_STEP
const SCAN = 5 // SCAN_STEPS_PER_CHAR
const CHAR = 0.0001 // STRING_FUEL_PER_CHAR
const BYTE = 0.00005 // FUEL_PER_ALLOCATED_BYTE
const CHECK = 0.00025 // SCHEMA_STEP_FUEL

interface Row {
  /** the body of the program, or a version 1 program */
  body: string | object
  /** functions the program has beside its own */
  helpers?: string
  args?: (n: number) => Record<string, unknown>
  /** two sizes; the counts are compared between them, so what does not grow with n is left out */
  sizes?: [number, number]
  /** how many times the price is paid at n: in fuel, or in bytes for a `heap` row */
  count: (n: number) => number
  /** the price divides: it is an amount that one unit of fuel, or one step, covers */
  divides?: true
  /**
   * Measured in memory, not in fuel: `true`, by the smallest `maxHeapBytes` the program runs in. At its
   * limit the VM measures what it holds and drops its estimate, so what only the estimate has is `held`:
   * the program returns the estimate, read by a host's atom.
   */
  heap?: true | 'held'
  trace?: true
}

const x = (n: number) => 'x'.repeat(n)
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i)
const keyed = (n: number, value: unknown) =>
  Object.fromEntries(upTo(n).map((i) => ['k' + i, value]))
const nested = (n: number) => {
  let v: unknown[] = []
  for (let i = 1; i < n; i++) v = [v]
  return v
}
const isValid = (value: string, schema: string) =>
  `const y = Schema.isValid(${value}, ${schema}); return { n: 1 }`

const PRICES: Record<string, Row> = {
  // --- expressions and text
  'runtime.ts › EXPR_FUEL_COST': {
    // `i < n` and `i + 1` are three nodes each
    body: 'let i = 0; while (i < n) { i = i + 1 }; return { i }',
    args: (n) => ({ n }),
    count: (n) => 6 * n,
  },
  'runtime.ts › STRING_FUEL_PER_CHAR': {
    body: 'const y = hash({ value: s }); return { n: 1 }',
    args: (n) => ({ s: x(n) }),
    count: (n) => n,
  },
  'runtime.ts › FUEL_PER_ALLOCATED_BYTE': {
    body: "const y = s + '|'; return { n: 1 }",
    args: (n) => ({ s: x(n) }),
    count: (n) => 2 * n,
  },
  'string-methods.ts › FUEL_PER_METER_STEP': {
    body: "const y = s.indexOf('q'); return { n: 1 }",
    args: (n) => ({ s: x(n) }),
    count: (n) => n * SCAN,
  },
  'string-methods.ts › SCAN_STEPS_PER_CHAR': {
    body: "const y = s.indexOf('q'); return { n: 1 }",
    args: (n) => ({ s: x(n) }),
    count: (n) => n * STEP,
  },
  'string-methods.ts › REPLACEMENT_STEPS_PER_CHAR': {
    body: "const y = 'a'.replace('a', s); return { n: 1 }",
    args: (n) => ({ s: x(n) }),
    count: (n) => n * STEP,
  },
  'runtime.ts › UNSHARE_ESCAPED_UNITS_PER_CHAR': {
    body: 'const y = s.slice(1); return { n: 1 }',
    args: (n) => ({ s: '\u0001'.repeat(n) }),
    count: (n) => n * SCAN * STEP,
  },
  'string-methods.ts › UNICODE_SCAN_UNITS_PER_CHAR': {
    body: "const y = s.normalize('NFC'); return { n: 1 }",
    args: (n) => ({ s: 'é'.repeat(n) }),
    count: (n) => n * SCAN * STEP,
  },
  'string-methods.ts › NORMALIZE_UNITS_PER_CHAR_SQUARED': {
    body: "const y = s.normalize('NFC'); return { n: 1 }",
    args: (n) => ({ s: 'é'.repeat(n) }),
    count: (n) => n * n * SCAN * STEP,
  },
  'string-methods.ts › COLLATE_UNITS_PER_CHAR': {
    // both strings are read
    body: 'const y = s.localeCompare(s); return { n: 1 }',
    args: (n) => ({ s: 'é'.repeat(n) }),
    count: (n) => 2 * n * SCAN * STEP,
  },
  'runtime.ts › TEMPLATE_PLACEHOLDER_STEPS': {
    body: 'const y = template({ tmpl: s, vars: { a: 1 } }); return { n: 1 }',
    args: (n) => ({ s: '{{a}}'.repeat(n) }),
    count: (n) => n * STEP,
  },
  'runtime.ts › URL_PARSE_UNITS_PER_CHAR_SQUARED': {
    body: 'const y = httpFetch({ url: s }); return { n: 1 }',
    args: (n) => ({ s: 'https://example.com/'.padEnd(n, 'x') }),
    count: (n) => n * n * SCAN * STEP,
  },

  // --- lists and objects
  'runtime.ts › KEY_WORK': {
    body: 'const y = Object.keys(o); return { n: 1 }',
    args: (n) => ({ o: keyed(n, 1) }),
    count: (n) => n * CHAR,
  },
  'runtime.ts › LOOK_UNITS': {
    // refused: the joined text would be larger than any run may hold
    body: 'try { const y = a.join(s) } catch (e) { const z = 1 }; return { n: 1 }',
    args: (n) => ({ a: upTo(n), s: x(2e6) }),
    count: (n) => n * CHAR,
  },
  'runtime.ts › HEAP_WALK_FUEL_PER_NODE': {
    body: 'const y = a; return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n,
  },
  'runtime.ts › SLOT_BYTES': {
    body: 'const y = a.slice(0); return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n * BYTE,
  },
  'runtime.ts › WIDE_SLOT_BYTES': {
    // a copy of an object with more than 16 keys, held
    body: 'const y = { ...o }; const held = heldBytes({}); return { held }',
    args: (n) => ({ o: keyed(n, 1) }),
    // where `o` is bound, where the spread (an Object.assign) takes its keys, where its first
    // argument gains them (it may be one the program holds already), and where `y` is bound
    count: (n) => 4 * n,
    heap: 'held',
  },
  'runtime.ts › SCALAR_STRING_BYTES': {
    body: 'const y = JSON.stringify(a); return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n * BYTE,
  },
  'runtime.ts › PRINT_UNITS_PER_LEVEL': {
    // a list at each depth from 1 to n, in walk units (HEAP_WALK_FUEL_PER_NODE)
    body: 'const y = JSON.stringify(a); return { n: 1 }',
    args: (n) => ({ a: nested(n) }),
    count: (n) => ((n * (n + 1)) / 2) * 0.001,
  },
  'runtime.ts › ELEMENT_TEST_STEPS': {
    body: 'const y = a.filter((v) => v > 1); return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n * STEP,
  },
  // (in order already, so each item is compared once)
  'runtime.ts › COMPARE_STEPS': {
    body: 'const y = a.toSorted((v, w) => v - w); return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n * STEP,
  },
  'runtime.ts › ADMIT_PART_STEPS': {
    body: "const r = agentRun({ agentId: { $ajs: 2, op: 'seq', steps: [], more: a }, input: {} }); return { n: 1 }",
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n * STEP,
  },
  'runtime.ts › SORT_ITEM_STEPS': {
    body: 'const y = a.toSorted((v, w) => v - w); return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n * STEP,
  },
  'runtime.ts › WRAPPER_BYTES': {
    body: "let i = 0; while (i < n) { const d = Date('2020-01-01'); i = i + 1 }; return { n: 1 }",
    args: (n) => ({ n }),
    count: (n) => n * BYTE,
  },

  // --- Sets
  'guest-key-map.ts › SET_MEMBER_BYTES': {
    body: 'const y = Set(a); return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n * BYTE,
  },
  'guest-key-map.ts › HASH_UNITS_PER_CHAR': {
    // past 16,383 characters a member is hashed by the VM: to look for it, and to add it
    body: 'const y = Set([]); y.add(s); return { n: 1 }',
    args: (n) => ({ s: x(n) }),
    sizes: [20_000, 30_000],
    count: (n) => 2 * n * CHAR,
  },
  'guest-key-map.ts › SET_INDEX_BYTES': {
    body: 'const y = a.map((v) => Set([])); return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n,
    heap: true,
  },
  'guest-key-map.ts › LONG_ENTRY_BYTES': {
    body: 'const y = Set(a); return { n: 1 }',
    args: (n) => ({ a: upTo(n).map((i) => x(16_384) + i) }),
    sizes: [4, 8],
    count: (n) => n,
    heap: true,
  },

  'guest-key-map.ts › NUMBER_ENTRY_BYTES': {
    body: 'const y = Set(a); return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n,
    heap: true,
  },

  // --- across the host's boundary
  'vm.ts › ARG_BYTES_PER_FUEL': {
    body: 'return { n: 1 }',
    args: (n) => ({ s: x(n) }),
    sizes: [8_000, 80_000],
    count: (n) => 2 * n,
    divides: true,
  },
  'runtime.ts › WALK_SLOT_FUEL': {
    body: "const y = storeGet({ key: 'list' + n }); return { n: 1 }",
    args: (n) => ({ n }),
    count: (n) => n,
  },
  'runtime.ts › WALK_CONTAINER_FUEL': {
    body: "const y = storeGet({ key: 'lists' + n }); return { n: 1 }",
    args: (n) => ({ n }),
    count: (n) => n,
  },
  'runtime.ts › SCOPE_NAME_BYTES': {
    // each turn's block binds one new name, to a number
    body: 'let i = 0; while (i < n) { const a = i; i = a + 1 }; const held = heldBytes({}); return { held }',
    args: (n) => ({ n }),
    count: (n) => n,
    heap: 'held',
  },
  // --- what an engine keeps beyond slots and text, for each one an argument holds
  'held-bytes.ts › OBJECT_BYTES': {
    body: 'const held = heldBytes({}); return { held }',
    args: (n) => ({ a: upTo(n).map(() => ({})) }),
    count: (n) => n,
    heap: 'held',
  },
  'held-bytes.ts › LIST_BYTES': {
    body: 'const held = heldBytes({}); return { held }',
    args: (n) => ({ a: upTo(n).map(() => []) }),
    count: (n) => n,
    heap: 'held',
  },
  'held-bytes.ts › TEXT_BYTES': {
    body: 'const held = heldBytes({}); return { held }',
    args: (n) => ({ a: upTo(n).map((i) => `text ${i}`) }),
    count: (n) => n,
    heap: 'held',
  },
  'held-bytes.ts › TABLE_FUEL': {
    // `{ '1000': x }` has a table of 1,517 slots
    body: 'const y = JSON.parse(s); return { n: 1 }',
    args: (n) => ({ s: JSON.stringify(upTo(n).map(() => ({ 1000: 1 }))) }),
    count: (n) => n * 1517 * 8 * BYTE,
  },
  'held-bytes.ts › FRACTION_BYTES': {
    body: 'const held = heldBytes({}); return { held }',
    args: (n) => ({ a: upTo(n).map((i) => i + 0.5) }),
    count: (n) => n,
    heap: 'held',
  },
  'held-bytes.ts › WHOLE_BYTES': {
    body: 'const held = heldBytes({}); return { held }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => n,
    heap: 'held',
  },
  'held-bytes.ts › NAME_STEP_BYTES': {
    body: 'const held = heldBytes({}); return { held }',
    args: (n) => ({ a: upTo(n).map((i) => ({ ['k' + i]: 1 })) }),
    count: (n) => n,
    heap: 'held',
  },
  'held-bytes.ts › ENTRY_BYTES': {
    body: "let i = 0; while (i < n) { memoize({ key: 'k' + i, steps: [] }); i = i + 1 }; const held = heldBytes({}); return { held }",
    args: (n) => ({ n }),
    count: (n) => n,
    heap: 'held',
  },
  'runtime.ts › STEP_BYTES': {
    // a call inside a call: the call, its body, the `if` and its block
    helpers:
      'function down(n) { if (n > 0) { const r = down(n - 1) }; return 0 }',
    body: 'const r = down(n); return { n }',
    args: (n) => ({ n }),
    sizes: [100, 200],
    count: (n) => 4 * n,
    heap: true,
  },
  'runtime.ts › DATE_PRINT_BYTES': {
    body: "const y = a.join(''); return { n: 1 }",
    args: (n) => ({ a: upTo(n).map((i) => new Date(i)) }),
    count: (n) => n * BYTE,
  },
  'runtime.ts › OMITTED_KEY_BYTES': {
    // one object of n keys with no value, in 101 places: 100 more than it is
    body: "const y = storeSet({ key: 'k0', value: a }); return { n: 1 }",
    args: (n) => ({ a: Array(101).fill(keyed(n, undefined)) }),
    // past what sharing may add for nothing
    sizes: [1000, 2000],
    count: (n) => 100 * n * BYTE,
  },
  'runtime.ts › PLACE_SLOTS': {
    // at the innermost of n lists the walk is inside all of them
    body: 'const y = a.flat(1000); return { n: 1 }',
    args: (n) => ({ a: nested(n) }),
    count: (n) => n * 8,
    heap: true,
  },
  'runtime.ts › TRACE_EVENT_BYTES': {
    // a loop's turn is an assignment and the block around it: an event each
    body: 'let i = 0; while (i < n) { i = i + 1 }; const held = heldBytes({}); return { held }',
    args: (n) => ({ n }),
    count: (n) => 2 * n,
    heap: 'held',
    trace: true,
  },

  // --- programs a program runs
  'runtime.ts › TRANSPILE_FUEL_PER_CHAR': {
    body: 'const y = transpileCode({ code: s }); return { n: 1 }',
    args: (n) => ({ s: x(n) }),
    count: (n) => n,
  },
  'runtime.ts › KEY_COPY_STEPS': {
    body: "const y = runCode({ code: 'x', args: o }); return { n: 1 }",
    args: (n) => ({ o: keyed(n, 1) }),
    count: (n) => n * STEP,
  },

  // --- schemas
  'runtime.ts › VALIDATION_FUEL_PER_STEP': {
    // the program's own schema: four nodes, against the arguments, `a` and each item
    body: 'return { n: 1 }',
    args: (n) => ({ a: upTo(n) }),
    count: (n) => 4 * (n + 2),
  },
  'runtime.ts › SCHEMA_COPY_FUEL': {
    body: 'const y = Schema.object(o); return { n: 1 }',
    args: (n) => ({ o: keyed(n, { type: 'string' }) }),
    count: (n) => n,
  },
  'runtime.ts › SCHEMA_READ_STEPS': {
    // each `{ type: 'string' }`: the schema, its keyword and the word
    body: 'const y = Schema.object(o); return { n: 1 }',
    args: (n) => ({ o: keyed(n, { type: 'string' }) }),
    count: (n) => 3 * n * CHECK,
  },
  'runtime.ts › SCHEMA_STEP_FUEL': {
    body: isValid('s', "{ type: 'string', format: 'date' }"),
    args: (n) => ({ s: x(n) }),
    sizes: [1_000, 2_000],
    count: (n) => n / 5,
  },
  'schema-check.ts › CHARS_PER_STEP': {
    body: isValid('s', "{ type: 'string', format: 'date' }"),
    args: (n) => ({ s: x(n) }),
    sizes: [1_000, 2_000],
    count: (n) => n * CHECK,
    divides: true,
  },
  'schema-check.ts › EMOJI_CHARS_PER_STEP': {
    body: isValid('s', "{ type: 'string', format: 'emoji' }"),
    args: (n) => ({ s: '😀'.repeat(n / 2) }),
    sizes: [1_000, 2_000],
    count: (n) => n * CHECK,
    divides: true,
  },
  'schema-check.ts › COMPARED_PER_STEP': {
    body: isValid('s', 'c'),
    args: (n) => ({ s: x(n), c: { type: 'string', const: x(n) } }),
    sizes: [12_800, 25_600],
    count: (n) => n * CHECK,
    divides: true,
  },
  'schema-check.ts › NAME_CHARS_PER_STEP': {
    body: isValid('o', 'c'),
    args: (n) => ({ o: { a: 1 }, c: { type: 'object', required: [x(n)] } }),
    sizes: [1_600, 3_200],
    count: (n) => n * CHECK,
    divides: true,
  },
  'schema-check.ts › REMAINDER_BITS_PER_STEP': {
    // each item is 2 ** 400
    body: isValid('a', "{ type: 'array', items: { multipleOf: 1 } }"),
    args: (n) => ({ a: upTo(n).map(() => 2 ** 400) }),
    count: (n) => n * 400 * CHECK,
    divides: true,
  },

  // --- version 1's `return`, which names what it returns in a schema
  'runtime.ts › RETURNED_NAME_FUEL': {
    body: {
      op: 'seq',
      steps: [{ op: 'return', schema: { type: 'object', properties: null } }],
    },
    count: (n) => n,
  },
  'runtime.ts › COPIED_VALUE_BYTES': {
    body: {
      op: 'seq',
      steps: [{ op: 'return', schema: { type: 'object', properties: null } }],
    },
    count: (n) => n,
    heap: true,
  },
}

const NOT_PRICES: Record<string, string> = {
  'runtime.ts › WIDE_KEYS': 'a limit',
  'admission.ts › MAX_TIMER_MS': 'a limit',
  'admission.ts › MAX_SCHEMA_SIZE': 'a limit',
  'admission.ts › MAX_SCHEMA_DEPTH': 'a limit',
  'admission.ts › MAX_KEY_LENGTH': 'a limit',
  'admission.ts › MAX_CONSOLE_LENGTH': 'a limit',
  'runtime.ts › DEFAULT_MAX_KEY_LENGTH': 'a limit',
  'runtime.ts › DEFAULT_MAX_CONSOLE_LENGTH': 'a limit',
  'admission.ts › DEFAULT_MAX_SOURCE_BYTES': 'a limit',
  'ast-version.ts › AST_VERSION': 'a version',
  'ast-version.ts › BUILDER_AST_VERSION': 'a version',
  'ast-version.ts › AST_VERSION_LEGACY': 'a version',
  'guest-key-map.ts › V8_HASHED_LENGTH':
    "a fact about V8: where the VM's own hash begins",
  'json-text.ts › BACKSLASH': 'a character',
  'json-text.ts › COLON': 'a character',
  'json-text.ts › MARK': 'a character',
  'json-text.ts › PIECES': 'how many pieces of text are joined at a time',
  'json-text.ts › QUOTE': 'a character',
  'procedure-store.ts › DEFAULT_PROCEDURE_TTL': 'a limit',
  'procedure-store.ts › DEFAULT_MAX_AST_SIZE': 'a limit',
  'procedure-store.ts › DEFAULT_MAX_PROCEDURES': 'a limit',
  'procedure-store.ts › DEFAULT_MAX_STORE_BYTES': 'a limit',
  'procedure-store.ts › MAX_PROCEDURE_TOKEN': 'a limit',
  'runtime.ts › CLOCK_SLICE_MS': 'how often the clock is read',
  'runtime.ts › CLOCK_EVERY_STEPS': 'how often the clock is read',
  'runtime.ts › CLOCK_EVERY_FUEL': 'how often the clock is read',
  'runtime.ts › MEMBRANE_MAX_BYTES': 'a limit',
  'runtime.ts › DEFAULT_MAX_DEPTH': 'a limit',
  'runtime.ts › JSON_CYCLE': 'an answer, not a number',
  'runtime.ts › JSON_TOO_DEEP': 'an answer, not a number',
  'runtime.ts › HOST_STRING_CAP': 'a limit',
  'runtime.ts › DOOR_FREE_EXCESS':
    'an allowance: bytes over a limit that are not refused',
  'runtime.ts › URL_MAX': 'a limit',
  'runtime.ts › DATE_TEXT_MAX': 'a limit',
  'runtime.ts › COMPARE_FREE_CHARS':
    'an allowance: a comparison this short is free',
  'runtime.ts › DEFAULT_MAX_SCHEMA_SIZE': 'a limit',
  'runtime.ts › DEFAULT_MAX_SCHEMA_DEPTH': 'a limit',
  'runtime.ts › MAX_UNPAID_STEPS': 'a limit',
  'runtime.ts › MAX_HEAP_BYTES': 'a limit',
  'runtime.ts › MAX_THROWN_MESSAGE': 'a limit',
  'runtime.ts › MAX_CALL_DEPTH': 'a limit',
  'runtime.ts › MAX_AGENT_DEPTH': 'a limit',
  'runtime.ts › STACK_BREAK_EVERY': 'how often the stack is let go',
  'runtime.ts › ABANDON_GRACE_MS': 'a time',
  'runtime.ts › MAX_RUNCODE_DEPTH': 'a limit',
  'runtime.ts › MAX_RANDOM_LENGTH': 'a limit',
  'schema-check.ts › MANY_KEYS':
    'where a list of names starts to cost three times as much',
  'string-methods.ts › NATIVE_NEEDLE_MAX': 'which search is used',
  'string-methods.ts › UNICODE_TEXT_MAX': 'a limit',
  'string-methods.ts › MARK_RUN_MAX': 'a limit',
  'vm.ts › MIN_DEFAULT_RUN_TIMEOUT_MS': 'a time',
  'program-limits.ts › MAX_CLASSES': 'a limit',
  'program-limits.ts › MAX_ARGUMENTS': 'a limit',
  'program-limits.ts › MAX_NAME': 'a limit',
  'program-limits.ts › MAX_PROGRAM_CHARACTERS': 'a limit',
  'program-limits.ts › MAX_PROGRAM_DEPTH': 'a limit',
  'program-limits.ts › MAX_PROGRAM_PARTS': 'a limit',
  'vm.ts › DEFAULT_ARGS_MAX_BYTES': 'a limit',
  'vm.ts › MAX_VALIDATION_PATHS': 'a limit',
  'vm.ts › MAX_VALIDATION_STEPS': 'a limit',
}

const capabilities = {
  fetch: async () => ({ ok: true, status: 200, body: '' }),
  store: {
    get: async (key: string) => {
      const n = Number(/\d+/.exec(key)![0])
      return key.startsWith('lists') ? upTo(n).map(() => []) : upTo(n)
    },
    set: async () => {},
  },
  code: {
    transpile: () => ({
      $ajs: 2,
      op: 'seq',
      steps: [{ op: 'return', value: { a: 1 } }],
    }),
  },
}

const vms = await pricedVms()

/** The program of a row at n. A version 1 program names what it returns: n names. */
function programOf(row: Row, n: number): any {
  if (typeof row.body !== 'string') {
    const program = structuredClone(row.body) as any
    program.steps[0].schema.properties = keyed(n, {})
    return program
  }
  const names = Object.keys(row.args!(2)).join(', ')
  return transpile(
    `${row.helpers ?? ''}\nfunction f({ ${names} }) { ${row.body} }`
  ).ast
}

async function paid(vm: Vm, row: Row, n: number): Promise<number> {
  const heldBytes = vm.defineAtom(
    'heldBytes',
    s.object({}),
    s.number,
    async (_, ctx: any) => ctx.heapAccount.bytes,
    { docs: 'the estimate of what the run holds' }
  )
  const agent = new vm.AgentVM({ heldBytes }, { coreAtoms: 'all' })
  const program = programOf(row, n)
  const run = (maxHeapBytes?: number) =>
    agent.run(program, row.args?.(n) ?? {}, {
      fuel: 1e6,
      capabilities: capabilities as any,
      context: { allowedFetchDomains: ['example.com'] },
      trace: row.trace,
      ...(maxHeapBytes ? { maxHeapBytes } : {}),
    } as any)
  const free = await run()
  if (free.error)
    throw new Error(`the row's program fails: ${free.error.message}`)
  if (!row.heap) return free.fuelUsed
  if (row.heap === 'held') return (free.result as any).held
  let fails = 0
  let runs = 1 << 26
  while (runs - fails > 1) {
    const middle = (runs + fails) >> 1
    const r = await run(middle)
    if (r.error && !/Heap limit/.test(r.error.message)) throw r.error
    if (r.error) fails = middle
    else runs = middle
  }
  return runs
}

describe('the prices of the VM', () => {
  it('every number is a price with a row, or is listed as something else', () => {
    expect(CONSTANTS.length).toBeGreaterThan(50)
    expect([...Object.keys(PRICES), ...Object.keys(NOT_PRICES)].sort()).toEqual(
      [...CONSTANTS].sort()
    )
  })

  for (const [constant, row] of Object.entries(PRICES))
    it(constant, async () => {
      const [small, large] = row.sizes ?? [100, 200]
      const doubled = await vms.doubled(constant)
      const extra = async (n: number) =>
        (await paid(doubled, row, n)) - (await paid(vms.plain, row, n))
      const price = vms.valueOf(constant)
      const expected =
        (row.count(large) - row.count(small)) *
        (row.divides ? -1 / (2 * price) : price)
      const actual = (await extra(large)) - (await extra(small))
      expect({ units: actual / expected }).toEqual({
        units: expect.closeTo(1, 6),
      })
    })
})
