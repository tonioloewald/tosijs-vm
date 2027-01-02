/**
 * WHAT WE SHIP SAYS ONLY WHAT IS THERE.
 *
 * The first release review found docs and an error message importing from an entry this package
 * doesn't have, a guide describing a function that doesn't exist, and types that exported nothing to a
 * project on `nodenext`. Each row reads what npm would ship.
 *
 * It can't judge a sentence: only an import, a function's name in the budgets guide, and the types. The
 * types row needs `dist/`, and fails without it.
 */
import { describe, it, expect } from 'bun:test'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { transpile } from 'tjs-lang/lang'
import { pattern } from 'tosijs-pattern'
import { AgentVM } from './ast'
import { patternAtoms } from '../pattern'

const ROOT = join(import.meta.dir, '..', '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const pkg = JSON.parse(read('package.json'))
const ENTRIES = Object.keys(pkg.exports).map((e) => pkg.name + e.slice(1))
const SOURCES = [
  ...new Bun.Glob('src/{vm,ajs,pattern}/**/*.ts').scanSync(ROOT),
].filter((f) => !/\.(test|probe)\.ts$/.test(f))

/** The entries of ours that `text` imports. */
const imports = (text: string): string[] =>
  [...text.matchAll(/\bfrom\s+\\?['"](tosijs-vm[^'"\\]*)/g)].map((m) => m[1])

describe('what we ship says only what is there', () => {
  it('finds an import of an entry that does not exist (the check itself)', () => {
    expect(imports("import { transpile } from 'tosijs-vm/lang'")).toEqual([
      'tosijs-vm/lang',
    ])
    expect(ENTRIES).not.toContain('tosijs-vm/lang')
  })

  for (const file of [
    'README.md',
    'CHANGELOG.md',
    'llms.txt',
    'docs/vm-budgets.md',
    ...SOURCES,
  ])
    it(`${file} imports only entries the package has`, () => {
      for (const entry of imports(read(file))) expect(ENTRIES).toContain(entry)
    })

  it('every function the budgets guide names exists', () => {
    const code = SOURCES.map(read).join('\n')
    const guide = read('docs/vm-budgets.md').replace(/```[\s\S]*?```/g, '')
    const names = new Set(
      [...guide.matchAll(/`([a-z][a-z0-9]*[A-Z]\w*)(?:\(\))?`/g)].map(
        (m) => m[1]
      )
    )
    // the browser's own, named there as something we don't use
    names.delete('measureUserAgentSpecificMemory')
    expect(names.size).toBeGreaterThan(20)
    expect(
      [...names].filter((n) => !new RegExp(`\\b${n}\\b`).test(code))
    ).toEqual([])
  })

  it('a pattern passed as an argument works with the compiler we name', async () => {
    const { ast } = transpile(`function f({ text = '', price = {} }) {
  const found = patternFindAll({ pattern: price, text })
  return { found }
}`)
    const price = pattern.text('$').number().as('amount').toJSON()
    const r = await new AgentVM(patternAtoms).run(
      ast,
      { text: 'now $5', price },
      { fuel: 1000 }
    )
    expect(r.error).toBeUndefined()
    expect(JSON.stringify(r.result)).toContain('amount')
  })

  for (const [module, moduleResolution] of [
    ['nodenext', 'nodenext'],
    ['esnext', 'bundler'],
    // it reads no `exports`, and is what `module: commonjs` has unless told otherwise (tjs-lang, board #6363)
    ['commonjs', 'node10'],
  ])
    it(`the types work under ${moduleResolution}`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'tosijs-vm-types-'))
      try {
        const at = join(dir, 'node_modules', 'tosijs-vm')
        mkdirSync(at, { recursive: true })
        writeFileSync(join(at, 'package.json'), read('package.json'))
        // a copy, as npm makes: through a link, `dist/` would find this repo's own package.json
        cpSync(join(ROOT, 'dist'), join(at, 'dist'), {
          recursive: true,
          filter: (from) => !from.startsWith(join(ROOT, 'dist', 'test')),
        })
        symlinkSync(
          join(ROOT, 'node_modules', 'tosijs-pattern'),
          join(dir, 'node_modules', 'tosijs-pattern')
        )
        writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
        writeFileSync(
          join(dir, 'use.ts'),
          `import { Eval, type TranspileResult } from 'tosijs-vm'
import { AgentVM, defineAtom, type RunResult } from 'tosijs-vm/ast'
import { patternAtoms } from 'tosijs-vm/pattern'
async function use() {
  const r: RunResult = await new AgentVM().run({ op: 'seq', steps: [] } as any, {})
  // @ts-expect-error fuelUsed is a number: types that resolved to nothing would be any
  const s: string = r.fuelUsed
  // @ts-expect-error the same for each entry
  const e: string = Eval
  // @ts-expect-error
  const p: string = patternAtoms
  return [s, e, p]
}
export { defineAtom, use, type TranspileResult }
`
        )
        writeFileSync(
          join(dir, 'tsconfig.json'),
          JSON.stringify({
            compilerOptions: {
              module,
              moduleResolution,
              target: 'es2022',
              strict: true,
              noEmit: true,
              types: [],
              lib: ['ESNext', 'DOM'],
              // tosijs-pattern's own types leave out the extensions this one asks for
              skipLibCheck: moduleResolution === 'nodenext',
            },
            files: ['use.ts'],
          })
        )
        const tsc = Bun.spawnSync([
          'node',
          join(ROOT, 'node_modules/typescript/bin/tsc'),
          '-p',
          dir,
        ])
        expect(tsc.stdout.toString()).toBe('')
        expect(tsc.exitCode).toBe(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }, 30_000)
})
