/**
 * Builds what npm ships and its types: `dist/index.js` (the compiler, `Eval`), `dist/ast.js` (the VM, no
 * parser) and `dist/pattern.js` (the text search atoms). The first two share the VM, in a chunk: a host
 * that imports both has one of it. And, for the tests alone, `dist/test/`, so that a row can run in a real
 * `node`.
 */
import { buildSync, type BuildOptions } from 'esbuild'
import { gzipSync } from 'node:zlib'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
const at = (...p: string[]) => join(ROOT, ...p)
rmSync(at('dist'), { recursive: true, force: true })

const COMMON = {
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  minify: true,
  mainFields: ['module', 'main'],
  // the pattern atoms are defined by the host's one copy of the VM, never by a second
  external: ['tosijs-vm/ast', 'tosijs-pattern'],
} satisfies BuildOptions

buildSync({
  ...COMMON,
  entryPoints: { index: at('src/index.ts'), ast: at('src/vm/ast.ts') },
  outdir: at('dist'),
  splitting: true,
  chunkNames: 'vm-[hash]',
  sourcemap: true,
})
buildSync({
  ...COMMON,
  entryPoints: [at('src/pattern/index.ts')],
  outfile: at('dist/pattern.js'),
  sourcemap: true,
})
for (const [entry, out] of [
  ['src/ajs/eval.ts', 'dist/test/eval.js'],
  ['src/ajs/core.ts', 'dist/test/compile.js'],
])
  buildSync({ ...COMMON, entryPoints: [at(entry)], outfile: at(out) })

for (const file of [
  ...new Bun.Glob('{*,test/*}.js').scanSync(at('dist')),
].sort()) {
  const bytes = readFileSync(at('dist', file))
  console.log(
    `dist/${file}: ${(bytes.length / 1000).toFixed(0)} KB, ${(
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
for (const file of new Bun.Glob('**/*.d.ts').scanSync(at('dist'))) {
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
