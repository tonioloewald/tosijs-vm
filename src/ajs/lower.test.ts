/**
 * THE COMMON FORMS DO WHAT JAVASCRIPT DOES. Each program is run twice, by the VM and by this engine, and the
 * two must agree on the result and on the `log` of what was done, in order. Then programs are generated:
 * loops, `break`, `continue`, `switch` and callbacks, in each other.
 *
 * `FORMS_SEED` and `FORMS_N` replay and widen them. It can't see a form that nobody wrote and the generator
 * doesn't make, nor what a program costs.
 */
import { describe, it, expect } from 'bun:test'
import ts from 'typescript'
import { AgentVM } from '../vm/ast'
import { transpile } from './core'

const vm = new AgentVM()
/** What a program gives here, as the VM would say it. */
const inEngine = (source: string): unknown => {
  const js = ts.transpile(source, { target: ts.ScriptTarget.ES2022 })
  const name = /function (\w+)\([^]*$/.exec(
    source.slice(source.lastIndexOf('\nfunction '))
  )![1]
  try {
    return JSON.parse(JSON.stringify(new Function(`${js}\nreturn ${name}()`)()))
  } catch (e: any) {
    return `stopped: ${e.message}`
  }
}
/** Every list of steps holds steps: a list in one was compiled without a word, and stopped the run there. */
const checkSteps = (node: any): void => {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) return node.forEach(checkSteps)
  for (const key of [
    'steps',
    'then',
    'else',
    'body',
    'try',
    'catch',
    'finally',
  ])
    if (Array.isArray(node[key]) && typeof node.op === 'string')
      for (const step of node[key])
        if (typeof step?.op !== 'string')
          throw new Error(`${node.op}.${key} holds ${JSON.stringify(step)}`)
  Object.values(node).forEach(checkSteps)
}
const inVM = async (source: string): Promise<unknown> => {
  const { ast } = transpile(source)
  checkSteps(ast)
  const { result, error } = await vm.run(ast, {}, { fuel: 10_000 })
  return error
    ? `stopped: ${error.message}`
    : JSON.parse(JSON.stringify(result))
}

