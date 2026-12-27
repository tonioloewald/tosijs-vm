/**
 * `tosijs-vm`: compile a program and run it. Not exported yet: the first release candidate has
 * `tosijs-vm/ast` alone, and this entry arrives with the parser that reads TypeScript syntax.
 */
export * from './vm/public'
export * from './ajs/core'
export { Eval, SafeFunction } from './ajs/eval'
export * from './builder'
