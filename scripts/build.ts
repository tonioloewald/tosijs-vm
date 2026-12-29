/**
 * Builds what npm ships, `dist/ast.js` (the VM, no parser), `dist/pattern.js` (the text search
 * atoms) and their types; and, for the tests alone, `dist/test/`: the compiler and `Eval`, so that
 * a row can run in a real `node`.
 */
import { buildSync } from 'esbuild'
import { gzipSync } from 'node:zlib'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
const at = (...p: string[]) => join(ROOT, ...p)
rmSync(at('dist'), { recursive: true, force: true })

for (const [entry, out] of [
  ['src/vm/ast.ts', 'dist/ast.js'],
  ['src/pattern/index.ts', 'dist/pattern.js'],
  ['src/ajs/eval.ts', 'dist/test/eval.js'],
  ['src/ajs/core.ts', 'dist/test/compile.js'],
]) {
  buildSync({
    entryPoints: [at(entry)],
    outfile: at(out),
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    minify: true,
    sourcemap: !out.includes('test'),
    mainFields: ['module', 'main'],
    // the pattern atoms are defined by the host's one copy of the VM, never by a second
    external: ['tosijs-vm/ast', 'tosijs-pattern'],
  })
  const bytes = readFileSync(at(out))
  console.log(
    `${out}: ${(bytes.length / 1000).toFixed(0)} KB, ${(
      gzipSync(bytes).length / 1000
    ).toFixed(0)} KB gzipped`
  )
}

const types = Bun.spawnSync(['bunx', 'tsc', '-p', 'tsconfig.build.json'], {
  cwd: ROOT,
  stdout: 'inherit',
  stderr: 'inherit',
})
if (types.exitCode !== 0) process.exit(types.exitCode)

// tsc writes the imports as the source has them, without extensions. Under `node16` and `nodenext`
// TypeScript can't follow those, and says that the package exports nothing.
for (const file of new Bun.Glob('{vm,pattern}/**/*.d.ts').scanSync(
  at('dist')
)) {
  const path = at('dist', file)
  const text = readFileSync(path, 'utf8')
  const fixed = text.replace(
    /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+)\2/g,
    (_, before, quote, to) => {
      const target = to.replace(/\.(js|ts)$/, '')
      if (!existsSync(join(dirname(path), `${target}.d.ts`)))
        throw new Error(`${file} imports ${to}, which has no types in dist/`)
      return `${before}${quote}${target}.js${quote}`
    }
  )
  if (fixed !== text) writeFileSync(path, fixed)
}
