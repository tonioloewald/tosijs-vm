# qwen/qwen3.8-27b, 2026-12-28

48 answers, 15 calls failed. 32 right as TypeScript. Of those, AJS gave the same answer for 5, refused 27, failed at run time on 0, and gave a DIFFERENT answer for 0.

## What AJS said first

- 15 × refused: Unexpected token
- 3 × refused: Declared result: the example could not be read (Unexpected token (1:16)). A declared result is an example valu
- 3 × refused: Missing initializer in const declaration
- 3 × refused: Declared result: the example could not be read (Unexpected token (1:15)). A declared result is an example valu
- 2 × refused: Declared result: the example could not be read (Unexpected token (1:13)). A declared result is an example valu
- 1 × refused: Unsupported statement type: BreakStatement. AJS has no `…`. End the loop through its own test:

## With the types taken out: 13 of 32 give the same answer

- 5 × refused: 'map' with a callback is a statement in AJS, not part of an expression. Assign it first:
- 4 × refused: 'filter' with a callback is a statement in AJS, not part of an expression. Assign it first:
- 3 × refused: Only simple variable assignment is supported: AJS does not change a member in place. Build a new value and ass
- 3 × refused: The 'new' keyword is not supported in AsyncJS. Use Set([items]) instead - no 'new' needed.
- 2 × refused: Method 'every' is not available in AsyncJS — use for...of, or map/filter/find/reduce with an arrow function
- 1 × refused: Unsupported statement type: ContinueStatement. AJS has no `…`. Put the rest of the body under `…`:
- 1 × refused: Unsupported statement type: BreakStatement. AJS has no `…`. End the loop through its own test:

## What the right answers used (answers, of 32)

- 32 × parameter type
- 12 × ExpressionStatement
- 12 × IfStatement
- 9 × variable type
- 9 × ForOfStatement
- 7 × .map()
- 7 × .filter()
- 7 × .filter() callback, 1 parameter(s)
- 6 × write to a member
- 4 × .map() callback, 1 parameter(s)
- 3 × .reduce()
- 3 × .reduce() callback, 2 parameter(s)
- 3 × .map() callback, 2 parameter(s)
- 3 × .split()
- 3 × .toLowerCase()
- 3 × .sort()
- 3 × NewExpression
- 2 × .push()
- 2 × .indexOf()
- 2 × .every()
- 2 × .every() callback, 1 parameter(s)
- 2 × .from()
