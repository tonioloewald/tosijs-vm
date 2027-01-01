/**
 * How big a program may be, looked at once before it runs.
 *
 * A program may come from a model, a person or a network, and each of its lists and texts was once read by the code
 * that runs it, which had to ask each time how long it was, whether it was a list at all, and whether its items were
 * there. Some of that code forgot. So `checkAstVersion`, where every program enters, asks for all of it here: past
 * these limits nothing runs, and what runs is known to be plain and no bigger than this.
 *
 * They are far past what people write. Of 998 programs in our documentation and tests the largest was 5,474 bytes of
 * JSON and 20 levels deep, with at most 3 arguments in a call and names of 18 characters.
 *
 * The compiler reads these too.
 */
import { isSchemaBuilder } from './schema-kit'

/** Every value in a program: each object, list, text and number. */
export const MAX_PROGRAM_PARTS = 50_000
/** The characters of all its texts and keys. */
export const MAX_PROGRAM_CHARACTERS = 1024 * 1024
/** Objects and lists inside each other. `a + b + c…` and `else if` go one or two deeper each time. */
export const MAX_PROGRAM_DEPTH = 1000
/** Arguments to one call. */
export const MAX_ARGUMENTS = 32
/** Characters in a name a program writes: of a variable, a function, a method. Not of a key, which is data. */
export const MAX_NAME = 512

/** The fields that hold the arguments of a call. */
const isArguments = (key: string, holder: any) =>
  key === 'arguments'
    ? holder.$expr !== undefined
    : key === 'args' && (holder.op === 'callLocal' || holder.op === 'Error')

/** `Object.prototype` or `Array.prototype`, of any realm. What a host adds to one of its own is its business. */
const isLanguages = (prototype: object): boolean =>
  Object.hasOwn(prototype, 'constructor') &&
  (Object.hasOwn(prototype, 'hasOwnProperty') || Array.isArray(prototype))

/**
 * Whether anything but a method could be read from it that isn't its own. A program a host passes as an object may hold
 * a date, or an instance of a class, as data. `known` has the prototypes already found to hold nothing else, so that
 * each is read once, however many share it.
 */
const inheritsData = (holder: object, known: Set<object>): boolean => {
  let above = Object.getPrototypeOf(holder)
  for (let i = 0; above !== null && !known.has(above); i++) {
    if (i > MAX_CLASSES) return true
    if (!isLanguages(above))
      for (const key of Reflect.ownKeys(above)) {
        const { value } = Object.getOwnPropertyDescriptor(above, key)!
        if (typeof value !== 'function' && typeof key === 'string') return true
      }
    known.add(above)
    above = Object.getPrototypeOf(above)
  }
  return false
}
/** How far a class may be from its first: one that extends another, and so on. */
const MAX_CLASSES = 10

/**
 * Refuse a program past a limit, or one that isn't plain data. Gives the number of its parts. `pay` is told of them as
 * they are read, so that one that is refused has paid too.
 */
export function admitProgram(
  program: unknown,
  where: string,
  pay?: (parts: number) => void
): number {
  const refuse = (why: string): never => {
    throw new Error(`${where}: this program ${why}`)
  }
  const known = new Set<object>()
  let parts = 1
  let characters = 0
  const spell = (text: string) => {
    characters += text.length
    if (characters > MAX_PROGRAM_CHARACTERS)
      refuse(`has more than ${MAX_PROGRAM_CHARACTERS} characters of text`)
  }
  /** `listed`: they have been, and cost that much whatever comes of it */
  const count = (more: number, listed: boolean) => {
    parts += more
    const isOver = parts > MAX_PROGRAM_PARTS
    if (listed || !isOver) pay?.(more)
    if (isOver) refuse(`has more than ${MAX_PROGRAM_PARTS} parts`)
  }
  let level: object[] = []
  const take = (holder: object, key: string | number, next: object[]) => {
    const field = Object.getOwnPropertyDescriptor(holder, key)
    if (!field) return refuse('has a list with an empty place')
    if (!('value' in field))
      return refuse('holds an accessor: only data can be a program')
    const { value } = field
    if (typeof value === 'string') spell(value)
    else if (value !== null && typeof value === 'object')
      // a host may give its contract as a tosijs-schema builder, which is the schema it holds
      next.push(
        holder === program &&
          (key === 'inputSchema' || key === 'outputSchema') &&
          isSchemaBuilder(value)
          ? (value.schema as object)
          : value
      )
  }
  if (program !== null && typeof program === 'object') level.push(program)
  for (let depth = 1; level.length > 0; depth++) {
    if (depth > MAX_PROGRAM_DEPTH)
      refuse(
        `is more than ${MAX_PROGRAM_DEPTH} levels deep, or holds itself. A long chain of + or else if is as deep as it is long, and its schemas count`
      )
    const next: object[] = []
    for (const holder of level) {
      if (inheritsData(holder, known))
        refuse(
          'holds an object that inherits data: only its own fields can be a program'
        )
      if (Array.isArray(holder)) {
        // its length is counted before any of it is read
        count(holder.length, false)
        for (let i = 0; i < holder.length; i++) take(holder, i, next)
        continue
      }
      const keys = Object.keys(holder)
      count(keys.length, true)
      for (const key of keys) {
        spell(key)
        take(holder, key, next)
        const list = next.at(-1)
        if (
          Array.isArray(list) &&
          list.length > MAX_ARGUMENTS &&
          isArguments(key, holder) &&
          list === (holder as any)[key]
        )
          refuse(
            `gives a call ${list.length} arguments, and ${MAX_ARGUMENTS} is the most: give it a list`
          )
      }
    }
    level = next
  }
  return parts
}
