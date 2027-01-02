import { coreAtoms, type Atom, type OpCode } from './vm/runtime'
import { parseCondition, type VarMapping } from './condition'
import { isSchemaBuilder } from './vm/schema-kit'
import { BUILDER_AST_VERSION, AST_VERSION_KEY } from './vm/ast-version'

type _AtomMap = typeof coreAtoms

/**
 * ItemsRef is a reference to an array in state (string path)
 * or a literal array value for iteration atoms.
 */
type ItemsRef = string | unknown[]

// --- AST Types ---

export interface BaseNode {
  op: OpCode
  [key: string]: any
}

export interface SeqNode extends BaseNode {
  op: 'seq'
  steps: BaseNode[]
}

// --- Helpers ---

export interface ArgRef {
  $kind: 'arg'
  path: string
}

// --- Typed Builder ---

// Helper to extract input type from Atom definition
type AtomInput<T> = T extends Atom<infer I, any> ? I : never

// The Builder instance type with dynamic methods inferred from AtomMap
type BuilderMethods<M extends Record<string, Atom<any, any>>> = {
  [K in keyof M as M[K]['op']]: (input: AtomInput<M[K]>) => BuilderType<M>
}

// Control Flow Extensions (Custom signatures)
interface ControlFlow<M extends Record<string, Atom<any, any>>> {
  varsImport(keys: string[] | Record<string, string>): BuilderType<M>
  varsExport(keys: string[] | Record<string, string>): BuilderType<M>

  /**
   * Conditional branch. Condition is a JS-like expression string.
   * @param condition - Expression like "count > 0 && active"
   * @param vars - Map condition vars to state paths: { count: 'state.count' }
   * @param thenBranch - Steps to run if condition is true
   * @param elseBranch - Optional steps if condition is false
   */
  if(
    condition: string,
    vars: VarMapping,
    thenBranch: (b: BuilderType<M>) => BuilderType<M>,
    elseBranch?: (b: BuilderType<M>) => BuilderType<M>
  ): BuilderType<M>

  /**
   * Loop while condition is true.
   * @param condition - Expression like "count < 10"
   * @param vars - Map condition vars to state paths
   * @param body - Steps to run each iteration
   */
  while(
    condition: string,
    vars: VarMapping,
    body: (b: BuilderType<M>) => BuilderType<M>
  ): BuilderType<M>

  scope(steps: (b: BuilderType<M>) => BuilderType<M>): BuilderType<M>

  /**
   * Transform each item in array.
   * @param items - State path to array or literal array
   * @param as - Variable name for current item in scope
   * @param steps - Transform steps (result is new item value)
   */
  map(
    items: ItemsRef,
    as: string,
    steps: (b: BuilderType<M>) => BuilderType<M>
  ): BuilderType<M>

  /**
   * Filter array to items matching condition.
   * @param items - State path to array or literal array
   * @param as - Variable name for current item
   * @param condition - Filter expression using 'as' variable
   * @param vars - Additional var mappings (optional)
   */
  filter(
    items: ItemsRef,
    as: string,
    condition: string,
    vars?: VarMapping
  ): BuilderType<M>

  /**
   * Find first item matching condition.
   * @param items - State path to array or literal array
   * @param as - Variable name for current item
   * @param condition - Search expression
   * @param vars - Additional var mappings (optional)
   */
  find(
    items: ItemsRef,
    as: string,
    condition: string,
    vars?: VarMapping
  ): BuilderType<M>

  /**
   * Reduce array to single value.
   * @param items - State path to array or literal array
   * @param as - Variable name for current item
   * @param accumulator - Variable name for running result
   * @param initial - Initial accumulator value
   * @param steps - Reduction steps (result becomes new accumulator)
   */
  reduce<T>(
    items: ItemsRef,
    as: string,
    accumulator: string,
    initial: T,
    steps: (b: BuilderType<M>) => BuilderType<M>
  ): BuilderType<M>

  memoize(
    steps: (b: BuilderType<M>) => BuilderType<M>,
    key: string
  ): BuilderType<M>

  cache(
    steps: (b: BuilderType<M>) => BuilderType<M>,
    key: string,
    ttlMs?: number
  ): BuilderType<M>

