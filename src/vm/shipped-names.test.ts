/**
 * WHAT WE SHIP SENDS READERS TO US. The error for giving the VM source named tjs-lang's compiler, whose
 * language is another one. Read from the files, so a new message or a doc is covered too. It can't tell whether
 * a right name is good advice.
 */
import { it, expect } from 'bun:test'
import { Glob } from 'bun'
import { join } from 'path'

const ROOT = join(import.meta.dir, '../..')
it('nothing shipped says to compile with tjs-lang', async () => {
  const found: string[] = []
  let read = 0
  for (const pattern of [
    'src/**/*.ts',
    'docs/**/*.md',
    'README.md',
    'llms.txt',
  ])
    for (const path of new Glob(pattern).scanSync(ROOT)) {
      if (path.endsWith('.test.ts') || path.endsWith('.probe.ts')) continue
      read++
      const text = await Bun.file(join(ROOT, path)).text()
      text.split('\n').forEach((line, i) => {
        if (line.includes('transpile') && line.includes('tjs-lang/'))
          found.push(`${path}:${i + 1}`)
      })
    }
  expect(read).toBeGreaterThan(30)
  expect(found).toEqual([])
})
