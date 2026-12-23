import { SafeExpressionEvaluator } from '../../services/bngl/safeExpressionEvaluator';

const SIMPLE_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Compiles a custom chart math expression once for fast repeated row evaluation.
 * Supports both simple identifiers and complex BNGL species names via aliasing.
 * Returns null if the expression cannot be compiled (callers fall back to string evaluation).
 */
export function compileChartMathExpression(
  expression: string,
  variableNames: readonly string[],
): ((variables: Record<string, number>) => number | null) | null {
  if (!expression || !expression.trim()) return null;

  try {
    let rewritten = expression;
    const aliasBindings: Array<{ alias: string; original: string }> = [];

    // Sort longest first so complex BNGL patterns replace before shorter substrings.
    const complexNames = variableNames
      .filter((name) => name.length > 0 && !SIMPLE_IDENTIFIER_RE.test(name) && rewritten.includes(name))
      .sort((a, b) => b.length - a.length);

    for (let i = 0; i < complexNames.length; i++) {
      const original = complexNames[i];
      if (!rewritten.includes(original)) continue;
      const alias = `__chart_var_${i}__`;
      const escaped = original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      rewritten = rewritten.replace(new RegExp(escaped, 'g'), alias);
      aliasBindings.push({ alias, original });
    }

    const simpleNames = variableNames.filter((name) => SIMPLE_IDENTIFIER_RE.test(name));
    const paramNames = [
      ...simpleNames,
      ...aliasBindings.map((binding) => binding.alias),
    ];

    const compiled = SafeExpressionEvaluator.compile(rewritten, paramNames);

    if (aliasBindings.length === 0) {
      return (variables: Record<string, number>) => {
        const val = compiled(variables);
        return typeof val === 'number' && Number.isFinite(val) ? val : null;
      };
    }

    return (variables: Record<string, number>) => {
      const ctx: Record<string, number> = { ...variables };
      for (let i = 0; i < aliasBindings.length; i++) {
        const { alias, original } = aliasBindings[i];
        ctx[alias] = variables[original];
      }
      const val = compiled(ctx);
      return typeof val === 'number' && Number.isFinite(val) ? val : null;
    };
  } catch {
    return null;
  }
}
