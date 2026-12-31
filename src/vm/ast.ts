/**
 * `tosijs-vm/ast`: the VM, with **no parser in the bundle**.
 *
 * ```ts
 * import { transpile } from 'tosijs-vm'     // where the source is
 * import { AgentVM } from 'tosijs-vm/ast'   // where the program runs
 *
 * const { ast } = transpile(source)
 * await new AgentVM().run(ast, args)        // a compiled program is JSON
 * ```
 *
 * `run()` takes a compiled program. Passing it source fails, saying to compile it first.
 *
 * **Why no parser.** A sandbox that also parses has its parser reachable from untrusted input,
 * ahead of fuel, timeouts, capabilities and the membrane. tjs-lang paid for that once: a transform
 * leaked onto this path and ran part of the submitted source before any of those applied. Not
 * shipping the code removes the shape that allowed it. The bundle is also a third of the size.
 *
 * `ast-entry.test.ts` holds it: it walks this module's imports and requires that nothing under
 * `src/ajs` (the compiler) is reachable, and that the built file holds no parser.
 *
 * What it exports is a written list (`./public`), and nothing else.
 */
export * from './public'
