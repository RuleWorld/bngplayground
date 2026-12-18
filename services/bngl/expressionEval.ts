import { SafeExpressionEvaluator } from './safeExpressionEvaluator';

/**
 * Extract parameter names used in the seed species block of a BNGL model.
 */
export function getSeedParameters(bnglCode: string): string[] {
  if (!bnglCode) return [];

  const lower = bnglCode.toLowerCase();
  const beginToken = 'begin seed species';
  const endToken = 'end seed species';
  const beginIdx = lower.indexOf(beginToken);
  if (beginIdx < 0) return [];
  const endIdx = lower.indexOf(endToken, beginIdx + beginToken.length);
  if (endIdx < 0) return [];

  const block = bnglCode.slice(beginIdx, endIdx + endToken.length);
  const parameterNames = new Set<string>();

  for (const raw of block.split('\n')) {
    const line = raw.split('#')[0].trim();
    if (!line || line.toLowerCase().startsWith('begin') || line.toLowerCase().startsWith('end')) continue;

    let remaining = line;
    const leadingMatch = remaining.match(/^(\d+)\s+/);
    if (leadingMatch) remaining = remaining.slice(leadingMatch[0].length);

    const labelMatch = remaining.match(/^(\S+:)\s+/);
    if (labelMatch) remaining = remaining.slice(labelMatch[0].length);

    const firstSpace = remaining.search(/\s/);
    if (firstSpace === -1) continue;

    const concentrationStr = remaining.slice(firstSpace).trim();
    if (!concentrationStr) continue;

    const idMatches = concentrationStr.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g);
    for (const match of idMatches) {
      parameterNames.add(match[1]);
    }
  }

  return Array.from(parameterNames);
}

/**
 * Evaluate mathematical expressions with parameter, observable, and custom-function substitution.
 */
export function evaluateExpressionText(
  expr: string,
  parameters: Map<string, number>,
  observables?: Map<string, number> | Set<string>,
  functions?: Map<string, { args: string[]; expr: string }>,
): number {
  try {
    if (!expr || expr.trim() === '') {
      return NaN;
    }

    let evaluable = expr;
    const entities = new Map<string, number>();
    for (const [name, value] of parameters.entries()) entities.set(name, value);
    if (observables) {
      if (observables instanceof Set) {
        for (const name of observables) if (!entities.has(name)) entities.set(name, 1.0);
      } else {
        for (const [name, value] of observables.entries()) if (!entities.has(name)) entities.set(name, value);
      }
    }

    const sortedEntities = Array.from(entities.entries()).sort((a, b) => b[0].length - a[0].length);
    for (const [name, value] of sortedEntities) {
      const valueStr = (value < 0 || isNaN(value)) ? `(${value})` : value.toString();
      const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const isSimpleName = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
      const regex = isSimpleName
        ? new RegExp(`\\b${escapedName}\\b`, 'g')
        : new RegExp(escapedName, 'g');
      evaluable = evaluable.replace(regex, valueStr);
    }

    if (functions && functions.size > 0) {
      for (const [fname, fdef] of functions.entries()) {
        const escaped = fname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const callRe = new RegExp(`\\b${escaped}\\s*\\(([^()]*)\\)`, 'g');
        evaluable = evaluable.replace(callRe, (_m, rawArgs: string) => {
          const args = rawArgs.trim() ? rawArgs.split(',').map((a) => a.trim()) : [];
          if (args.length !== fdef.args.length) return _m;
          let body = fdef.expr;
          fdef.args.forEach((argName, idx) => {
            const escArg = argName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            body = body.replace(new RegExp(`\\b${escArg}\\b`, 'g'), `(${args[idx]})`);
          });
          return `(${body})`;
        });
      }
    }

    const result = SafeExpressionEvaluator.evaluateConstant(evaluable, true, true);
    return typeof result === 'number' && !isNaN(result) ? result : NaN;
  } catch (e) {
    if (!(e instanceof ReferenceError)) {
      console.error('[evaluateExpressionText] Failed to evaluate expression:', expr, e);
    }
    return NaN;
  }
}
