/**
 * WHAT AN ATOM KEEPS IN ITS OWN VARIABLES WHILE OTHER STEPS RUN IS A ROOT, OR IS LET GO OF.
 *
 * A measurement of the heap walks the roots. An atom that runs steps (a loop, a `try`, a call) holds
 * values in its own variables meanwhile, and the program can let go of every reference of its own in one
 * of those steps: the measurement then forgets a value that is still there, and calls inside calls hold
 * one each. Seven reviews in a row found another: a catch's parameter, `reduce`'s first value, a loop's
 * item, a sub-agent's program.
 *
 * So every variable of every function that runs steps is listed here with why it is safe. A new one fails
 * the test until it is on the list. It reads names, and can't tell whether the reason is true:
 * `held-values.test.ts` runs a program for each way that was found.
 */
import { it, expect } from 'bun:test'
import ts from 'typescript'
import { readFileSync } from 'fs'
import { join } from 'path'

/** Per function. `held`: a root while the steps run. `gone`: emptied before they do. `own`: not a value
 * of the program's (a scope, a count, the program's own text, what is made after the steps end). */
const LOCALS: Record<string, { held?: string; gone?: string; own: string }> = {
  agentRun: {
    held: 'ast program rawInput resolvedId resolvedInput',
    own: 'agentDepth agentId childCtx ctx failure input k result sent seqAtom',
  },
  cache: {
    held: 'cacheKey k',
    // (a hit returns: no step runs after it)
    own: 'ctx entry expiry hit key release result scopedCtx steps store ttl ttlMs',
  },
  callLocal: {
    // (each argument was bound: the helper's scope holds it, for as long as the helper does)
    gone: 'arg entry resolvedArgs',
    own: 'args ctx depth helper i name scopedCtx',
  },
  // every step: what it holds for its atom is `holding`, a root once the atom runs steps
  exec: {
    held: 'callInput holding outerHolding resolvedInput stateBefore',
    own: 'PENDING_FOREVER admittedOut admittedQuota armedTimeout atomCtx baseCost baseTimeout bytes call callController callSignal controller core counted cross crossedFirst ctx currentCost e error forward frame fuelBefore hostCall input key local origin outerFrame outerSignal overrideCost overrideTimeout owner quota quotaKeys raceSettled result returnedBefore runSignal running startedAt stateDiff step timedOut timer traceFrame unforward used',
  },
  iff: { own: 'ctx step' },
  map: {
    held: 'item now resolvedItems results',
    own: 'as count ctx i items loop made release scopedCtx steps',
  },
  memoize: { held: 'k', own: 'ctx key release result scopedCtx steps' },
  reduce: {
    held: 'acc accEntry first held item resolvedItems',
    own: 'accumulator as count ctx i initial items release scopedCtx steps',
  },
  runBlock: { gone: 'bind v', own: 'block ctx k scoped steps' },
  runCode: {
    held: 'ast resolvedArgs resolvedCode',
    own: 'args childCtx code ctx currentDepth e',
  },
  scope: { own: 'ctx scopedCtx steps' },
  seq: { own: 'atom ctx step steps' },
  tryAndCatch: { gone: 'bind', own: 'ctx paramName step' },
  tryCatch: {
    held: 'pending pendingError pendingOutput value',
    own: 'ctx pendingReturn release step',
  },
  whileLoop: { own: 'blockScoped ctx step' },
}

const file = join(import.meta.dir, 'runtime.ts')
const sf = ts.createSourceFile(
  file,
  readFileSync(file, 'utf8'),
  ts.ScriptTarget.Latest,
  true
)

/** `await x.exec(…)`, `await runBlock(…)`, `await tryAndCatch(…)`: what runs steps of its own. */
const runsSteps = (node: ts.Node): boolean =>
  ts.isAwaitExpression(node) &&
  // (`exec` waits for the atom it runs)
  (node.expression.getText(sf) === 'running' ||
    (ts.isCallExpression(node.expression) &&
      /(^|\.)(exec|runBlock|tryAndCatch)$/.test(
        node.expression.expression.getText(sf)
      )))

function namesIn(binding: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(binding)) out.add(binding.text)
  else
    for (const e of binding.elements)
      if (ts.isBindingElement(e)) namesIn(e.name, out)
}

function found(): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const visit = (node: ts.Node, name: string): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
      name = node.name.text
    if (ts.isFunctionDeclaration(node) && node.name) name = node.name.text
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node)
    ) {
      const names = new Set<string>()
      let runs = false
      const own = (n: ts.Node): void => {
        if (runsSteps(n)) runs = true
        if (ts.isVariableDeclaration(n)) namesIn(n.name, names)
        ts.forEachChild(n, (c) => {
          if (!ts.isFunctionLike(c)) own(c)
        })
      }
      for (const p of node.parameters) namesIn(p.name, names)
      if (node.body) own(node.body)
      if (runs) out[name] = [...names].sort()
    }
    ts.forEachChild(node, (c) => visit(c, name))
  }
  visit(sf, '(module)')
  return out
}

it('every variable of a function that runs steps is listed', () => {
  const listed = Object.fromEntries(
    Object.entries(LOCALS).map(([name, { held = '', gone = '', own }]) => [
      name,
      `${held} ${gone} ${own}`.split(' ').filter(Boolean).sort(),
    ])
  )
  expect(found()).toEqual(listed)
})
