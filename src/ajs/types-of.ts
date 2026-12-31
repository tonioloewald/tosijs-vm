/**
 * What a program's types mean: the descriptor of each, which becomes the JSON Schema the VM checks.
 *
 * The entry function's parameters and result, and a helper's result, are CONTRACTS: checked when the program
 * runs. A type anywhere else (on a variable, on a callback) is TypeScript's to check, and only has to be one
 * there is. A type that a contract can't check is refused, never ignored.
 */
import type { FunctionDeclaration } from 'acorn'
import { isSchemaBuilder } from '../vm/schema-kit'
import { checkSchema } from '../vm/schema-check'
import { typeDescriptorToJSONSchema } from './json-schema'
import type { Parsed, TypeNode } from './parse'
import type { ParameterDescriptor, TypeDescriptor } from './types'

/** Types there always are. A host's schema can't have one of these names. */
const BUILT_IN: Record<string, TypeDescriptor> = {
  string: { kind: 'string' },
  number: { kind: 'number' },
  boolean: { kind: 'boolean' },
  undefined: { kind: 'undefined' },
  any: { kind: 'any' },
  unknown: { kind: 'any' },
  object: { kind: 'object' },
  int: { kind: 'integer' },
  uint: { kind: 'non-negative-integer' },
}
/** Types a variable may have, and a contract may not: why. */
const NOT_DATA: Record<string, string> = {
  void: 'an agent returns an object: declare the one it returns',
  never: 'nothing can meet it',
  bigint: 'inputs and results are JSON, which has no bigint: take a string',
  symbol: 'inputs and results are JSON, which has no symbol',
  Date: "inputs and results are JSON: take a string, and read it with Date('…')",
  Map: 'inputs and results are JSON: use Record<string, …>',
  Set: 'inputs and results are JSON: use a list',
  Error: 'inputs and results are JSON: name the members you need',
  Function: 'inputs and results are JSON, which has no functions',
}
/** Types that take others, and how many. */
const TAKES: Record<string, number> = {
  Array: 1,
  ReadonlyArray: 1,
  Readonly: 1,
  Record: 2,
  Promise: 1,
}
/** How many types a contract may come to, with every name written out: names can double at each step. */
const MAX_TYPES = 5_000

export interface Contracts {
  /** by function: what it says it returns */
  results: Map<string, TypeDescriptor>
  /** of the entry: what it takes */
  parameters: Map<string, ParameterDescriptor>
}

const quoted = (name: string) =>
  `'${name.length > 40 ? name.slice(0, 40) + '…' : name}'`

/** The schemas a host names, each as a type. */
function named(schemas: Record<string, unknown>): Map<string, TypeDescriptor> {
  const out = new Map<string, TypeDescriptor>()
  for (const [name, given] of Object.entries(schemas)) {
    if (
      Object.hasOwn(BUILT_IN, name) ||
      Object.hasOwn(NOT_DATA, name) ||
      Object.hasOwn(TAKES, name) ||
      name === 'null'
    )
      throw new Error(
        `schemas: ${quoted(
          name
        )} is a type AJS has already: give yours another name`
      )
    const schema: any = isSchemaBuilder(given) ? (given as any).schema : given
    if (!schema || typeof schema !== 'object' || Array.isArray(schema))
      throw new Error(
        `schemas: ${quoted(
          name
        )} is not a schema: pass a JSON Schema, or what tosijs-schema builds`
      )
    out.set(name, { kind: 'schema', schema })
  }
  return out
}

/**
 * In TypeScript `rate: 0` is exactly 0. In tjs-lang it was a number, for example 0, so it is refused rather
 * than change what an old program means.
 */
function oneValue(value: unknown, no: (why: string) => never): never {
  const type = typeof value
  return no(
    `${JSON.stringify(
      value
    )} as a type is that one value. For any ${type}, write ${type}` +
      (type === 'boolean'
        ? ''
        : `. For a choice, write each: ${
            type === 'string' ? "'a' | 'b'" : '0 | 1'
          }`)
  )
}