  try(branches: {
    try: (b: BuilderType<M>) => BuilderType<M>
    catch?: (b: BuilderType<M>) => BuilderType<M>
  }): BuilderType<M>
}

export class TypedBuilder<M extends Record<string, Atom<any, any>>> {
  public steps: BaseNode[] = []
  private atoms: M
  private proxy: any

  constructor(atoms: M) {
    this.atoms = atoms

    // Proxy to handle dynamic atom calls
    this.proxy = new Proxy(this, {
      get: (target, prop: string | symbol, receiver) => {
        // 1. Check for class methods (as, step, toJSON, etc.)
        if (prop in target) return (target as any)[prop]

        // 2. Dynamic atom methods
        if (typeof prop === 'string' && prop in target.atoms) {
          return (input: any) => {
            const atom = target.atoms[prop]
            target.add(atom.create(input))
            return receiver
          }
        }

        return undefined
      },
    })

    return this.proxy
  }

  private add(step: BaseNode): BuilderType<M> {
    this.steps.push(step)
    return this.proxy
  }

  // --- Core Fluent API ---

  as(variableName: string): BuilderType<M> {
    if (this.steps.length === 0) throw new Error('No step to capture')
    const last = this.steps[this.steps.length - 1]
    last.result = variableName
    return this.proxy
  }

  step(node: BaseNode): BuilderType<M> {
    return this.add(node)
  }

  return(schema: any): BuilderType<M> {
    const atom = this.atoms['return']
    if (!atom) throw new Error("Atom 'return' not found")
    const _schema = isSchemaBuilder(schema) ? schema.schema : schema
    return this.add(atom.create({ schema: _schema }))
  }

  /**
   * The built AST — **the second way one is produced**, alongside the transpiler.
   *
   * Carries the format version for the same reason `emitters/ast.ts` does: the claim the
   * versioning work rests on is that *the population of unversioned ASTs stops growing*
   * (`src/vm/ast-version.ts`), and a second producer that omits the field falsifies it. The
   * builder is not a lesser path — `Agent.take(…)…toJSON()` output is handed to `vm.run` and
   * to `storeProcedure` exactly like transpiler output, so it is persisted on the same terms.
   *
   * ROOT only. Nested branches (`if`/`forEach`/`scope`/`try`) splice `.steps` directly rather
   * than calling this, so an inner `seq` never gets a field that means nothing there — the
   * version describes the document, not each node.
   */
  toJSON(): SeqNode {
    return {
      // Version first, so it survives a truncated dump and reads clearly in a diff.
      // v1: builder strings mean references (see BUILDER_AST_VERSION).
      [AST_VERSION_KEY]: BUILDER_AST_VERSION,
      op: 'seq',
      steps: [...this.steps],
    }
  }

  // --- Custom Overloads ---

  varsImport(keys: string[] | Record<string, string>) {
    return this.add(this.atoms['varsImport'].create({ keys }))
  }

  varsExport(keys: string[] | Record<string, string>) {
    return this.add(this.atoms['varsExport'].create({ keys }))
  }

  // --- Control Flow Helpers ---

  if(
    condition: string,
    vars: VarMapping,
    thenBranch: (b: BuilderType<M>) => BuilderType<M>,
    elseBranch?: (b: BuilderType<M>) => BuilderType<M>
  ) {
    const thenB = new TypedBuilder(this.atoms)
    thenBranch(thenB as any)

    let elseSteps
    if (elseBranch) {
      const elseB = new TypedBuilder(this.atoms)
      elseBranch(elseB as any)
      elseSteps = elseB.steps
    }

    // Parse condition string into ExprNode
    const conditionExpr = parseCondition(condition, vars)

    const ifAtom = this.atoms['if']
    return this.add(
      ifAtom.create({
        condition: conditionExpr,
        then: thenB.steps,
        else: elseSteps,
      })
    )
  }

  while(
    condition: string,
    vars: VarMapping,
    body: (b: BuilderType<M>) => BuilderType<M>
  ) {
    const bodyB = new TypedBuilder(this.atoms)
    body(bodyB as any)

    // Parse condition string into ExprNode
    const conditionExpr = parseCondition(condition, vars)

    const whileAtom = this.atoms['while']
    return this.add(
      whileAtom.create({
        condition: conditionExpr,
        body: bodyB.steps,
      })
    )
  }

