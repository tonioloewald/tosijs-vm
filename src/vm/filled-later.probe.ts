/**
 * Run a program whose steps the host puts in once it has been admitted.
 *
 * `program-limits.ts` refuses a big program before any of it runs. The code behind that door is still held to its own
 * promises: a literal is charged before it is copied, and a list that holds itself many times is never written out.
 * A test of those needs a value no admitted program can hold, and this is how it gets one in.
 */
import type { AgentVM } from './vm'

export function runFilledLater(
  vm: AgentVM<any>,
  ast: { steps: unknown[] },
  args: Record<string, unknown>,
  options: object
): ReturnType<AgentVM<any>['run']> {
  const steps: unknown[] = []
  const run = vm.run(
    // the first gives the host its turn: a step is always awaited
    {
      ...ast,
      steps: [
        { op: 'seq', steps: [] },
        { op: 'seq', steps },
      ],
    } as any,
    args,
    options
  )
  for (const step of ast.steps) steps.push(step)
  return run
}