const BODIES: Record<string, string[]> = {
  'a branch without braces': [
    'const a = 3; const b = 1; if (a > b) return Object.assign({ a }, { b }); return { r: b - a }',
    'const a = 3; if (a < 1) return { r: 1 }; else return Object.assign({}, { r: a - 1 })',
    'const xs = [1, 5]; return { ys: xs.map((x) => { if (x > 2) return x - 1; return -x }) }',
    'const xs = [1, 5]; let n = 0; for (const x of xs) if (x > 2) n += Math.max(x, 1); else n -= 1; return { n }',
    'let n = 0; while (n < 3) n = Math.max(n + 1, 0); return { n }',
    'const xs = [3]; if (xs.length) xs.push(1, 2); return { xs }',
  ],
  'a text that is the name of a variable': [
    "const status = 'status'; return { status }",
    "let status = 'status'; return { status }",
    "const x = 'x', y = 'x'; let z = 'y'; z = 'z'; return { x, y, z }",
    "const ys = [1].map((x) => { const y = 'y'; return y }); return { ys }",
  ],
  'what was caught, by another name': [
    "try { throw new Error('m') } catch (e) { const err = e; return { m: err.message } }",
    "try { throw new Error('m') } catch (e) { let err = e; const last = err; return { m: last.message, n: err['message'] } }",
    "try { throw new Error('m') } catch (e) { const o = { message: e.message }; return { m: o.message } }",
  ],
  'callbacks in an expression': [
    'const xs = [1, 2, 3]; return { a: xs.filter((x) => x > 1).map((x) => x * 2) }',
    'const xs = [1, 2, 3]; return { a: xs.map((x) => x + 1).join("-"), n: xs.length }',
    'const xs = [3, 1]; const n = xs.map((x) => x * 2).reduce((a, b) => a + b, 0) + 1; return { n }',
    'const xs = [{ t: [1, 2] }, { t: [] }]; return { a: xs.map((x) => x.t.filter((t) => t > 1).length) }',
    'const xs = [1, 2]; if (xs.filter((x) => x > 1).length > 0) { return { a: 1 } } return { a: 2 }',
    'const xs = [1]; if (xs.length > 5) { return { a: 0 } } else if (xs.map((x) => x + 1)[0] === 2) { return { a: 1 } } return { a: 2 }',
    'const o = { xs: [1, 2] }; return { ...o, ys: o.xs.map((x) => ({ x, y: x })) }',
    'let n = 1; n += [1, 2].map((x) => x).length; return { n }',
    'const xs = [1, 2]; let s = ""; for (const x of xs.filter((x) => x > 1).map((x) => x * 3)) { s = `${s}${x}` } return { s }',
    'const ys = [[1], [2, 3]].flatMap((x) => x); return { ys, zs: [1, 2].flatMap((x) => [x, x]) }',
    'const mapped = 5; return { mapped, a: [1].map((x) => x + mapped) }',
    'const xs = ["a", "b"]; return { s: `<${xs.map((x) => `[${x}]`).join("")}>` }',
    'const log = []; const a = [1, 2].map((x) => { log.push(x); return x }).concat([3].map((x) => { log.push(x); return x })); return { a, log }',
  ],
  'evaluated in the order it is written': [
    'const xs = [1]; const ys = [2]; return { r: [xs.length, xs.push(5), ys.map((y) => y)] }',
    'const xs = [1]; const ys = [2]; return { a: xs.length, b: xs.push(5), c: ys.map((y) => y) }',
    'const xs = [1]; return { r: [...xs, [9].map((x) => { xs.push(x); return x })] }',
    'const p = { a: 1 }; return { ...p, k: [9].map((x) => { p.a = x; return x }) }',
    'let n = 1; let x = 5; x ??= n > 0 && [1].map((y) => { n = 9; return y }); let z = null; z ??= [1].map((y) => { n += 1; return y }); return { x, n, z }',
  ],
  'a search stops at its answer': [
    'return { r: [{ t: ["a"] }, {}].some((x) => x.t.includes("a")) }',
    'return { r: [{ t: ["b"] }, {}].every((x) => x.t.includes("a")) }',
    'return { r: [{ t: ["a"] }, {}].find((x) => { const t = x.t; return t.includes("a") }) }',
    'const log = []; const r = [1, 2, 3].some((x) => log.push(x) > 1); return { r, log }',
    'return { a: [].some((x) => x), b: [].every((x) => x), c: [1].find((x) => { return false }) === undefined }',
    'return { a: [5, 6].some((x, i) => i === 1), b: [5, 6].every((x, i) => i < 1), c: [5, 6].find((x, i) => { return i === 1 }) }',
  ],
  'a callback that assigns its parameter': [
    'return { r: [" a ", "  "].filter((s) => { s = s.trim(); return s.length > 0 }) }',
    'return { r: [" a ", "  "].find((s) => { s = s.trim(); return s.length > 0 }) }',
    'const xs = [1, 2]; const some = xs.some((x) => { x += 1; return x > 2 }); return { some, every: xs.every((x) => { x += 1; return x > 1 }) }',
  ],
  'forEach goes through the items there were': [
    'const xs = [1, 2]; xs.forEach((x) => { xs.push(x) }); return { xs }',
    'const o = { xs: [1, 2] }; const log = []; o.xs.forEach((x, i) => { if (i > 0) return; o.xs.push(x); log.push(i) }); return { o, log }',
    'const s = new Set([1, 2]); let n = 0; s.forEach((x) => { n += x }); return { n }',
  ],
  'a callback that changes the list it goes through': [
    'let xs = [1, 2, 3]; const log = []; xs.forEach((x, i) => { log.push(x); drop(xs) }); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.some((x, i) => { log.push(x); drop(xs); return x > 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.every((x, i) => { log.push(x); drop(xs); return x < 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.find((x, i) => { log.push(x === undefined); drop(xs); return x === 3 }) === undefined); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.flatMap((x, i) => { drop(xs); return [x] })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; xs.forEach((x, i) => { log.push(x); const zs = xs; zs.pop() }); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.some((x, i) => { log.push(x); const zs = xs; zs.pop(); return x > 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.every((x, i) => { log.push(x); const zs = xs; zs.pop(); return x < 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.find((x, i) => { log.push(x === undefined); const zs = xs; zs.pop(); return x === 3 }) === undefined); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.flatMap((x, i) => { const zs = xs; zs.pop(); return [x] })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; xs.forEach((x, i) => { log.push(x); const zs = xs; zs[2] = 100 }); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.some((x, i) => { log.push(x); const zs = xs; zs[2] = 100; return x > 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.every((x, i) => { log.push(x); const zs = xs; zs[2] = 100; return x < 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.find((x, i) => { log.push(x === undefined); const zs = xs; zs[2] = 100; return x === 3 }) === undefined); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.flatMap((x, i) => { const zs = xs; zs[2] = 100; return [x] })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; xs.forEach((x, i) => { log.push(x); Object.assign(xs, { [1]: 7 }) }); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.some((x, i) => { log.push(x); Object.assign(xs, { [1]: 7 }); return x > 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.every((x, i) => { log.push(x); Object.assign(xs, { [1]: 7 }); return x < 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.find((x, i) => { log.push(x === undefined); Object.assign(xs, { [1]: 7 }); return x === 3 }) === undefined); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.flatMap((x, i) => { Object.assign(xs, { [1]: 7 }); return [x] })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; xs.forEach((x, i) => { log.push(x); xs.push(9) }); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.some((x, i) => { log.push(x); xs.push(9); return x > 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.every((x, i) => { log.push(x); xs.push(9); return x < 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.find((x, i) => { log.push(x === undefined); xs.push(9); return x === 3 }) === undefined); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.flatMap((x, i) => { xs.push(9); return [x] })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; xs.forEach((x, i) => { log.push(x); xs[i] = x * 2 }); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.some((x, i) => { log.push(x); xs[i] = x * 2; return x > 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.every((x, i) => { log.push(x); xs[i] = x * 2; return x < 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.find((x, i) => { log.push(x === undefined); xs[i] = x * 2; return x === 3 }) === undefined); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.flatMap((x, i) => { xs[i] = x * 2; return [x] })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; xs.forEach((x, i) => { log.push(x); xs = [] }); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.some((x, i) => { log.push(x); xs = []; return x > 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.every((x, i) => { log.push(x); xs = []; return x < 6 })); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.find((x, i) => { log.push(x === undefined); xs = []; return x === 3 }) === undefined); return { xs, log }',
    'let xs = [1, 2, 3]; const log = []; log.push(xs.flatMap((x, i) => { xs = []; return [x] })); return { xs, log }',
    'const o = { xs: [1, 2, 3] }; let n = 0; o.xs.forEach((x) => { n += x; o["xs"].pop() }); return { n, o }',
  ],
  'a parameter taken apart is read as the callback starts': [
    'const l = [{ t: 1 }, { t: 2 }]; return { r: l.map(({ t }) => Object.assign(l[0], { t: 5 }).t - t) }',
    'const l = [{ t: 1 }, { t: 2 }]; return { r: l.filter(({ t }) => Object.assign(l[1], { t: 0 }).t < t), l }',
    'try { return { r: [{ a: 1 }, null].map(({ a }) => 1) } } catch (e) { return { stopped: true } }',
    'return { r: [{ a: 1 }, {}].map(({ a = [1].map((x) => x + 1) }) => a) }',
    'let n = 0; [1, 2].forEach(() => { n += 1 }); return { n }',
  ],
  'sort with a comparison, and a helper named as a callback': [
    'const xs = [3, 1, 10, 2]; const ys = xs.toSorted((a, b) => b - a); const same = xs.sort((a, b) => a - b); same.push(0); return { xs, ys }',
    'const o = { xs: [{ n: "b", v: 1 }, { n: "a", v: 1 }, { n: "c", v: 0 }] }; o.xs.sort((x, y) => x.v - y.v || x.n.localeCompare(y.n)); return { o }',
    'return { r: [[2, 1], [1, 2]].sort(([a], [b]) => a - b), first: [3, 1].sort((a, b) => a - b)[0] }',
    'return { r: [{ v: 2 }, { v: 1 }].sort(({ v: a }, { v: b }) => a - b).map(({ v }) => v) }',
    'return { r: [2, 3, 1].sort((a, b) => { if (a < b) return 1; if (a > b) return -1; return 0 }) }',
    'let n = 0; const r = [1, 2].sort((a, b) => { n += 1; return 0 }); return { r, n }',
    'return { r: [2, 3, 1].sort((a, b) => minus(a, b)), s: [2, 3, 1].sort(minus), t: [1].toSorted() }',
    'return { a: [1, 2].map(minus), b: [1, 2].filter(big), c: [1, 2].reduce(minus, 9), d: [1, 2].some(big), e: [1, 2].find(big), f: [5, 6].flatMap(minus) }',
  ],
  conversions: [
    'const n = 5; return { a: String(n), b: Number("7") + 1, c: Boolean(""), d: String(null) + String(true), e: Number(null) }',
    'return { a: [1, 0, 2].filter(Boolean), b: [1, 2].map(String), c: ["1", "2"].map(Number) }',
  ],
  'odds and ends of switch and throw': [
    'const n = 0 - 1; switch (n) { case -1: return { r: 1 }; default: return { r: 2 } }',
    'try { throw new Error() } catch (e) { return { m: e.message } }',
  ],
  'evaluated in the order it is written, and more': [
    'const xs = [1]; return { n: xs.length, ys: xs.map((x) => { xs.push(x); return x }), m: xs.length }',
    'let n = 1; const r = [n, [1].map((x) => { n = 5; return x }), n]; return { r }',
    'let n = 1; n += [1].map((x) => { n = 5; return x }).length; return { n }',
    'const xs = [1]; const ok = xs.length > 0 && xs.some((x) => x > 0); return { ok }',
    'const log = []; const a = log.length > 0 && [1].map((x) => { log.push(x); return x }); return { a, log }',
    'const log = []; const a = log.length > 0 || [1].map((x) => { log.push(x); return x }); return { a, log }',
    'const o = { xs: null }; const ys = (o.xs ?? [1, 2]).map((x) => x + 1); return { ys, zs: o.xs ?? [1].map((x) => x) }',
    'const [first, ...rest] = "xyz"; const [, ...more] = [1, 2, 3]; return { first, rest, more }',
    'const log = []; const f = (log.length ? [1].map((x) => { log.push("a"); return x }) : [2].map((x) => { log.push("b"); return x })); return { f, log }',
    'const log = []; [1].map((x) => x).length > 0 && log.push([2].map((x) => x)); return { log }',
  ],
  'member writes': [
    'const o = { a: 1 }; const p = o; o.a = 2; o.b = 3; return { o, p }',
    'const o = { a: 1 }; const k = "b"; o[k] = 2; o[`${k}c`] = 3; o.a += 5; o[k]++; return { o }',
    'const xs = [1, 2]; const i = 1; xs[i] = 5; xs[0] = 4; xs[i] -= 1; return { xs }',
    'const n = {}; for (const w of ["a", "b", "a"]) { n[w] = (n[w] ?? 0) + 1 } return { n }',
    'const g = {}; for (const { t, id } of [{ t: "x", id: 1 }, { t: "x", id: 2 }]) { if (!g[t]) g[t] = []; g[t].push(id) } return { g }',
    'const o = { a: { b: [1] } }; o.a.b[0] = 2; o.a.c = [1, 2].map((x) => x + 1); return { o }',
    'const o = { a: 1 }; o.a = o.a + [1].map((x) => { o.a = 5; return x }).length; return { o }',
    'const o = { a: 1 }; o.a += [1].map((x) => { o.a = 5; return x }).length; return { o }',
    'const xs = [[1], [2]]; xs.forEach((x, i) => { x[0] = 9 }); return { xs }'.replace(
      '(x, i)',
      '(x)'
    ),
  ],
  'keys that are computed': [
    'const k = "a"; return { o: { [k]: 1, b: 2, [`${k}b`]: 3 } }',
    'const k = "a"; return { o: { a: 0, [k]: 1 }, p: { [k]: 1, a: 0 }, q: { ...{ a: 5 }, [k]: 6 } }',
    'const o = ["x", "y"].reduce((all, k) => ({ ...all, [k]: k.length }), {}); return { o }',
    'return { ys: ["x"].map((k) => ({ [k]: 1 })) }',
  ],
  'spread in a call': [
    'const xs = [1]; const ys = [2, 3]; xs.push(...ys); xs.push(0, ...xs, 9); return { xs }',
    'const o = { xs: [1] }; o.xs.push(...[2]); return { o }',
    'const xs = [3, 1, 2]; return { a: Math.max(...xs), b: Math.min(...xs, 0), c: Math.max(5, ...xs) }',
    'return { a: Math.max(...[4, 9].map((x) => x * 2)) }',
  ],
  'some and every': [
    'const xs = [1, 2]; return { a: xs.some((x) => x > 1), b: xs.every((x) => x > 1), c: [].some((x) => x), d: [].every((x) => x) }',
    'const xs = [undefined, null, 0]; return { a: xs.some((x) => x === undefined), b: xs.every((x) => !x) }',
    'if ([1, 2].every((x) => { return x > 0 })) { return { a: 1 } } return { a: 0 }',
    'const xs = [1, 2]; const ys = [2, 3]; return { a: xs.some((x) => ys.some((y) => y === x)), b: xs.filter((x) => !ys.some((y) => y === x)), c: xs.every((x) => ys.every((y) => y > x)) }',
    'const xs = [1, 2, 3, 4]; const ys = xs.filter((x) => { if (x === 1) return false; const y = x * 2; if (y > 6) { return false } return true }); return { ys }',
    'const xs = [1, 2, 3]; const a = xs.find((x) => { const y = x * 2; return y > 3 }); const b = xs.find((x) => { const y = x; return y > 9 }); return { a, b: b === undefined }',
    'const log = []; const ys = [1, 2].filter((x) => { log.push(x); return x > 1 }); return { ys, log }',
    'const ys = [1, 2].filter((x) => { if (x > 1) { return } else return x }); return { ys }',
    'const kept = 4; const ys = [{ id: 1 }, { id: 5 }].filter(({ id }) => { const k = kept; return id > k }); return { ys }',
  ],
  forEach: [
    'const log = []; [1, 2].forEach((x) => { log.push(x) }); return { log }',
    'const log = []; [1, 2, 3].forEach((x) => { if (x === 2) return; log.push(x) }); return { log }',
    'let n = 0; const xs = [1, 2]; xs.forEach((x) => { const y = x * 2; n += y }); return { n }',
    'const log = []; [{ a: 1 }].forEach(({ a }) => log.push(a)); return { log }',
    'const log = []; Object.entries({ a: 1, b: 2 }).forEach(([k, v]) => { log.push(`${k}${v}`) }); return { log }',
  ],
  'the index of map': [
    'return { a: ["a", "b"].map((x, i) => `${i}${x}`) }',
    'const xs = ["a", "b"]; const ys = xs.map((x, i) => { i = i + 1; return i }); return { ys }',
    'const ys = [[5, 6], [7]].map((r, i) => r.map((x, j) => [i, j, x])); return { ys }',
    'const index = 9; const ys = [1].map((x, i) => index + i); return { ys }',
    'const ys = [{ a: 1 }].map(({ a }, i) => a + i); return { ys }',
  ],
  'taking apart': [
    'const o = { a: 1, b: { c: 2 }, "d-e": 3 }; const { a, b: { c }, "d-e": d } = o; return { a, c, d }',
    'const o = { a: null, c: 0 }; const { a = 1, b = 2, c = 3 } = o; return { a, b, c }',
    'let n = 0; const f = () => 1; return { n }'.replace(
      'const f = () => 1; ',
      ''
    ),
    'const [a, , b = 7, ...rest] = [1, 2, undefined, 4, 5]; return { a, b, rest }',
    'let { a } = { a: 1 }; a = a + 1; return { a }',
    'for (const [k, v] of Object.entries({ x: 1 })) { return { k, v } } return { k: 0 }',
    'const log = []; for (const { id, tags: [first] } of [{ id: 1, tags: ["t"] }]) { log.push(id); log.push(first) } return { log }',
    'const value = 4; const { a: { b = value } } = { a: {} }; return { b, value }',
    'const ys = [{ a: 1, b: 2 }].map(({ a, b }) => ({ a, sum: a + b })); return { ys }',
    'const ys = [{ a: 1 }, { a: 2 }].filter(({ a }) => a > 1); return { ys }',
    'const n = [{ a: 1 }, { a: 2 }].reduce((sum, { a }) => sum + a, 0); return { n }',
    'const a = 9; const ys = [{ a: 1 }].map(({ a }) => { const b = a; return { b } }); return { ys, a }',
    'const { a } = null; return { a }'.replace('null', '{ a: 5 }'),
  ],
  'for (;;)': [
    'const log = []; for (let i = 0; i < 3; i++) { log.push(i) } return { log }',
    'const log = []; for (let i = 0; i < 5; i++) { if (i % 2) continue; log.push(i) } return { log }',
    'const log = []; for (let i = 0; i < 5; i++) { if (i === 3) break; log.push(i) } return { log }',
    'let i = 0; for (; ; i++) { if (i > 3) { break } } return { i }',
    'let i = 0; for (;;) { i++; if (i > 3) break } return { i }',
    'const log = []; for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) log.push([i, j]); return { log }',
    'const log = []; for (let i = 0; i < 2; i++) { const i = 7; log.push(i) } return { log }',
    'const i = 5; const log = []; for (let i = 0; i < 2; i++) log.push(i); return { i, log }',
    'const xs = [4, 5]; let s = 0; for (let i = 0, n = xs.length; i < n; i += 1) { s += xs[i] } return { s }',
  ],
  'break and continue': [
    'let i = 0; while (true) { i++; if (i > 3) { break } } return { i }',
    'let i = 0; const log = []; while (i < 5) { i++; if (i === 2) continue; if (i === 4) break; log.push(i) } return { i, log }',
    'const log = []; for (const x of [1, 2, 3, 4]) { if (x === 3) break; log.push(x) } return { log }',
    'const log = []; for (const x of [1, 2, 3]) { if (x < 3) { log.push("a"); continue } else { log.push("b") } const y = x; log.push(y) } return { log }',
    'const log = []; for (const x of [1, 2]) { for (const y of [1, 2]) { if (y === 2) break; log.push([x, y]) } log.push(x) } return { log }',
    'const log = []; for (const x of [1, 2, 3]) { const y = x; if (y === 1) { const y = 5; log.push(y) } else { continue } log.push(y) } return { log }',
    'const log = []; for (const x of [1, 2, 3]) { if (x === 1) { continue } else if (x === 2) { continue } log.push(x) } return { log }',
    'for (const x of [1, 2, 3]) { if (x === 1) continue; if (x === 2) return { x } } return { x: 0 }',
  ],
  switch: [
    'const log = []; for (const x of [1, 2, 3, 4]) { switch (x) { case 1: log.push("one"); break; case 2: case 3: log.push("few"); break; default: log.push("many") } } return { log }',
    'const x = "b"; switch (x) { case "a": return { r: 1 }; case "b": { const y = 2; return { r: y } } default: return { r: 3 } }',
    'const log = []; for (const x of [1, 2, 3]) { switch (x) { case 2: continue; default: break } log.push(x) } return { log }',
    'switch ([1, 2].length) { default: return { r: 0 }; case 2: return { r: 2 } }',
    'let r = 0; switch ("1") { case 1: r = 1; break; case "1": r = 2; break } return { r }',
    'let r = 0; switch (5) { case 1: default: r = 9 } return { r }',
  ],
  'throw and catch': [
    'throw new Error("no")',
    'try { throw new Error("no") } catch (e) { return { m: e.message } }',
    'try { throw new TypeError(`no ${1}`) } catch (e: unknown) { return { m: (e as Error).message.toUpperCase() } }',
    'try { throw new Error("no") } catch (e) { return { m: e instanceof Error ? e.message : String(e) } }',
    'try { try { throw new Error("no") } catch (e) { throw e } } catch (f) { return { m: f.message } }',
    'try { throw new Error("no") } catch (error) { const { message } = error; return { message } }',
    'try { throw new Error("a") } catch (e) { const f = { message: "b" }; return { a: e.message, b: f.message } }',
    'const e = { message: "mine" }; try { return { m: e.message } } catch (x) { return { x: 1 } }',
  ],
  'new Set': [
    'const s = new Set([1, 1, 2]); return { n: s.size, has: s.has(2) }',
    'const s = new Set<string>(); s.add("a"); return { n: s.size }',
    'const seen = new Set(); const log = []; for (const x of [1, 1, 2]) { if (seen.has(x)) continue; seen.add(x); log.push(x) } return { log }',
    'return { xs: [...new Set([1, 1, 2])], ys: Array.from(new Set(["a", "a"])) }',
    'const s = new Set([1, 2]); const r = []; s.forEach((x) => { r.push(x) }); return { r }',
    "const s = new Set([1, 2]); const o = {}; s.forEach((x) => { o['k' + x] = x }); return { o }",
    'const s = new Set([1, 2]); const o = { a: 0 }; s.forEach((x) => { o.a += x }); return { o }',
    "const o = { s: new Set([1, 2]), t: 'ab' }; return { r: [...o.s, 3], t: [...o.t], n: Math.max(...o.s) }",
  ],
}
const PROGRAMS: Record<string, string[]> = {
  "a helper's parameters": [
    "function h(n: string, g = 'Hello') { return g + n }\nfunction f() { const o: any = {}; return { a: h('a', o.g), b: h('b'), c: h('c', 'Yo'), d: h('d', '') } }",
    'function h(a: number, b = a * 2, c = a + b) { return [a, b, c] }\nfunction f() { return { r: [h(1), h(1, 5), h(1, undefined, 3)] } }',
    'function h(a: number, b?: number) { return b === undefined ? a : b }\nfunction f() { return { r: [h(1), h(1, 2)] } }',
    'function h({ v, w = 3 }: any, [x, , y = 4]: any = [1]) { v = v + 1; return [v, w, x, y] }\nfunction f() { const o = { v: 1 }; return { r: [h(o), h({ v: 2, w: 0 }, [5, 6, 7])], o } }',
    'function h({ a = 1, b }: any = {}) { return [a, b ?? 0] }\nfunction f() { return { r: [h(), h({ b: 2 })], s: [{ a: 3 }, {}].map(h) } }',
    'const RATE = 2\nfunction h(n: number, by = RATE) { return n * by }\nfunction f() { const RATE = 9; return { r: [h(1), h(1, RATE)], s: [5, 6].map(h) } }',
    'function h(xs: any, n = xs.push(1)) { return n }\nfunction f() { const xs: any[] = []; return { r: [h(xs), h(xs, 7), h(xs)], xs } }',
  ],
  'a constant made of one that a function has a name like': [
    'const RATE = 2\nconst DOUBLE = RATE * 2\nfunction price(RATE: number) { return RATE * DOUBLE }\nfunction f() { return { r: price(10) } }',
    'const RATE = 2\nconst DOUBLE = RATE * 2\nconst LIST = [DOUBLE, RATE]\nfunction f() { const RATE = 7; return { r: RATE * DOUBLE, s: LIST[1] } }',
    'const RATE = 2\nconst DOUBLE = RATE * 2\nfunction String(x: any) { return x }\nfunction f() { return { r: String(DOUBLE) } }',
  ],
  'a spread, and a helper that adds to it': [
    'function add(x: any) { x.push(9); return 1 }\nfunction f() { const x = [1]; return { r: [...x, add(x)], x } }',
    'function bump(p: any) { p.a += 1; return p.a }\nfunction f() { const p = { a: 1 }; return { ...p, k: bump(p) } }',
  ],
  'a helper named like something built in': [
    'function String(xs: any) { xs.push(1); return xs.length }\nfunction f() { const xs: any[] = []; return { a: xs.length, b: String(xs), c: xs.length } }',
    'function Number(xs: any) { xs.push(1); return xs.length }\nfunction f() { const xs: any[] = []; const r = xs.length + Number(xs) * 10 + xs.length * 100; return { r } }',
  ],
  'a helper called in an expression': [
    'function h(n: number) { return n * 2 }\nfunction f() { return { a: h(1), b: h(h(2)) + 1, c: [h(3)], d: `${h(4)}` } }',
    'function h(xs: number[]) { xs.push(1); return xs.length }\nfunction f() { const xs = [5]; return { a: xs.length, b: h(xs), c: xs.length } }',
    'function h(n: number) { return n > 1 }\nfunction f() { if (h(2) && !h(1)) { return { a: 1 } } return { a: 2 } }',
    'function h(xs: number[], v: number) { xs.push(v); return v }\nfunction f() { const log = []; const a = h(log, 0) && h(log, 1); const b = h(log, 2) ? h(log, 3) : h(log, 4); return { a, b, log } }',
    'function h(n: number) { return n * 2 }\nfunction f() { return { a: [1, 2].map((x) => h(x) + 1), b: [1, 2].map((x) => ({ x, y: h(x) })) } }',
    'function h(n: number) { return n - 1 }\nfunction f() { let n = 3; const log = []; for (let i = h(1); i < 2; i++) { log.push(h(i)) } return { n, log } }',
  ],
  'a constant before the functions': [
    'const RATE = 2\nconst TWICE = RATE * 2\nfunction h(n: number) { return n * RATE }\nfunction f() { return { a: h(3), b: TWICE } }',
    'const KINDS = ["a", "b"]\nfunction f() { return { a: KINDS.includes("b"), n: KINDS.length } }',
    'const RATES = { a: 1, b: 2 }\nfunction f() { const k = "b"; return { a: RATES.a, b: RATES[k], c: Object.keys(RATES) } }',
    'const N = 1\nfunction f() { const N = 2; return { N } }',
    'const RATES = { vat: 2 }\nconst LIST = [5]\nfunction f() { let t = 1; t += RATES.vat; const o: any = {}; o.x = LIST[0]; t = RATES.vat * t; return { t, o } }',
    'const N = 1\nfunction f() { const xs = [5].map((N) => N); return { xs, N } }',
  ],
}