export function contractsOf(
  parsed: Parsed,
  entry: FunctionDeclaration,
  helpers: Iterable<FunctionDeclaration>,
  options: { schemas?: Record<string, unknown> } = {}
): Contracts {
  const { errorAt, types } = parsed
  const fail = (at: number, message: string): never => {
    throw errorAt(at, message)
  }
  const schemas = named(options.schemas ?? {})
  for (const name of types.keys())
    if (schemas.has(name) || isKnown(name))
      fail(
        types.get(name)!.start,
        `${quoted(name)} is a type there is already: give yours another name`
      )

  function isKnown(name: string): boolean {
    return (
      Object.hasOwn(BUILT_IN, name) ||
      Object.hasOwn(NOT_DATA, name) ||
      Object.hasOwn(TAKES, name)
    )
  }
  const unknownName = (type: TypeNode & { kind: 'name' }): never => {
    const have = [...schemas.keys(), ...types.keys()]
    return fail(
      type.start,
      `There is no type ${quoted(type.name)}. ` +
        (have.length
          ? `There are: ${have
              .slice(0, 12)
              .map((n) => n.slice(0, 40))
              .join(', ')}${have.length > 12 ? ', …' : ''}. `
          : '') +
        `Declare it (type ${type.name.slice(
          0,
          40
        )} = …), or have the host pass it in \`schemas\``
    )
  }
  const arguments_ = (type: TypeNode & { kind: 'name' }) => {
    const takes = Object.hasOwn(TAKES, type.name) ? TAKES[type.name] : 0
    // (Map, Set and Date are for variables, and nothing is made of them)
    if (
      type.args.length !== takes &&
      !(type.name === 'Map' || type.name === 'Set')
    )
      fail(
        type.start,
        takes
          ? `${type.name} takes ${takes === 1 ? 'one type' : 'two types'}`
          : `The type ${quoted(type.name)} takes no arguments`
      )
  }

  // ---------------------------------------------------------------- every type is one there is

  const look = (type: TypeNode): void => {
    switch (type.kind) {
      case 'name':
        if (
          !isKnown(type.name) &&
          !types.has(type.name) &&
          !schemas.has(type.name)
        )
          unknownName(type)
        arguments_(type)
        type.args.forEach(look)
        break
      case 'array':
        look(type.of)
        break
      case 'union':
      case 'intersection':
        type.of.forEach(look)
        break
      case 'object':
        for (const each of type.members) look(each.type)
        if (type.index) look(type.index)
    }
  }
  parsed.written.forEach(look)

  // ---------------------------------------------------------------- contracts

  let made = 0
  const inside: string[] = []

  const count = (type: TypeNode, where: string) => {
    if (++made > MAX_TYPES)
      fail(
        type.start,
        `${where}: the type is too large, with every name in it written out`
      )
  }
  const describe = (type: TypeNode, where: string): TypeDescriptor => {
    count(type, where)
    const no = (why: string): never => fail(type.start, `${where}: ${why}`)
    switch (type.kind) {
      case 'name': {
        if (Object.hasOwn(BUILT_IN, type.name)) return BUILT_IN[type.name]
        if (Object.hasOwn(NOT_DATA, type.name))
          return no(`${type.name} can't be checked: ${NOT_DATA[type.name]}`)
        if (type.name === 'Array' || type.name === 'ReadonlyArray')
          return { kind: 'array', items: describe(type.args[0], where) }
        if (type.name === 'Readonly') return describe(type.args[0], where)
        if (type.name === 'Record') {
          const [key, value] = type.args
          if (key.kind !== 'name' || key.name !== 'string')
            fail(key.start, `${where}: the keys of a Record are string`)
          return { kind: 'record', items: describe(value, where) }
        }
        if (type.name === 'Promise')
          return no(
            'a Promise is only what an async function returns: write the type it gives'
          )
        const schema = schemas.get(type.name)
        if (schema) return schema
        const declared = types.get(type.name)!
        if (inside.includes(type.name))
          return no(
            `the type ${quoted(
              type.name
            )} refers to itself, which can't be checked yet. ` +
              `Write unknown where it does`
          )
        inside.push(type.name)
        const parts = [
          ...declared.extends.map((each) => describe(each, where)),
          describe(declared.type, where),
        ]
        inside.pop()
        return parts.length === 1 ? parts[0] : merged(parts, type.start, where)
      }
      case 'array':
        return { kind: 'array', items: describe(type.of, where) }
      case 'tuple':
        return no("a tuple can't be checked yet: take an object, or a list")
      case 'function':
        return no('a function is not data: give the agent an atom')
      case 'literal':
        if (type.value === null) return { kind: 'null' }
        return oneValue(type.value, no)
      case 'intersection':
        return merged(
          type.of.map((each) => describe(each, where)),
          type.start,
          where
        )
      case 'union': {
        const values: unknown[] = []
        const members: TypeDescriptor[] = []
        for (const each of type.of)
          if (each.kind === 'literal' && each.value !== null) {
            count(each, where)
            values.push(each.value)
          } else members.push(describe(each, where))
        // tjs-lang's `'' | undefined`, a string or nothing, would come to mean the empty string
        if (
          values.length === 1 &&
          members.every((m) => m.kind === 'null' || m.kind === 'undefined')
        )
          return oneValue(values[0], no)
        if (values.length) members.unshift({ kind: 'literal-union', values })
        if (members.some((m) => m.kind === 'any')) return { kind: 'any' }
        return members.length === 1 ? members[0] : { kind: 'union', members }
      }
      case 'object': {
        if (type.index) {
          if (type.members.length)
            return no(
              'an object type has an index or members: for both, write unknown and check it'
            )
          return { kind: 'record', items: describe(type.index, where) }
        }
        const shape: Record<string, TypeDescriptor> = Object.create(null)
        for (const { name, optional, type: of } of type.members) {
          if (name in shape)
            fail(
              of.start,
              `${where}: the member ${quoted(name)} is declared twice`
            )
          if (name === '__proto__')
            fail(
              of.start,
              `${where}: '__proto__' can't be the name of a member`
            )
          const here = describe(
            of,
            `${where}, member ${quoted(name)}`.slice(0, 300)
          )
          shape[name] = optional ? orAbsent(here) : here
        }
        return { kind: 'object', shape: { ...shape } }
      }
    }
  }

  /** `A & B`, where both are objects whose members we know. */
  const merged = (
    parts: TypeDescriptor[],
    at: number,
    where: string
  ): TypeDescriptor => {
    const shape: Record<string, TypeDescriptor> = {}
    for (const part of parts) {
      if (part.kind !== 'object' || !part.shape)
        fail(
          at,
          `${where}: only object types with their members written out can be joined`
        )
      for (const [name, type] of Object.entries(part.shape!)) {
        if (
          Object.hasOwn(shape, name) &&
          JSON.stringify(shape[name]) !== JSON.stringify(type)
        )
          fail(at, `${where}: the member ${quoted(name)} has two types`)
        shape[name] = type
      }
    }
    return { kind: 'object', shape }
  }

  const resultOf = (fn: FunctionDeclaration, where: string) => {
    let type: TypeNode | undefined = (fn as any).returnType
    if (!type) return undefined
    if (type.kind === 'name' && type.name === 'Promise') {
      if (!(fn as any).async)
        fail(type.start, `${where}: only an async function returns a Promise`)
      type = type.args[0]
    } else if ((fn as any).async)
      fail(
        type.start,
        `${where}: an async function returns Promise<…>. Leave async out: a call waits by itself`
      )
    // a function that returns nothing
    if (type.kind === 'name' && type.name === 'void') return undefined
    return describe(type, where)
  }

  const results = new Map<string, TypeDescriptor>()
  for (const fn of [...helpers, entry]) {
    const name = fn.id!.name
    const type = resultOf(fn, `The result of ${quoted(name)}`)
    if (type) results.set(name, type)
  }

  // ---------------------------------------------------------------- what the entry takes

  const parameters = new Map<string, ParameterDescriptor>()
  const add = (at: number, parameter: ParameterDescriptor) => {
    if (parameters.has(parameter.name))
      fail(at, `The parameter ${quoted(parameter.name)} is there twice`)
    parameters.set(parameter.name, parameter)
  }

  /** A default is written out: it is data in the program, and nothing works it out. */
  const valueOf = (node: any, name: string): unknown => {
    switch (node.type) {
      case 'Literal':
        if (!node.regex && typeof node.value !== 'bigint') return node.value
        break
      case 'TemplateLiteral':
        if (!node.expressions.length) return node.quasis[0].value.cooked
        break
      case 'UnaryExpression': {
        const value = valueOf(node.argument, name)
        if (typeof value === 'number' && '+-'.includes(node.operator))
          return node.operator === '-' ? -value : value
        break
      }
      case 'ArrayExpression':
        if (node.elements.every((e: any) => e && e.type !== 'SpreadElement'))
          return node.elements.map((e: any) => valueOf(e, name))
        break
      case 'ObjectExpression':
        return Object.fromEntries(
          node.properties.map((each: any) => {
            const key = each.key?.name ?? each.key?.value
            if (
              each.type !== 'Property' ||
              each.computed ||
              each.method ||
              key === '__proto__'
            )
              return notWritten(each, name)
            return [String(key), valueOf(each.value, name)]
          })
        )
    }
    return notWritten(node, name)
  }
  const notWritten = (node: any, name: string): never =>
    fail(
      node.start,
      `Parameter ${quoted(
        name
      )}: a default is written out, as a text, a number, a list or an object. ` +
        'Work it out in the body instead'
    )

  /** One name: its type, or what its default says; and the default, which has to be of that type. */
  const single = (
    name: string,
    at: number,
    type: TypeDescriptor | undefined,
    fallback: any,
    mayBeAbsent: boolean
  ): ParameterDescriptor => {
    if (!fallback)
      return {
        name,
        type: type ?? { kind: 'any' },
        required: !mayBeAbsent,
        loc: { start: at, end: at + name.length },
      }
    const value = valueOf(fallback, name)
    return {
      name,
      type: type ?? typeOfValue(value),
      required: false,
      default: value,
      loc: { start: at, end: fallback.end },
    }
  }

  for (const param of (entry as any).params) {
    if (param.type === 'RestElement')
      fail(
        param.start,
        "The entry function has no '...rest': it is called with named values. Take a list"
      )
    const target = param.type === 'AssignmentPattern' ? param.left : param
    const fallback =
      param.type === 'AssignmentPattern' ? param.right : undefined
    const written: TypeNode | undefined = target.typeAnnotation
    if (target.type === 'ArrayPattern')
      fail(
        target.start,
        'The entry function is called with named values: take a list by its name'
      )
    if (target.type === 'Identifier') {
      const type =
        written && describe(written, `Parameter ${quoted(target.name)}`)
      add(
        target.start,
        single(target.name, target.start, type, fallback, !!target.optional)
      )
      continue
    }
    // `({ a, b = 1 }: { a: string; b?: number })`
    if (
      fallback &&
      !(fallback.type === 'ObjectExpression' && !fallback.properties.length)
    )
      fail(fallback.start, 'Give each member its own default: ({ a = 1 })')
    const all = written && describe(written, 'The parameters')
    const members = all && membersOf(all)
    if (all && !members)
      fail(
        written!.start,
        'What is taken apart here is an object: { a: string }'
      )
    for (const each of target.properties) {
      if (each.type === 'RestElement')
        fail(each.start, "'...rest' is not supported here: name each parameter")
      if (each.computed || each.key.type !== 'Identifier')
        fail(each.start, 'A parameter has a plain name')
      const name = each.key.name
      if (!each.shorthand) {
        const type = isKnown(each.value.name) ? each.value.name : undefined
        fail(
          each.start,
          type
            ? // `{ city: string }`: what a model writes that has seen only the name of the thing
              `A type stands after the whole pattern, not in it: ({ ${name.slice(
                0,
                40
              )} }: { ${name.slice(0, 40)}: ${type} })`
            : `Renaming or taking apart a parameter is not supported yet: take ${quoted(
                name
              )}, and make what you need from it`
        )
      }
      const fallback =
        each.value.type === 'AssignmentPattern' ? each.value.right : undefined
      let type: TypeDescriptor | undefined
      if (members && members !== 'any') {
        type = members.get(name)
        if (!type)
          fail(
            each.start,
            `The type of the parameters has no member ${quoted(name)}`
          )
      }
      const absent = !!type && isOptional(type)
      const made = single(name, each.start, type, fallback, absent)
      // a default for what the type says is always there: the type is what a caller reads
      add(
        each.start,
        type && fallback && !absent
          ? { ...made, required: true, default: null }
          : made
      )
    }
    if (members && members !== 'any')
      for (const [name, type] of members)
        if (!parameters.has(name))
          // checked, and not read by the program
          add(target.start, {
            name,
            type,
            required: !isOptional(type),
            unread: true,
          })
  }

  for (const { name, type, default: value, required } of parameters.values())
    if (!required && value !== undefined) checkDefault(name, type, value)

  function checkDefault(name: string, type: TypeDescriptor, value: unknown) {
    const schema = typeDescriptorToJSONSchema(type)
    // `= null` says that there is none, whatever the type
    if (value !== null && !checkSchema(value, schema))
      fail(
        parameters.get(name)!.loc!.start,
        `Parameter ${quoted(name)}: its default is not of its type`
      )
  }
  return { results, parameters }
}