  scope(steps: (b: BuilderType<M>) => BuilderType<M>) {
    const scopeB = new TypedBuilder(this.atoms)
    steps(scopeB as any)
    const scopeAtom = this.atoms['scope']
    return this.add(
      scopeAtom.create({
        steps: scopeB.steps,
      })
    )
  }

  map(
    items: ItemsRef,
    as: string,
    steps: (b: BuilderType<M>) => BuilderType<M>
  ) {
    const stepsB = new TypedBuilder(this.atoms)
    steps(stepsB as any)
    const mapAtom = this.atoms['map']
    return this.add(
      mapAtom.create({
        items,
        as,
        steps: stepsB.steps,
      })
    )
  }

  filter(
    items: ItemsRef,
    as: string,
    condition: string,
    vars: VarMapping = {}
  ) {
    const conditionExpr = parseCondition(condition, vars, [as])
    const filterAtom = this.atoms['filter']
    return this.add(
      filterAtom.create({
        items,
        as,
        condition: conditionExpr,
      })
    )
  }

  find(items: ItemsRef, as: string, condition: string, vars: VarMapping = {}) {
    const conditionExpr = parseCondition(condition, vars, [as])
    const findAtom = this.atoms['find']
    return this.add(
      findAtom.create({
        items,
        as,
        condition: conditionExpr,
      })
    )
  }

  reduce<T>(
    items: ItemsRef,
    as: string,
    accumulator: string,
    initial: T,
    steps: (b: BuilderType<M>) => BuilderType<M>
  ) {
    const stepsB = new TypedBuilder(this.atoms)
    steps(stepsB as any)
    const reduceAtom = this.atoms['reduce']
    return this.add(
      reduceAtom.create({
        items,
        as,
        accumulator,
        initial,
        steps: stepsB.steps,
      })
    )
  }

  memoize(steps: (b: BuilderType<M>) => BuilderType<M>, key: string) {
    const stepsB = new TypedBuilder(this.atoms)
    steps(stepsB as any)
    const memoAtom = this.atoms['memoize']
    return this.add(
      memoAtom.create({
        key,
        steps: stepsB.steps,
      })
    )
  }

  cache(
    steps: (b: BuilderType<M>) => BuilderType<M>,
    key: string,
    ttlMs?: number
  ) {
    const stepsB = new TypedBuilder(this.atoms)
    steps(stepsB as any)
    const cacheAtom = this.atoms['cache']
    return this.add(
      cacheAtom.create({
        key,
        steps: stepsB.steps,
        ttlMs,
      })
    )
  }

  try(branches: {
    try: (b: BuilderType<M>) => BuilderType<M>
    catch?: (b: BuilderType<M>) => BuilderType<M>
  }) {
    const tryB = new TypedBuilder(this.atoms)
    branches.try(tryB as any)

    let catchSteps
    if (branches.catch) {
      const catchB = new TypedBuilder(this.atoms)
      branches.catch(catchB as any)
      catchSteps = catchB.steps
    }

    const tryAtom = this.atoms['try']
    return this.add(
      tryAtom.create({
        try: tryB.steps,
        catch: catchSteps,
      })
    )
  }
}

// Combine dynamic atom methods with class methods
export type BuilderType<M extends Record<string, Atom<any, any>>> =
  TypedBuilder<M> & BuilderMethods<M> & ControlFlow<M>

// --- API Surface ---

export const Agent = {
  // Create a builder with default core atoms
  take(_schema?: any): BuilderType<typeof coreAtoms> {
    return new TypedBuilder(coreAtoms) as any
  },

  // Create a customized builder
  custom<M extends Record<string, Atom<any, any>>>(atoms: M): BuilderType<M> {
    return new TypedBuilder(atoms) as any
  },

  args(path: string): ArgRef {
    return { $kind: 'arg', path }
  },

  val(path: string): string {
    return path
  },
}

/** @deprecated Use `Agent` instead */
export const A99 = Agent