describe('the forms agree with this engine', () => {
  const rows = [
    ...Object.entries(BODIES).flatMap(([k, all]) =>
      all.map((b) => [
        k,
        `\nfunction drop(xs: any) { xs.pop() }\nfunction minus(a: any, b: any) { return a - b }\nfunction big(n: any) { return n > 1 }\nfunction f() { ${b} }`,
      ])
    ),
    ...Object.entries(PROGRAMS).flatMap(([k, all]) => all.map((p) => [k, p])),
  ]
  for (const [form, source] of rows)
    it(`${form}: ${source.trim().replaceAll('\n', '; ')}`, async () => {
      expect(await inVM(source)).toEqual(inEngine(source))
    })
})

describe('what would not do the same is refused', () => {
  for (const body of [
    // a test that is asked again each turn
    'const xs = [1]; while (xs.some((x) => x > 0)) { xs.push(1) } return { xs }',
    // a Set goes on to what is added
    'const s = new Set([1]); s.forEach((x) => { if (x < 3) s.add(x + 1) }); return { n: s.size }',
    // a case that falls through to the next
    'let r = 0; switch (1) { case 1: r = 1; case 2: r = 2 } return { r }',
    'for (const x of [1]) { try { Error("x") } finally { continue } } return { a: 1 }',
    'for (var i = 0; i < 2; i++) { } return { i }',
  ])
    it(body, () => {
      expect(() => transpile(`function f() { ${body} }`)).toThrow()
    })
  it('what may be asked again, or never: nothing of it is done ahead of the statement', () => {
    for (const part of [
      'g(o)',
      'o.a && g(o)',
      'o.a ? g(o) : 1',
      '[g(o)]',
      '({ a: g(o) })',
      '`${g(o)}`',
      '1 + g(o)',
      'Math.max(...o.xs)',
      'o.xs.some((x) => x)',
      'o.xs.map((x, i) => i)',
      'String(g(o))',
    ])
      for (const place of [
        `while (${part}) { o.a = 0 }`,
        `for (; ${part}; ) { o.a = 0 }`,
        `const r = o?.xs[${part}]`,
      ])
        expect(() =>
          transpile(
            `function g(o: any) { return o.a }\nfunction f(o: any) { ${place}\nreturn { o } }`
          )
        ).toThrow(/can't (be called|stand) in a while test, or after/)
  })
  it('operators on bits', () => {
    for (const body of ['5 & 3', '5 | 0', '5 ^ 1', '~5', '1 << 2', '8 >> 1'])
      expect(() => transpile(`function f() { return { r: ${body} } }`)).toThrow(
        /no operators on bits/
      )
    expect(() =>
      transpile('function f() { let n = 5; n |= 1; return { n } }')
    ).toThrow(/no operators on bits/)
  })
  it('a constant that a function could change, or could not have a copy of', () => {
    for (const source of [
      'const SEEN = []\nfunction f() { SEEN.push(1)\nreturn { n: SEEN.length } }',
      'const O = { xs: [] }\nfunction f() { return { n: O.xs } }',
      'const O = { a: 1 }\nfunction f() { return { O } }',
      'let n = 1\nfunction f() { return { n } }',
      'const T = Date.now()\nfunction f() { return { T } }',
    ])
      expect(() => transpile(source)).toThrow(/top-level variable is never run/)
  })
  it('a member of what may be a caught error, or something else', () => {
    for (const body of [
      "let last; try { Error('m') } catch (e) { last = e } return { m: last.message }",
      "let last = { message: 'a' }; for (const x of [1, 2]) { if (last.message) { } try { Error('m') } catch (e) { last = e } } return { a: 1 }",
      "try { Error('m') } catch (e) { e = { message: 'q' }; return { m: e.message } }",
      "try { Error('m') } catch (e) { return { m: tell(e) } }",
    ])
      expect(() =>
        transpile(
          `function tell(e: any) { return e.message }\nfunction f() { ${body} }`
        )
      ).toThrow(/what a catch g(ave|ives)/)
    // as the text it is, wherever it goes
    for (const body of [
      "let last = null; try { Error('m') } catch (e) { last = e } return { last }",
      "try { Error('m') } catch (e) { return { m: same(e) } }",
    ])
      transpile(`function same(e: any) { return e }\nfunction f() { ${body} }`)
  })
  it("a caught error's other members", () => {
    expect(() =>
      transpile(
        'function f() { try { Error("a") } catch (e) { return { s: e.stack } } }'
      )
    ).toThrow(/has no 'stack'/)
  })
})

describe('what is compiled stays in proportion to the source', () => {
  const upTo = (n: number, p: string | ((i: number) => string)) => {
    let s = ''
    for (let i = 0; ; i++) {
      const q = typeof p === 'string' ? p : p(i)
      if (s.length + q.length > n) return s
      s += q
    }
  }
  const f = (b: string) => `function f(o: any, xs: any) { ${b}\nreturn { o } }`
  const SIZE = 8000
  const deep = (d: number, open: string, mid: string, close: string) =>
    open.repeat(d) + mid + close.repeat(d)
  const WORST: Record<string, string> = {
    'plain statements': f(upTo(SIZE, 'xs = o + 1;')),
    'if continue, in a row': f(
      `for (const x of xs) { ${upTo(SIZE, 'if (x) continue; ')} }`
    ),
    'if break, in a row': f(
      `for (const x of xs) { ${upTo(SIZE, 'if (x) break; ')} }`
    ),
    'sometimes break, in a row': f(
      `for (const x of xs) { ${upTo(SIZE, 'if (x) { if (o) break } ')} }`
    ),
    'sometimes continue, in a row': f(
      `for (const x of xs) { ${upTo(
        SIZE,
        'if (x) { if (o) continue } o = 1; '
      )} }`
    ),
    'else if continue': f(
      `for (const x of xs) { ${upTo(
        SIZE,
        'if (x) { continue } else '
      )} { o = 1 } o = 2 }`
    ),
    'else if sometimes': f(
      `for (const x of xs) { ${upTo(
        SIZE,
        'if (x) { o = 1 } else '
      )} { continue } o = 2 }`
    ),
    'default used often in a callback': f(
      `const y = xs.map(({ a = '${'x'.repeat(SIZE / 2)}' }) => [${upTo(
        SIZE / 2,
        'a,'
      )}])`
    ),
    'deep pattern used often': f(
      `const y = xs.map((${deep(90, '{ a: ', '{ b }', ' }')}) => [${upTo(
        SIZE * 0.8,
        'b,'
      )}])`
    ),
    'deep and wide pattern': f(
      `const ${deep(
        90,
        '{ a: ',
        `{ ${upTo(SIZE * 0.8, (i) => `b${i},`)} }`,
        ' }'
      )} = o`
    ),
    'nested defaults': f(`const ${deep(60, '{ a: ', '{ b }', ' = {} }')} = o`),
    'constants in every function': `const X = [${upTo(SIZE / 2, '1,')}]\n${upTo(
      SIZE / 2,
      (i) => `function f${i}() { return X[0] }\n`
    )}function f(o: any) { return { o: [${upTo(
      SIZE / 4,
      (i) => `f${i}(),`
    )}] } }`,
    'member writes': f(upTo(SIZE, 'o.a += 1;')),
    'deep member write': f(`o${upTo(SIZE, '.a')} += 1`),
    'some, nested': f(`const y = ${deep(40, 'xs.some((x) => ', 'o', ')')}`),
    'map with index, nested': f(
      `const y = ${deep(30, 'xs.map((x, i) => ', 'o', ')')}`
    ),
    'map chain': f(`const y = xs${upTo(SIZE * 0.8, '.map((x) => x)')}`),
    spills: f(`const y = [${upTo(SIZE, 'xs.a, g(1),')}]`),
    'or, nested': f(`const y = ${deep(90, 'o || (', 'g(1)', ')')}`),
    'or, chained': f(`const y = ${upTo(SIZE, 'g(1) || ')} 1`),
    'conditional chain': f(`const y = ${upTo(SIZE, 'o ? g(1) : ')} 1`),
    'computed keys': f(`const y = { ${upTo(SIZE, '[o]: 1,')} }`),
    'switch cases': f(
      `switch (o) { ${upTo(SIZE, (i) => `case ${i}: o = 1; break; `)} }`
    ),
    'switch labels': f(
      `switch (o) { ${upTo(SIZE, (i) => `case ${i}: `)} o = 1 }`
    ),
    'loops, nested, breaking': f(
      deep(45, 'for (const x of xs) { if (x) break; ', '', ' }')
    ),
    'nested ifs that sometimes break': f(
      `for (const x of xs) { ${deep(90, 'if (x) { ', 'break', ' o = 1 }')} }`
    ),
    'spread max': f(`const y = ${deep(60, 'Math.max(...', 'xs', ')')}`),
    'many names': f(upTo(SIZE, (i) => `const { a: v${i} } = o;`)),
    'fresh names taken': f(
      upTo(SIZE * 0.6, (i) => `let value${i + 2} = 1;`) +
        upTo(SIZE * 0.4, 'o = [g(1)];')
    ),
  }
  // Three of these were 700 to 1,800 times their source: a pattern's path or default, written out wherever
  // its name was used. The most now is under 60.
  for (const [what, source] of Object.entries(WORST))
    it(what, () => {
      const program = `function g(a: any) { return a }\n${source}`
      let size = 0
      try {
        size = JSON.stringify(transpile(program).ast).length
      } catch (e: any) {
        // refused is fine; run out of stack is not
        expect(e.message).toMatch(/<source>/)
      }
      expect(size / program.length).toBeLessThan(100)
    })
})

describe('generated expressions', () => {
  // What is read, changed, copied, called and given up early, in one expression. A callback or a call moves
  // ahead of the statement, and what stood before it must still come first. The other generator writes
  // statements in each other, with little in each: it passed with six of these wrong.
  const SEED = Number(process.env.FORMS_SEED ?? 1)
  const N = Number(process.env.FORMS_N ?? 1500)
  let state = 0
  const next = (n: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0
    return ((state ^ (state >>> 13)) >>> 0) % n
  }
  const pick = <T>(xs: T[]): T => xs[next(xs.length)]
  const program = (seed: number): string => {
    state = seed * 6007 + 29
    let names = 0
    const list = () => pick(['xs', 'ys', 'o.b'])
    const test = (v: string, d: number) =>
      pick([`${v} > ${next(4)}`, `${v} !== ${next(4)}`, `${v} < ${number(d)}`])
    /** a callback's own part: as an expression, as a block, with changes, and assigning its parameter */
    const callback = (v: string, d: number, isTest: boolean): string => {
      const result = isTest ? test(v, d) : pick([v, `${v} + ${number(d)}`])
      const by = `(${v})`
      return pick([
        `${by} => ${result}`,
        `${by} => { return ${result} }`,
        `${by} => { ${pick([
          'xs.push(' + v + ')',
          'log.push(' + v + ')',
          'n += 1',
          'bump(o)',
          'drop(xs)',
          'zs.pop()',
          'zs[1] = 7',
          'Object.assign(xs, { [0]: 5 })',
        ])}; return ${result} }`,
        `${by} => { ${v} = ${v} - 1; return ${result} }`,
        `${by} => { if (${test(v, d)}) return ${
          isTest ? next(2) === 1 : v
        }; ${v} += 1; return ${result} }`,
      ])
    }
    const number = (d: number): string => {
      const v = `v${names++}`
      if (d <= 0)
        return pick([
          'n',
          'o.a',
          'xs.length',
          '(ys[0] ?? 4)',
          '(xs[xs.length - 1] ?? 3)',
          'D',
          `${next(5)}`,
        ])
      return pick([
        'n',
        'xs.length',
        'o.b.length',
        `${list()}.push(${number(d - 1)})`,
        `add(${list()}, ${number(d - 1)})`,
        'bump(o)',
        `price(${number(d - 1)})`,
        `${number(d - 1)} + ${number(d - 1)}`,
        `(${number(d - 1)} ${pick(['&&', '||', '??'])} ${number(d - 1)})`,
        `(${number(d - 1)} > 2 ? ${number(d - 1)} : ${number(d - 1)})`,
        `Math.max(${number(d - 1)}, ...${list()}, ${number(d - 1)})`,
        `${list()}.map(${callback(v, d - 1, false)}).length`,
        `${list()}.filter(${callback(v, d - 1, true)}).length`,
        `${list()}.reduce((a, b) => a + b, ${number(d - 1)})`,
        `Number(${number(d - 1)})`,
      ])
    }
    const any = (d: number): string => {
      const v = `v${names++}`
      if (d <= 0) return pick([number(0), '[...xs]', '{ ...o }', '`${n}`'])
      return pick([
        number(d),
        `[${any(d - 1)}, ${any(d - 1)}, ${any(d - 1)}]`,
        `[...${list()}, ${any(d - 1)}, ...${list()}]`,
        `[xs.length, ${any(d - 1)}, ys.map((${v}) => ${v})]`,
        `{ a: ${any(d - 1)}, ...o, b: ${any(d - 1)} }`,
        `{ ...o, k: ${any(d - 1)} }`,
        `{ [\`k\${${number(d - 1)}}\`]: ${any(d - 1)}, c: o.a }`,
        `both(${any(d - 1)}, ${any(d - 1)})`,
        `${list()}.${pick([
          'some',
          'every',
          'find',
          'filter',
          'map',
        ])}(${callback(v, d - 1, true)})`,
        `[{ t: [1] }, {}].${pick([
          'some',
          'every',
        ])}((${v}) => ${v}.t.includes(${next(2)}))`,
        `[{ t: 5 }, { t: null }].find((${v}) => { const m = ${v}.t.toFixed(0); return m !== '${
          4 + next(2)
        }' })`,
        `us.${pick([
          'map',
          'filter',
          'some',
          'find',
          'flatMap',
        ])}(({ a }) => ${pick([
          'bump(us[0]) - a',
          'a > 1',
          'bump(us[1]) > a',
          number(d - 1),
        ])})`,
        `[3, 1, ${number(d - 1)}].sort((a, b) => ${pick([
          'a - b',
          'b - a',
          '{ const d = a - b; return d }',
        ])})`,
        `[1, 0, 2].filter(Boolean)`,
        `String(${number(d - 1)})`,
        `Boolean(${number(d - 1)})`,
        `\`\${${number(d - 1)}}-\${${number(d - 1)}}\``,
      ])
        .replace(/^\{/, '({')
        .replace(/^(\(\{.*\})$/s, '$1)')
    }
    const statement = (): string => {
      const v = `w${names++}`
      return pick([
        `log.push(${any(2)})`,
        `const ${v} = ${any(3)}; log.push(${v})`,
        `const [${v}, ...${v}r] = [${any(1)}, ${any(
          1
        )}, n]; log.push(${v}, ${v}r)`,
        `const { a: ${v} = ${number(1)} } = ${pick([
          'o',
          '{}',
        ])}; log.push(${v})`,
        `n = ${number(2)}`,
        `n ${pick(['+=', '-='])} ${number(2)}`,
        `let ${v} = ${pick(['null', '1', '0'])}; ${v} ${pick([
          '??=',
          '||=',
          '&&=',
        ])} ${number(1)}; log.push(${v})`,
        `o.a = ${number(2)}`,
        `o.a += ${number(2)}`,
        // (the VM stops at an index below 0)
        `xs[Math.abs(${number(0)}) % 2] = ${number(1)}`,
        `if (${number(2)} > 3) log.push(${any(1)}); else n = ${number(1)}`,
        `${list()}.forEach((${v}${pick([
          '',
          ', i',
        ])}) => { log.push(${v}); ${pick([
          'xs.push(1)',
          'zs.pop()',
          'drop(o.b)',
          'zs[1] = 8',
          `if (${v} > 1) return`,
          'n += 1',
        ])}; ${v} += 1; log.push(${v}) })`,
        `switch (${number(1)}) { case -1: case 1: log.push(${any(
          1
        )}); break; default: n = ${number(1)} }`,
      ])
    }
    return `const K = ${next(4)}\nconst D = K * 2
function add(to: any, v: any) { to.push(v); return v }
function bump(p: any) { p.a += 1; return p.a }
function both(a: any, b: any) { return [a, b] }
function drop(p: any) { p.pop() }
function price(${pick(['K', 'x'])}: any) { return D + ${pick(['K', 'D'])} }
function f() { const log = []; const xs = [1, 2]; const ys = [3, 1, 2]; const o = { a: 1, b: [2] }; let n = 1; const zs = xs; const us = [{ a: 1 }, { a: 2 }]
${pick(['', 'const K = 9; log.push(K)\n'])}${Array.from(
      { length: 1 + next(3) },
      statement
    ).join('\n')}
return { log, xs, ys, o, n, us } }`
  }
  it(`${N} of them agree, from seed ${SEED}`, async () => {
    let ran = 0
    const refused = new Map<string, number>()
    const first = new Map<string, string>()
    for (let i = 0; i < N; i++) {
      const source = program(SEED * 100_000 + i)
      let mine: unknown
      try {
        mine = await inVM(source)
      } catch (e: any) {
        const why = String(e.bareMessage ?? e.stack)
          .split('\n')[0]
          .slice(0, 80)
        refused.set(why, (refused.get(why) ?? 0) + 1)
        if (!(first.get(why)?.length! <= source.length)) first.set(why, source)
        continue
      }
      if (typeof mine === 'string' && /fuel/i.test(mine)) continue
      ran++
      const engine = inEngine(source)
      // each says in its own words why it stopped
      const stopped = (x: unknown) =>
        typeof x === 'string' && x.startsWith('stopped: ')
      if (stopped(mine) && stopped(engine)) continue
      if (!Bun.deepEquals(mine, engine))
        expect({ source, mine }).toEqual({ source, mine: engine } as any)
    }
    if (process.env.FORMS_SEED)
      for (const [why, n] of refused)
        console.log(`${n} × ${why}`, first.get(why))
    expect(ran).toBeGreaterThan(N * 0.6)
  }, 120_000)
})

describe('generated programs', () => {
  const SEED = Number(process.env.FORMS_SEED ?? 1)
  const N = Number(process.env.FORMS_N ?? 1500)
  let state = 0
  const next = (n: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0
    return ((state ^ (state >>> 13)) >>> 0) % n
  }
  const pick = <T>(xs: T[]): T => xs[next(xs.length)]

  const program = (seed: number): string => {
    state = seed * 7919 + 13
    let names = 0
    let size = 0
    const say = () =>
      `log.push(${size++ && next(3) ? pick(['n', 'i0']) : next(50)})`
    const test = (vars: string[]) =>
      `${pick(vars)} % ${2 + next(3)} ${pick(['===', '!==', '>'])} ${next(3)}`
    const list = (vars: string[]) =>
      pick(['[1, 2, 3]', '[4, 5]', '[]', `[${pick(vars)}, 7]`])
    const expression = (vars: string[]): string => {
      const v = `v${names++}`
      const inner = `${v} + ${pick(vars)}`
      return pick([
        `${list(vars)}.map((${v}) => ${inner}).length`,
        `${list(vars)}.filter((${v}) => ${test([
          v,
          ...vars,
        ])}).map((${v}) => ${inner})`,
        `${list(vars)}.some((${v}) => ${test([v, ...vars])})`,
        `${list(vars)}.every((${v}) => ${test([v, ...vars])})`,
        `${list(vars)}.${pick([
          'some',
          'every',
          'filter',
          'find',
        ])}((${v}) => { if (${test([
          v,
          ...vars,
        ])}) return ${v}; const q = ${inner}; if (q > 4) { return false } else if (q > 2) { return q } return ${test(
          [v, 'q']
        )} }) ?? 'none'`,
        `${list(vars)}.some((${v}) => ${list(vars)}.some((u) => u === ${v}))`,
        `${list(vars)}.map((${v}, k) => ${v} * k)`,
        `${list(vars)}.map((${v}) => { log.push(${v}); return ${inner} })`,
        `${list(vars)}.flatMap((${v}) => [${v}, ${pick(vars)}])`,
        `h(log, ${pick(vars)}) + log.length`,
        `({ ['k' + ${pick(vars)}]: h(log, 1), a: ${pick(vars)} })`,
        `[log.length, h(log, ${pick(vars)}), log.length]`,
        `${test(vars)} ? h(log, 8) : [h(log, 9)]`,
        `${test(vars)} ${pick(['&&', '||', '??'])} h(log, 7)`,
        `[{ a: 1, b: [2] }].map(({ a, b: [c] }) => a + c + ${pick(vars)})`,
      ])
    }
    const statement = (
      depth: number,
      vars: string[],
      loop: boolean,
      sw: boolean
    ): string => {
      const deeper = (l: boolean, s: boolean, v = vars) =>
        body(depth + 1, v, l, s)
      const kind = depth > 3 ? next(4) : next(13)
      if (kind === 0 || kind === 1) return say()
      if (kind === 2)
        return loop
          ? pick([
              `if (${test(vars)}) continue`,
              `if (${test(vars)}) { ${say()}\n break }`,
              `if (${test(vars)}) { continue } else { ${say()} }`,
              `if (${test(vars)}) { continue } else if (${test(
                vars
              )}) { ${say()}\n break } else if (${test(vars)}) continue`,
              `if (${test(vars)}) { ${say()} } else { ${say()}\n continue }`,
            ])
          : pick([
              'n = n + 1',
              `o.a = ${expression(vars)}`,
              `o[${pick(vars)}] = h(log, ${pick(vars)})`,
              'o.n += h(log, 5)',
              'o.n++',
              'log.push(...log.slice(0, 2), n)',
            ])
      if (kind === 3) return `log.push(${expression(vars)})`
      if (kind === 4)
        return next(3)
          ? `if (${test(vars)}) { ${deeper(loop, sw)} }`
          : `if (${test(vars)}) ${pick([
              `log.push(${expression(vars)})`,
              `n = ${pick(vars)} + h(log, 3)`,
              ...(depth || loop || sw
                ? []
                : [`return Object.assign({ log }, { n, o })`]),
            ])}; else ${say()}`
      if (kind === 5)
        return `if (${test(vars)}) { ${deeper(loop, sw)} } else { ${deeper(
          loop,
          sw
        )} }`
      if (kind === 6) {
        const v = `x${names++}`
        return `for (const ${v} of ${list(vars)}) { ${deeper(true, false, [
          ...vars,
          v,
        ])} }`
      }
      if (kind === 7) {
        const v = `i${names++}`
        return `for (let ${v} = 0; ${v} < ${1 + next(4)}; ${v}++) { ${deeper(
          true,
          false,
          [...vars, v]
        )} }`
      }
      if (kind === 8) {
        const v = `w${names++}`
        return `let ${v} = 0\nwhile (${pick([
          'true',
          `${v} < 3`,
        ])}) { ${v}++;\nif (${v} > 4) break;\n${deeper(true, false, [
          ...vars,
          v,
        ])} }`
      }
      if (kind === 9)
        return `switch (${pick(vars)} % 3) { case 0: ${deeper(
          false,
          true
        ).replace(
          /\bcontinue\b/g,
          'n = 0'
        )}\nbreak\ncase 1: { ${say()}\nbreak }\ndefault: ${say()} }`
      if (kind === 10) {
        const v = `y${names++}`
        return `${
          next(3) ? list(vars) : `new Set(${list(vars)})`
        }.forEach((${v}) => { if (${test([v])}) return;\n${body(
          depth + 1,
          [...vars, v],
          false,
          false
        )} })`
      }
      if (kind === 11) {
        const v = `z${names++}`
        return `const ${v} = ${next(9)}\nlog.push(${v})`
      }
      return `try { ${body(depth + 1, vars, false, false)}\nif (${test(
        vars
      )}) throw new Error('t')\n${say()} } catch (e) { log.push(e.message) }`
    }
    const body = (
      depth: number,
      vars: string[],
      loop: boolean,
      sw: boolean
    ): string =>
      Array.from({ length: 1 + next(3) }, () =>
        statement(depth, vars, loop, sw)
      ).join(';\n')
    return `\nfunction h(xs: number[], v: number, w = v % 3) { xs.push(v + w); return v % 2 }\nfunction f() { const log = []\nconst o = { n: 0 }\nlet n = 0\nconst i0 = ${next(
      5
    )};\n${body(0, ['n', 'i0'], false, false)};\n${body(
      0,
      ['n', 'i0'],
      false,
      false
    )};\nreturn { log, n, o } }`
  }

  it(`${N} of them agree, from seed ${SEED}`, async () => {
    let ran = 0
    const refused = new Map<string, number>()
    const shortest = new Map<string, string>()
    for (let i = 0; i < N; i++) {
      const source = program(SEED * 100_000 + i)
      let mine: unknown
      try {
        mine = await inVM(source)
      } catch (e: any) {
        const why = String(e.bareMessage ?? e.message)
          .split('\n')[0]
          .slice(0, 70)
        refused.set(why, (refused.get(why) ?? 0) + 1)
        if (!(shortest.get(why)?.length! <= source.length))
          shortest.set(why, source)
        continue
      }
      if (typeof mine === 'string' && /fuel/i.test(mine)) continue
      ran++
      if (!Bun.deepEquals(mine, inEngine(source)))
        expect({ source, mine }).toEqual({
          source,
          mine: inEngine(source),
        } as any)
    }
    if (process.env.FORMS_SEED)
      for (const [why, n] of refused)
        console.log(`${n} × ${why}`, shortest.get(why))
    expect(ran).toBeGreaterThan(N * 0.7)
  }, 120_000)
})
