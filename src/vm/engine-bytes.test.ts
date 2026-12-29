/**
 * WHAT THE HEAP ESTIMATE COUNTS, AGAINST WHAT THE ENGINES HOLD.
 *
 * `maxHeapBytes` is counted, not measured, so a kind of value that takes far more than it counts
 * for lets a program hold that much more than its limit. Each row fills a run with one kind to its
 * limit, in a process of its own, and asks the engine how much it holds: an object with one
 * number-like name was 94 times its count, and an emptied list 62 (`held-bytes.ts` has the prices).
 *
 * The bound is what we claim, not what we would like: raise it for a new row only with a price that
 * can't be better. It can't see kinds nobody has listed, memory the engine has not given back, or
 * garbage. Not timed; Node reads `dist/`, so build first.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { transpile } from '../ajs/core'

const TIMES = 2.5
const DIST = join(import.meta.dir, '..', '..', 'dist', 'ast.js')

/** `n` pairs of a name made from `i` and a number. */
const named = (n: number, name: (j: number) => string) =>
  `Object.fromEntries([${Array.from(
    { length: n },
    (_, j) => `[${name(j)}, i]`
  ).join(', ')}])`

/** Each makes one `o`, a new one every turn. */
const KINDS: Record<string, string> = {
  'an empty object': 'const o = {}',
  'one name each object has': 'const o = { a: i }',
  'one new name': `const o = ${named(1, () => "'k' + i")}`,
  'four new names': `const o = ${named(4, (j) => `'k${j}_' + i`)}`,
  'sixteen new names': `const o = ${named(16, (j) => `'k${j}_' + i`)}`,
  'seventeen new names': `const o = ${named(17, (j) => `'k${j}_' + i`)}`,
  'forty new names': `const o = ${named(40, (j) => `'k${j}_' + i`)}`,
  'a long name, new in its middle, before fifteen others': `const o = ${named(
    16,
    (j) => (j ? `'k${j}'` : "'x'.repeat(32) + (100000000 + i) + 'y'.repeat(32)")
  )}`,
  'the same names in another order': `const o = ${named(
    8,
    (j) => `'n' + ((i * ${2 * j + 1} + Math.floor(i / 97) * ${j * j}) % 97)`
  )}`,
  'one number-like name': "const o = { '1000': i }",
  'two number-like names':
    "const o = Object.fromEntries([['1000', i], ['2500', i]])",
  'number-like names that climb':
    "const o = Object.fromEntries([['900', i], ['2367', i], ['4568', i]])",
  'a number-like name, parsed': 'const o = JSON.parse(text)',
  'an empty list': 'const o = []',
  'a list of one': 'const o = [i]',
  'a list one was added to': 'const o = []\n o.push(i)',
  'a list that was emptied': 'const o = nums.slice(0)\n o.splice(0, 1000)',
  'a list shifted down to one':
    'const o = nums.slice(0)\n o.splice(1, 998)\n o.shift()',
  'a list of one, popped': 'const o = [i]\n o.pop()',
  'a list set past its end': "const o = [i]\n Object.assign(o, { '1': i })",
  'a list added to at its front': 'const o = nums.slice(0, 181)\n o.unshift(i)',
  'a list added to inside': 'const o = nums.slice(0, 181)\n o.splice(1, 0, i)',
  'number-like names, one small enough for a list and one too far for it':
    "const o = Object.fromEntries([['900', i], ['5000', i]])",
  fractions: 'const o = i + 0.5',
  'fractions among others': "const o = ['a', i + 0.5, i + 0.25]",
  'short text': "const o = 'k' + i",
  'text grown a character at a time':
    "let o = ''\n for (const x of nums.slice(0, 60)) o = o + 'a'",
  'text grown two characters at a time':
    "let o = ''\n for (const x of nums.slice(0, 60)) o += 'ab'",
  'text grown by a callback':
    "const o = nums.slice(0, 60).reduce((s, x) => s + 'a', '')",
  'text grown by concat':
    "let o = ''\n for (const x of nums.slice(0, 60)) o = o.concat('a')",
  'text grown in a template':
    "let o = ''\n for (const x of nums.slice(0, 60)) o = `${o}a`",
  'text of many pieces': `const o = ${Array.from(
    { length: 40 },
    () => "'a'"
  ).join(' + ')} + i`,
  'one character that is not Latin':
    'const o = String.fromCharCode(1000 + (i % 500))',
  'two letters joined': "const o = 'a' + (i % 10)",
  'two characters from their codes':
    'const o = String.fromCharCode(97 + (i % 26), 98)',
  'text the VM draws at random':
    "const o = random({ format: 'base36', length: 60 })",
  'text repeated': "const o = ('a' + (i % 10)).repeat(40)",
  'a list joined': "const o = ['a' + i, 'b', 'c' + i].join('')",
  'pieces of text': "const o = ('a' + i + ',b,c,d').split(',')",
  'a Set of one': 'const o = Set([i])',
  'a Set that was cleared': 'const o = Set(nums)\n o.clear()',
}

const program = (body: string) => {
  const { ast } = transpile(`function f({ n, text, nums }) {
  const all = []
  let i = 0
  while (i < n) {
    ${body}
    all.push(o)
    i = i + 1
    tick({ i })
  }
  measure({ i })
  return { n: all.length }
}`) as any
  ast.inputSchema = undefined
  return ast
}

let dir = ''
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'engine-bytes-'))
  writeFileSync(
    join(dir, 'programs.json'),
    JSON.stringify(
      Object.fromEntries(
        Object.entries(KINDS).map(([k, body]) => [k, program(body)])
      )
    )
  )
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'engine-bytes.probe.ts')],
    external: ['bun:jsc'],
    target: 'bun',
  })
  expect(built.success).toBe(true)
  // its own output, not the bundler's banner for Bun: Node runs it too
  writeFileSync(
    join(dir, 'probe.mjs'),
    (await built.outputs[0].text()).replace(/^\/\/ @bun\n/, '')
  )
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

for (const [engine, command] of [
  ['node', ['node', '--expose-gc']],
  ['Bun', [process.execPath]],
] as const)
  describe(`a run at its limit holds what it counted (${engine})`, () => {
    for (const kind of Object.keys(KINDS))
      it.concurrent(
        kind,
        async () => {
          if (!existsSync(DIST)) {
            expect(process.env.CI).toBeUndefined()
            return
          }
          const proc = Bun.spawn(
            [
              ...command,
              join(dir, 'probe.mjs'),
              DIST,
              join(dir, 'programs.json'),
              kind,
              // (growing text takes a step for each few bytes of it: a minute for four megabytes)
              String((kind.startsWith('text grown') ? 1 : 4) << 20),
            ],
            { stdout: 'pipe', stderr: 'pipe', timeout: 60_000 }
          )
          const [out, err] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
          ])
          if (!out.trim()) throw new Error(`no reading: ${err.slice(0, 500)}`)
          const r = JSON.parse(out)
          // apparatus: the limit is what stopped it, and it was measured just short of that
          expect(r.stopped).toBe('Heap limit exceeded')
          expect(r.error).toBeUndefined()
          expect(r.times).toBeLessThan(TIMES)
        },
        90_000
      )
  })
