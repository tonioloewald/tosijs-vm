/**
 * What an engine keeps for an object or a list beyond its slots and its names' text, which the heap
 * estimate counts (`estimateBytes`). Measured on Node and Bun by `engine-bytes.test.ts`, which holds
 * these to what the engines really take.
 */
import { isNumberText } from './guest-key-map'

/** An object's header. */
export const OBJECT_BYTES = 24
/** An object of this many keys, before its slots: an engine starts one with room for four. */
export const objectBytes = (keys: number): number =>
  OBJECT_BYTES + 8 * Math.max(0, 4 - keys)
/** An empty list, and the slots an engine leaves ready when one is added. */
export const LIST_BYTES = 96
/** A string's header. One of a character or two is shared, and takes none. */
export const TEXT_BYTES = 16
/** A number that is no 32-bit whole number, where a slot holds a pointer to it. */
export const FRACTION_BYTES = 16
/**
 * A step in a sequence of names no object of the run has had: the engines describe each sequence
 * once and share it, and so does our own record of the sequences seen.
 */
export const NAME_STEP_BYTES = 160

/** An entry of a `Map`: its key, its value and its place in the table. */
export const ENTRY_BYTES = 64

/** The bytes `text` holds, wherever it stands. */
export const textBytes = (text: string): number =>
  (text.length > 2 ? TEXT_BYTES : 0) + text.length * 2

/** Does a slot hold a pointer to this number, not the number? */
export const isFraction = (x: number): boolean => (x | 0) !== x

export const isIndexText = (k: unknown): boolean =>
  isNumberText(k) && ((k as string).length === 1 || (k as string)[0] !== '0')

/**
 * The table an engine keeps for an object's number-like names. It is a list, up to the largest of
 * them: `{ '1000': x }` is 1,517 slots on Node. A key past its end makes it half as long again as
 * that key, unless it is 1,024 or more past it or the list would be mostly empty: then a table of the
 * keys there are. Added smallest first they stretch it furthest, so that is what is counted.
 */
function indexTableBytes(indexes: number[]): number {
  if (indexes.length === 0) return 0
  const sorted = Float64Array.from(indexes).sort()
  const grown = (k: number) => Math.floor((k + 1) * 1.5) + 16
  const full = (slots: number, keys: number) => slots <= 27 * keys
  const sparse = 144 + 64 * sorted.length
  let slots = 0
  let least = 0
  for (let i = 0; i < sorted.length; i++) {
    const k = sorted[i]
    if (k < slots) continue
    const next = grown(k)
    if (k - slots < 1024 && (next <= 5000 || full(next, i + 1))) slots = next
    else {
      // where Node gives the list up, Bun goes on, to about this; and Bun keeps the list there was
      // beside the table that takes over from it
      least = 8 * slots + sparse
      if (k - slots < 1024 && k < 100_000) least = Math.max(least, 8400)
      slots = -1
      break
    }
  }
  const last = grown(sorted[sorted.length - 1])
  if (slots < 0 && full(last, sorted.length)) slots = last
  return slots < 0 ? Math.max(least, sparse) : 8 * slots
}

/** What an object with these names keeps for the number-like ones. */
export function indexNamesBytes(names: readonly unknown[]): number {
  let indexes: number[] | undefined
  for (const k of names) if (isIndexText(k)) (indexes ??= []).push(Number(k))
  return indexes ? indexTableBytes(indexes) : 0
}

/** The same for an object's own `Object.keys`, which list the number-like ones first. */
export function indexKeysBytes(keys: readonly string[]): number {
  if (keys.length === 0 || !isIndexText(keys[0])) return 0
  const indexes: number[] = []
  for (const k of keys) {
    if (!isIndexText(k)) break
    indexes.push(Number(k))
  }
  return indexTableBytes(indexes)
}

/**
 * What the number-like names in a JSON text come to once it is parsed, all its objects together.
 * One pass, before `JSON.parse` makes any of them: one call can make thousands.
 */
export function jsonIndexBytes(text: string): number {
  let total = 0
  const open: number[][] = []
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 0x7b) open.push([])
    else if (c === 0x7d) total += indexTableBytes(open.pop() ?? [])
    else if (c === 0x22) {
      let name = ''
      for (i++; i < text.length && text.charCodeAt(i) !== 0x22; i++) {
        let digit = text[i]
        if (digit === '\\') {
          // a digit may be written \u0031, and nothing else a number is made of is ever escaped
          digit = text.slice(i + 1, i + 5) === 'u003' ? text[i + 5] ?? '' : 'x'
          i += digit === 'x' ? 1 : 5
        }
        if (name.length < 11) name += digit
      }
      let next = i + 1
      while (text.charCodeAt(next) <= 0x20) next++
      if (text[next] === ':' && open.length > 0 && isIndexText(name))
        open[open.length - 1].push(Number(name))
    }
  }
  return total
}

/** Lists that were longer once. An engine may keep the room, so the longest a list was counts. */
const LONGEST = new WeakMap<object, number>()

/** A list was `length` long before a change that may have shortened it. */
export function noteLonger(list: unknown[], length: number): void {
  if (list.length < length && length > (LONGEST.get(list) ?? 0))
    LONGEST.set(list, length)
}

/**
 * The slots a list has room for once something was put in front of its end: an engine that moves it
 * leaves more than it needs. Bun left twice the length, and a list of 181 held 2.6 times its count.
 */
export const roomInFront = (length: number): number => Math.ceil(length * 1.5)

/** A list has room for `slots`, whatever its length. */
export function noteRoom(list: unknown[], slots: number): void {
  if (slots > slotsHeld(list)) LONGEST.set(list, slots)
}

/** The slots a list holds: those in use, or as many as it ever had. */
export const slotsHeld = (list: unknown[]): number =>
  Math.max(list.length, LONGEST.get(list) ?? 0)

/** The sequences of names a run's objects have had, so that each step is charged once. */
export class NameSequences {
  /** by a hash of the names so far: two that met would be charged as one */
  private seen = new Set<string>()
  private last: readonly string[] = []

  /** How many steps of this object's names are new. `names` are its `Object.keys`. */
  add(names: readonly string[]): number {
    const last = this.last
    let same = 0
    while (same < names.length && names[same] === last[same]) same++
    if (same === names.length && same === last.length) return 0
    this.last = names
    const steps: string[] = []
    let a = 0x811c9dc5
    let b = 0x1b873593
    for (const name of names) {
      if (isIndexText(name)) continue
      // the ends of a long name, and its length: such a name's text already costs more than its step
      const skip = name.length > 64 ? name.length - 64 : 0
      for (let i = 0; i < name.length; i++) {
        if (i === 32) i += skip
        const c = name.charCodeAt(i)
        a = Math.imul(a ^ c, 0x01000193)
        b = Math.imul(b ^ c, 0x5bd1e995)
        b ^= b >>> 13
      }
      a = Math.imul(a ^ (0x10000 + name.length), 0x01000193)
      b = Math.imul(b ^ (0x20000 + name.length), 0x5bd1e995)
      steps.push('s' + (a >>> 0).toString(36) + '_' + (b >>> 0).toString(36))
    }
    let fresh = 0
    for (let i = steps.length - 1; i >= 0 && !this.seen.has(steps[i]); i--) {
      this.seen.add(steps[i])
      fresh++
    }
    return fresh
  }
}
