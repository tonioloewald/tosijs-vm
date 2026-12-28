/**
 * Copies of the VM in which ONE numeric constant is doubled: for `prices.test.ts`, which compares what
 * a run costs in the copy with what it costs in the VM. A probe, not shipped.
 *
 * The VM is bundled once with every top-level `const NAME = <number>` handed through a function, and
 * loaded again for each constant. A constant derived from another keeps its own value when that other
 * one is doubled, so a difference is one constant's alone.
 */
import ts from 'typescript'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FILES } from './capability-calls.probe'

/** Every top-level constant in the shipped files whose value is written as arithmetic. */
export function numericConstants(file: string, source: string) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: Array<{ name: string; value: ts.Expression }> = []
  const arithmetic = (e: ts.Node): boolean =>
    ts.isNumericLiteral(e) ||
    ts.isIdentifier(e) ||
    (ts.isParenthesizedExpression(e) && arithmetic(e.expression)) ||
    (ts.isPrefixUnaryExpression(e) && arithmetic(e.operand)) ||
    (ts.isBinaryExpression(e) &&
      arithmetic(e.left) &&
      arithmetic(e.right) &&
      ['+', '-', '*', '/', '**'].includes(e.operatorToken.getText(sf)))
  for (const s of sf.statements)
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.initializer &&
          !ts.isIdentifier(d.initializer) &&
          arithmetic(d.initializer)
        )
          out.push({ name: d.name.text, value: d.initializer })
  return out
}

export const CONSTANTS: string[] = FILES.flatMap((f) =>
  numericConstants(f, readFileSync(join(import.meta.dir, f), 'utf8')).map(
    (c) => `${f} › ${c.name}`
  )
)

export type Vm = typeof import('./ast')

/** The VM as it is, and a copy of it with one constant doubled, by `file › name`. */
export async function pricedVms(): Promise<{
  plain: Vm
  doubled: (constant: string) => Promise<Vm>
  valueOf: (constant: string) => number
}> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'ast.ts')],
    target: 'bun',
    plugins: [
      {
        name: 'prices',
        setup(build: any) {
          build.onLoad(
            { filter: /\/src\/vm\/.+\.ts$/ },
            ({ path }: { path: string }) => {
              const file = path.slice(import.meta.dir.length + 1)
              let contents = readFileSync(path, 'utf8')
              for (const c of numericConstants(file, contents).reverse())
                contents =
                  contents.slice(0, c.value.getStart()) +
                  `globalThis.tosijsVmPrice(${JSON.stringify(
                    `${file} › ${c.name}`
                  )}, ${c.value.getText()})` +
                  contents.slice(c.value.getEnd())
              return { contents, loader: 'ts' }
            }
          )
        },
      },
    ],
  })
  if (!built.success) throw new Error(built.logs.join('\n'))
  const code = await built.outputs[0].text()
  const values = new Map<string, number>()
  const load = async (double?: string): Promise<Vm> => {
    const dir = mkdtempSync(join(tmpdir(), 'price-'))
    const path = join(dir, 'vm.mjs')
    writeFileSync(path, code)
    ;(globalThis as any).tosijsVmPrice = (name: string, value: number) => {
      if (!values.has(name)) values.set(name, value)
      return values.get(name)! * (name === double ? 2 : 1)
    }
    try {
      return await import(path)
    } finally {
      delete (globalThis as any).tosijsVmPrice
      rmSync(dir, { recursive: true })
    }
  }
  const plain = await load()
  return {
    plain,
    doubled: load,
    valueOf: (constant) => values.get(constant)!,
  }
}
