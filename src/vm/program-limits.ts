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

/** Refuse a program past a limit, or one that isn't plain data. Gives the number of its parts, for what a look costs. */
export function admitProgram(program: unknown, where: string): number {
  const refuse = (why: string): never => {
    throw new Error(`${where}: this program ${why}`)
  }
  let parts = 1
  let characters = 0
  const spell = (text: string) => {
    characters += text.length
    if (characters > MAX_PROGRAM_CHARACTERS)
      refuse(`has more than ${MAX_PROGRAM_CHARACTERS} characters of text`)
  }
  const count = (more: number) => {
    parts += more
    if (parts > MAX_PROGRAM_PARTS)
      refuse(`has more than ${MAX_PROGRAM_PARTS} parts`)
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
        `is more than ${MAX_PROGRAM_DEPTH} levels deep, or holds itself. A long chain of + or else if is as deep as it is long`
      )
    const next: object[] = []
    for (const holder of level) {
      if (Array.isArray(holder)) {
        // its length is counted before any of it is read
        count(holder.length)
        for (let i = 0; i < holder.length; i++) take(holder, i, next)
        continue
      }
      const keys = Object.keys(holder)
      count(keys.length)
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
