/**
 * Does AJS run what somebody who has never heard of it writes?
 *
 *   bun grok/run.ts --model google/gemma-4-e2b [--samples 5] [--out grok/results]
 *   bun grok/run.ts --again [--from grok/results]   judges the stored answers with the compiler as it is
 *
 * An instrument to run and read, never a gate and never in CI
 * (tosijs-coding-practices/practices/grokkability.md). It is the `guess` probe: a model is asked for a
 * TypeScript function and told NOTHING about AJS. An answer that is wrong as TypeScript, run in Bun, is
 * the model's mistake and is set aside. Of the rest, what AJS refuses is our gap, and its message says
 * which part. Each is judged again with its types taken out, since a type AJS can't read hides what
 * follows it.
 *
 * A refusal names only the FIRST thing AJS lacks, so `featuresIn` counts what every right answer used.
 * Answers run in this process: ask only a local model you trust, on tasks that need no IO.
 */
import ts from 'typescript'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { transpile } from '../src/ajs/core'
import { AgentVM } from '../src/vm/vm'
import { TASKS, type Task } from './tasks'

const flag = (name: string, otherwise: string): string => {
  const at = process.argv.indexOf(`--${name}`)
  return at < 0 ? otherwise : process.argv[at + 1]
}
const URL = flag('url', 'http://localhost:1234/v1/chat/completions')
const SAMPLES = Number(flag('samples', '5'))
const CONCURRENT = Number(flag('concurrent', '2'))

export const prompt = (task: Task): string =>
  `Write one TypeScript function named solve. Its parameters, in order, are:\n` +
  task.params.map(([name, what]) => `- ${name}: ${what}`).join('\n') +
  `\n\n${
    task.ask
  }\n\nIt always returns an object, with exactly these properties: ${Object.keys(
    task.want
  ).join(
    ', '
  )}.\nIt can't import anything. Answer with one code block and nothing else.`

/** The code in an answer: its first fence, or all of it. */
export const codeIn = (answer: string): string =>
  (/```\w*\n([^]*?)```/.exec(answer)?.[1] ?? answer)
    .replace(/^export (default )?/gm, '')
    .trim()

const same = (a: unknown, b: unknown): boolean => Bun.deepEquals(a, b)

/** The answer with its types taken out: what is left is what JavaScript alone asks of AJS. */
export const withoutTypes = (code: string): string =>
  ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  }).outputText

/** Whether the code is right as TypeScript, which is the reader's half of the question. */
export function asTypeScript(code: string, task: Task): boolean {
  try {
    const solve = new Function(`${withoutTypes(code)}\nreturn solve`)()
    return same(solve(...structuredClone(task.args)), task.want)
  } catch {
    return false
  }
}

export type Outcome = 'same' | 'refused' | 'failed' | 'different'
/** What AJS does with it, which is ours. */
export async function asAjs(
  code: string,
  task: Task
): Promise<{ outcome: Outcome; why?: string }> {
  let ast
  try {
    ast = transpile(code).ast
  } catch (e: any) {
    return { outcome: 'refused', why: e.message }
  }
  const args = Object.fromEntries(
    task.params.map(([name], i) => [name, structuredClone(task.args[i])])
  )
  const { result, error } = await new AgentVM().run(ast, args)
  if (error) return { outcome: 'failed', why: error.message }
  return same(result, task.want)
    ? { outcome: 'same' }
    : { outcome: 'different', why: JSON.stringify(result) }
}

/** The syntax and the methods an answer used, each once. */
export function featuresIn(code: string): string[] {
  const found = new Set<string>()
  const visit = (n: ts.Node): void => {
    const kind = ts.SyntaxKind[n.kind]
    if (kind === 'FirstStatement' || kind === 'ReturnStatement') {
      // every answer has these
    } else if (
      /Statement$|BindingPattern$|InterfaceDeclaration|TypeAlias/.test(kind)
    )
      found.add(kind)
    if (
      /^(As|NonNull|Conditional|New|Spread|Regular|Satisfies|Delete)[A-Z]/.test(
        kind
      )
    )
      found.add(kind)
    if (ts.isCallExpression(n))
      found.add(
        ts.isPropertyAccessExpression(n.expression)
          ? `.${n.expression.name.text}()`
          : `${n.expression.getText()}()`
      )
    if (
      (ts.isParameter(n) || ts.isVariableDeclaration(n)) &&
      n.type !== undefined
    )
      found.add(ts.isParameter(n) ? 'parameter type' : 'variable type')
    if (
      ts.isBinaryExpression(n) &&
      /^(=|\+=|-=|\*=)$/.test(n.operatorToken.getText()) &&
      !ts.isIdentifier(n.left)
    )
      found.add('write to a member')
    if (
      (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
      ts.isCallExpression(n.parent) &&
      ts.isPropertyAccessExpression(n.parent.expression)
    )
      found.add(
        `.${n.parent.expression.name.text}() callback, ${n.parameters.length} parameter(s)`
      )
    ts.forEachChild(n, visit)
  }
  visit(ts.createSourceFile('a.ts', code, ts.ScriptTarget.ESNext, true))
  return [...found]
}

async function ask(model: string, task: Task, tries = 3): Promise<string> {
  const response = await fetch(URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0.7,
      max_tokens: 4000,
      messages: [{ role: 'user', content: prompt(task) }],
    }),
    signal: AbortSignal.timeout(180_000),
  })
  if (response.status >= 500 && tries > 1) {
    await Bun.sleep(2_000)
    return ask(model, task, tries - 1)
  }
  if (!response.ok)
    throw new Error(`${response.status} ${await response.text()}`)
  return ((await response.json()) as any).choices[0].message.content ?? ''
}

