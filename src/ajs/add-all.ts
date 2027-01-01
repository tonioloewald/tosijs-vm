/** `list.push(...more)`, for a list of any length: an argument is a place on the engine's stack. */
export function addAll<T>(list: T[], more: Iterable<T>): void {
  for (const each of more) list.push(each)
}
