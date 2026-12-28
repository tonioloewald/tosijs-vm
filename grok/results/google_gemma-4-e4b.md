# google/gemma-4-e4b, 2026-12-28

80 answers, 0 calls failed. 77 right as TypeScript. Of those, AJS gave the same answer for 4, refused 73, failed at run time on 0, and gave a DIFFERENT answer for 0.

## What AJS said first

- 37 × refused: Unexpected token
- 7 × refused: Missing initializer in const declaration
- 5 × refused: The keyword 'interface' is reserved
- 5 × refused: Regular expressions are not part of AJS (since 0.15). For a fixed piece of text, use the string methods: text.
- 5 × refused: Declared result: the example could not be read (Unexpected token (1:15)). A declared result is an example valu
- 4 × refused: Declared result: the example could not be read (Unexpected token (1:16)). A declared result is an example valu
- 3 × refused: Spread (...) in a call's arguments is not supported in AJS. Pass each value, or reduce over the array:
- 2 × refused: Unsupported statement type: SwitchStatement. AJS has no `…`. Use `…`/`…`:
- 2 × refused: A top-level variable is never run: only the functions are. Declare it inside the entry function, or take it as
- 1 × refused: 'throw' is not supported in AsyncJS. Use Error('message') to trigger error flow
- 1 × refused: Unsupported statement type: BreakStatement. AJS has no `…`. End the loop through its own test:
- 1 × refused: Unsupported statement type: ForStatement. AJS has no `…` loops. Use `…` with a counter:

## With the types taken out: 24 of 77 give the same answer

- 8 × refused: Only simple variable assignment is supported: AJS does not change a member in place. Build a new value and ass
- 5 × refused: A top-level variable is never run: only the functions are. Declare it inside the entry function, or take it as
- 5 × refused: Regular expressions are not part of AJS (since 0.15). For a fixed piece of text, use the string methods: text.
- 5 × refused: Method 'every' is not available in AsyncJS — use for...of, or map/filter/find/reduce with an arrow function
- 5 × refused: The 'new' keyword is not supported in AsyncJS. Use Set([items]) instead - no 'new' needed.
- 4 × refused: A callback (=>) is allowed only as the argument of map, filter, find, reduce, as the whole right-hand side of 
- 4 × refused: 'map' passes its callback only the item, so 'index' has no value. Count in a loop:
- 4 × refused: Unsupported statement type: SwitchStatement. AJS has no `…`. Use `…`/`…`:
- 3 × refused: The 'new' keyword is not supported in AsyncJS. Use plain objects instead of Map.
- 3 × refused: Spread (...) in a call's arguments is not supported in AJS. Pass each value, or reduce over the array:
- 2 × refused: 'throw' is not supported in AsyncJS. Use Error('message') to trigger error flow
- 1 × refused: 'filter' with a callback is a statement in AJS, not part of an expression. Assign it first:
- 1 × refused: '++' is supported only on a simple variable: AJS does not change a member in place. Build a new value and assi
- 1 × refused: Unsupported statement type: BreakStatement. AJS has no `…`. End the loop through its own test:
- 1 × refused: Unsupported statement type: ForStatement. AJS has no `…` loops. Use `…` with a counter:
- 1 × refused: Unsupported statement type: ContinueStatement. AJS has no `…`. Put the rest of the body under `…`:

## What the right answers used (answers, of 77)

- 77 × parameter type
- 36 × ExpressionStatement
- 34 × IfStatement
- 28 × TypeAliasDeclaration
- 19 × .map()
- 19 × variable type
- 16 × InterfaceDeclaration
- 15 × .map() callback, 1 parameter(s)
- 15 × ForOfStatement
- 14 × .filter()
- 14 × .filter() callback, 1 parameter(s)
- 14 × write to a member
- 12 × .reduce()
- 12 × .reduce() callback, 2 parameter(s)
- 11 × SpreadElement
- 10 × NewExpression
- 10 × .sort()
- 10 × .toLowerCase()
- 10 × .split()
- 8 × .slice()
- 5 × .sort() callback, 2 parameter(s)
- 5 × .replace()
- 5 × RegularExpressionLiteral
- 5 × BreakStatement
- 5 × .every()
- 5 × .every() callback, 1 parameter(s)
- 5 × .min()
- 5 × .max()
- 5 × SpreadAssignment
- 4 × .map() callback, 2 parameter(s)
- 4 × SwitchStatement
- 4 × .push()
- 4 × .includes()
- 4 × .from()
- 3 × AsExpression
- 3 × .set()
- 3 × .trim()
- 3 × .join()
- 2 × .get()
- 2 × .forEach()
- 2 × .forEach() callback, 2 parameter(s)
- 2 × .indexOf()
- 2 × ThrowStatement
- 2 × parseFloat()
- 2 × .toFixed()
- 2 × ContinueStatement