const isOptional = (type: TypeDescriptor): boolean =>
  type.kind === 'undefined' ||
  (type.kind === 'union' && !!type.members?.some(isOptional))

const orAbsent = (type: TypeDescriptor): TypeDescriptor =>
  isOptional(type) || type.kind === 'any'
    ? type.kind === 'any'
      ? { kind: 'union', members: [{ kind: 'any' }, { kind: 'undefined' }] }
      : type
    : type.kind === 'union'
    ? { ...type, members: [...type.members!, { kind: 'undefined' }] }
    : { kind: 'union', members: [type, { kind: 'undefined' }] }

/** The members of an object type, or 'any' where nothing is said of them. */
function membersOf(
  type: TypeDescriptor
): Map<string, TypeDescriptor> | 'any' | undefined {
  if (type.kind === 'any' || type.kind === 'record') return 'any'
  if (type.kind === 'object')
    return type.shape ? new Map(Object.entries(type.shape)) : 'any'
  if (type.kind !== 'schema') return undefined
  const { properties, required } = type.schema as any
  if (!properties || typeof properties !== 'object') return undefined
  return new Map(
    Object.entries(properties).map(([name, schema]) => {
      const member: TypeDescriptor = {
        kind: 'schema',
        schema: schema as object,
      }
      return [
        name,
        Array.isArray(required) && required.includes(name)
          ? member
          : orAbsent(member),
      ]
    })
  )
}

/** What TypeScript infers from a default: `limit = 5` is a number, `tags = []` a list of anything. */
export function typeOfValue(value: unknown, depth = 0): TypeDescriptor {
  if (value === null || value === undefined || depth > 20)
    return { kind: 'any' }
  if (typeof value === 'string') return { kind: 'string' }
  if (typeof value === 'number') return { kind: 'number' }
  if (typeof value === 'boolean') return { kind: 'boolean' }
  if (Array.isArray(value)) {
    const kinds = new Map<string, TypeDescriptor>()
    for (const each of value) {
      const type = typeOfValue(each, depth + 1)
      kinds.set(JSON.stringify(type), type)
    }
    const members = [...kinds.values()]
    if (!members.length || members.some((m) => m.kind === 'any'))
      return { kind: 'array', items: { kind: 'any' } }
    return {
      kind: 'array',
      items: members.length === 1 ? members[0] : { kind: 'union', members },
    }
  }
  if (typeof value === 'object')
    return {
      kind: 'object',
      shape: Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, typeOfValue(v, depth + 1)])
      ),
    }
  return { kind: 'any' }
}
