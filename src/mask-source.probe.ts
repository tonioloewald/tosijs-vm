/**
 * Source with its comments and the text of its literals blanked, line for line, for tests that scan our own
 * code: prose that names what a test forbids is not a use of it. TypeScript says where they are.
 */
import ts from 'typescript'

const blank = (text: string) =>
  text
    .split('\n')
    .map((line) => ' '.repeat(line.length))
    .join('\n')

function parts(source: string): {
  comments: Array<[number, number]>
  literals: Array<[number, number]>
} {
  const file = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true)
  const comments: Array<[number, number]> = []
  const literals: Array<[number, number]> = []
  const visit = (n: ts.Node): void => {
    if (
      n.kind >= ts.SyntaxKind.FirstJSDocNode &&
      n.kind <= ts.SyntaxKind.LastJSDocNode
    )
      return
    const children = n.getChildren(file)
    if (children.length > 0) return children.forEach(visit)
    // a leaf: what is before it is space and comments, both blanked
    const start = n.getStart(file)
    const all = [
      ...(ts.getLeadingCommentRanges(source, n.getFullStart()) ?? []),
      ...(ts.getTrailingCommentRanges(source, n.getFullStart()) ?? []),
    ]
    for (const c of all) if (c.end <= start) comments.push([c.pos, c.end])
    if (ts.isRegularExpressionLiteral(n))
      literals.push([start + 1, start + n.text.lastIndexOf('/')])
    else if (
      ts.isStringLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      n.kind === ts.SyntaxKind.TemplateTail
    )
      literals.push([start + 1, n.end - 1])
    else if (
      n.kind === ts.SyntaxKind.TemplateHead ||
      n.kind === ts.SyntaxKind.TemplateMiddle
    )
      literals.push([start + 1, n.end - 2])
  }
  visit(file)
  return { comments, literals }
}

export const commentRanges = (source: string) => parts(source).comments

export function maskLiterals(source: string): string {
  const { comments, literals } = parts(source)
  let out = ''
  let at = 0
  for (const [start, end] of [...comments, ...literals].sort(
    (a, b) => a[0] - b[0]
  )) {
    if (start < at) continue
    out += source.slice(at, start) + blank(source.slice(start, end))
    at = end
  }
  return out + source.slice(at)
}