/** A refusal with its names and numbers taken out, so that like counts with like. */
const kindOf = (why: string): string =>
  why
    .split('\n')[0]
    .replace(/ at <source>.*/, '')
    .replace(/`[^`]*`/g, '`…`')
    .slice(0, 110)

const counted = (items: string[]): Array<[string, number]> => {
  const counts = new Map<string, number>()
  for (const i of items) counts.set(i, (counts.get(i) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])
}

async function judged(id: string, code: string): Promise<any> {
  const task = TASKS.find((t) => t.id === id)!
  const right = asTypeScript(code, task)
  if (!right) return { task: id, right, code }
  return {
    task: id,
    right,
    ...(await asAjs(code, task)),
    untyped: await asAjs(withoutTypes(code), task),
    code,
  }
}

/** The answers models gave before, which costs no model anything: how much more of them runs now? */
async function again(from: string): Promise<void> {
  const whys: string[] = []
  for (const file of [...new Bun.Glob('*.json').scanSync(from)].sort()) {
    const before = await Bun.file(join(from, file)).json()
    const rows = await Promise.all(
      before.filter((r: any) => r.code).map((r: any) => judged(r.task, r.code))
    )
    const right = rows.filter((r) => r.right)
    const same = (of: any[]) => of.filter((r) => r.outcome === 'same').length
    const count = (outcome: string) =>
      right.filter((r) => r.outcome === outcome).length
    console.log(
      `${file}: of ${right.length} right answers, ${same(right)} run ` +
        `(${same(before)} when they were asked), ${count(
          'refused'
        )} refused, ` +
        `${count('failed')} failed, ${count('different')} DIFFERENT`
    )
    whys.push(
      ...right.filter((r) => r.why).map((r) => `${r.outcome}: ${kindOf(r.why)}`)
    )
  }
  for (const [why, n] of counted(whys)) console.log(`- ${n} × ${why}`)
}

if (process.argv.includes('--again') && import.meta.main)
  await again(flag('from', 'grok/results'))
else if (import.meta.main) {
  const model = flag('model', 'google/gemma-4-e2b')
  const jobs = TASKS.flatMap((task) =>
    Array.from({ length: SAMPLES }, () => task)
  )
  // a server that loads a model on demand fails the requests that arrive while it does
  await ask(model, TASKS[0])
  const rows: any[] = []
  const worker = async () => {
    for (let task = jobs.shift(); task; task = jobs.shift()) {
      try {
        rows.push(await judged(task.id, codeIn(await ask(model, task))))
      } catch (e: any) {
        rows.push({ task: task.id, right: false, unanswered: e.message })
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENT }, worker))

  const right = rows.filter((r) => r.right)
  const count = (outcome: Outcome) =>
    right.filter((r) => r.outcome === outcome).length
  const lines = [
    `# ${model}, ${new Date().toISOString().slice(0, 10)}`,
    ``,
    `${rows.length} answers, ${
      rows.filter((r) => r.unanswered).length
    } calls failed. ${right.length} right as TypeScript. ` +
      `Of those, AJS gave the same answer for ${count('same')}, refused ${count(
        'refused'
      )}, failed at run time on ${count(
        'failed'
      )}, and gave a DIFFERENT answer for ${count('different')}.`,
    ``,
    `## What AJS said first`,
    ``,
    ...counted(
      right.filter((r) => r.why).map((r) => `${r.outcome}: ${kindOf(r.why)}`)
    ).map(([k, n]) => `- ${n} × ${k}`),
    ``,
    `## With the types taken out: ${
      right.filter((r) => r.untyped.outcome === 'same').length
    } of ${right.length} give the same answer`,
    ``,
    ...counted(
      right
        .filter((r) => r.untyped.why)
        .map((r) => `${r.untyped.outcome}: ${kindOf(r.untyped.why)}`)
    ).map(([k, n]) => `- ${n} × ${k}`),
    ``,
    `## What the right answers used (answers, of ${right.length})`,
    ``,
    ...counted(right.flatMap((r) => featuresIn(r.code)))
      .filter(([, n]) => n > 1)
      .map(([k, n]) => `- ${n} × ${k}`),
    ``,
  ]
  const out = flag('out', 'grok/results')
  mkdirSync(out, { recursive: true })
  const name = join(out, model.replace(/[^\w.-]+/g, '_'))
  writeFileSync(`${name}.md`, lines.join('\n'))
  writeFileSync(`${name}.json`, JSON.stringify(rows, null, 1) + '\n')
  console.log(lines.join('\n'))
}
