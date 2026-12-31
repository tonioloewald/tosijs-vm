/**
 * A type as JSON Schema: what the VM checks a program's inputs and results against, and what a tool
 * definition says of them. One renderer, because two drift apart.
 */
import type { TypeDescriptor } from './types'

export interface JSONSchemaObject {
  type?: string | string[]
  properties?: Record<string, JSONSchemaObject>
  items?: JSONSchemaObject
  required?: string[]
  additionalProperties?: boolean | JSONSchemaObject
  anyOf?: JSONSchemaObject[]
  [key: string]: unknown
}

/**
 * `undefined`, as tosijs-schema and the VM read it. `required` is about a MISSING key, and `{ unit: undefined }`
 * has the key, so a member that may be absent needs this branch too. A validator that knows only the
 * standard reads `null`: looser, never stricter.
 */
const absent = (): JSONSchemaObject => ({
  type: 'null',
  'x-tjs-undefined': true,
})

/** May a value of this type be `undefined`, so that a member of it may be absent? */
export function admitsUndefined(type: TypeDescriptor): boolean {
  return (
    type.kind === 'undefined' ||
    (type.kind === 'union' && type.members!.some(admitsUndefined))
  )
}

/** The values of a choice, with a type beside each `enum`: `undefined` passes an `enum` that stands alone. */
function choice(values: readonly unknown[]): JSONSchemaObject {
  const byType = new Map<string, unknown[]>()
  for (const value of values) {
    const of = byType.get(typeof value)
    if (of) of.push(value)
    else byType.set(typeof value, [value])
  }
  const branches = [...byType].map(([type, of]) => ({ type, enum: of }))
  return branches.length === 1 ? branches[0] : { anyOf: branches }
}

/**
 * `jsonOnly`: the values arrive as JSON, which has no `undefined`, so `required` alone says what may be
 * absent. For a tool definition, where a standard reader would take the other branch to mean `null`.
 */
export function typeDescriptorToJSONSchema(
  type: TypeDescriptor,
  options: { jsonOnly?: boolean } = {}
): JSONSchemaObject {
  const render = (t: TypeDescriptor) => typeDescriptorToJSONSchema(t, options)
  switch (type.kind) {
    case 'string':
    case 'number':
    case 'integer':
    case 'boolean':
    case 'null':
      return { type: type.kind }
    case 'non-negative-integer':
      return { type: 'integer', minimum: 0 }
    case 'undefined':
      return absent()
    case 'any':
      return {}
    case 'array':
      return { type: 'array', ...(type.items && { items: render(type.items) }) }
    case 'object': {
      const members = Object.entries(type.shape ?? {})
      // `{}` and `object` are any object
      if (!members.length) return { type: 'object' }
      const required = members
        .filter(([, member]) => !admitsUndefined(member))
        .map(([name]) => name)
      return {
        type: 'object',
        properties: Object.fromEntries(
          members.map(([name, member]) => [name, render(member)])
        ),
        additionalProperties: false,
        ...(required.length > 0 && { required }),
      }
    }
    case 'record':
      return {
        type: 'object',
        ...(type.items && { additionalProperties: render(type.items) }),
      }
    case 'union': {
      const members = options.jsonOnly
        ? type.members!.filter((m) => m.kind !== 'undefined')
        : type.members!
      const branches = members.map(render)
      if (!branches.length) return absent()
      return branches.length === 1 ? branches[0] : { anyOf: branches }
    }
    case 'literal-union':
      return choice(type.values!)
    case 'schema':
      return type.schema as JSONSchemaObject
  }
}
