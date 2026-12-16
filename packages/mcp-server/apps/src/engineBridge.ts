// Pure browser-safe bridge for website components reused by the MCP App.
// Zero @bngplayground/engine dependency — uses pure UI helpers only.
export { escapeXml } from '../../../../services/historical/xmlUtils';

const IDENT_RE = /\b[A-Za-z_][A-Za-z0-9_]*\b/g;
const MATH_BUILTINS = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh',
  'exp', 'log', 'log10', 'ln', 'sqrt', 'abs', 'floor', 'ceil', 'round', 'min', 'max',
  'pow', 'pi', 'e', 'if', 'rint', 'mratio', 'time', 't',
]);

export function getExpressionDependencies(expression: string): Set<string> {
  const deps = new Set<string>();
  const matches = expression.match(IDENT_RE);
  if (!matches) return deps;
  for (const token of matches) {
    if (!MATH_BUILTINS.has(token) && !MATH_BUILTINS.has(token.toLowerCase())) {
      deps.add(token);
    }
  }
  return deps;
}
