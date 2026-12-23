import { SafeExpressionEvaluator } from '../../services/bngl/safeExpressionEvaluator';

export const DEFAULT_MAX_CHART_POINTS = 1200;

const SIMPLE_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isMonotonicNonDecreasing<T extends Record<string, unknown>>(
  data: readonly T[],
  timeKey: string,
): boolean {
  let prev = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const val = data[i][timeKey];
    if (typeof val !== 'number' || !Number.isFinite(val)) return false;
    if (val < prev) return false;
    prev = val;
  }
  return true;
}

function lowerBoundByKey<T extends Record<string, unknown>>(
  data: readonly T[],
  timeKey: string,
  target: number,
): number {
  let lo = 0;
  let hi = data.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const val = data[mid][timeKey] as number;
    if (val < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBoundByKey<T extends Record<string, unknown>>(
  data: readonly T[],
  timeKey: string,
  target: number,
): number {
  let lo = 0;
  let hi = data.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const val = data[mid][timeKey] as number;
    if (val <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Slices a trajectory to a numeric X zoom domain, retaining 1 boundary point
 * outside each edge so plotted polylines extend smoothly to the chart frame.
 */
export function sliceDataByXDomain<T extends Record<string, unknown>>(
  data: T[],
  timeKey: string,
  x1: number,
  x2: number,
): T[] {
  if (data.length === 0) return data;
  const loVal = Math.min(x1, x2);
  const hiVal = Math.max(x1, x2);

  if (isMonotonicNonDecreasing(data, timeKey)) {
    const startIdx = Math.max(0, lowerBoundByKey(data, timeKey, loVal) - 1);
    const endExclusive = Math.min(data.length, upperBoundByKey(data, timeKey, hiVal) + 1);
    if (startIdx === 0 && endExclusive === data.length) return data;
    return data.slice(startIdx, Math.max(startIdx, endExclusive));
  }

  return data.filter((row) => {
    const val = row[timeKey];
    return typeof val === 'number' && Number.isFinite(val) && val >= loVal && val <= hiVal;
  });
}

/**
 * Min-max envelope decimation for large simulation trajectories.
 *
 * - Returns `data` untouched when row count is <= `maxPoints` (zero-copy fast path).
 * - When a numeric X zoom domain is provided, slices to the zoomed window first so
 *   zooming into dense trajectories reveals full resolution.
 * - Preserves exact first and last points and chronological per-bucket extrema
 *   across visible series without mutating or cloning row objects.
 */
export function decimateChartData<T extends Record<string, unknown>>(
  data: T[],
  timeKey: string,
  visibleSeriesKeys: readonly string[],
  maxPoints: number = DEFAULT_MAX_CHART_POINTS,
  xDomain?: readonly [number | 'dataMin', number | 'dataMax'],
): T[] {
  if (data.length === 0) return data;

  let working = data;
  if (xDomain && typeof xDomain[0] === 'number' && typeof xDomain[1] === 'number') {
    working = sliceDataByXDomain(data, timeKey, xDomain[0], xDomain[1]);
  }

  const limit = Math.max(4, Math.floor(maxPoints));
  if (working.length <= limit) {
    return working;
  }

  const n = working.length;
  const seriesCount = visibleSeriesKeys.length;
  const interiorBudget = limit - 2;
  const selectedIndices = new Uint8Array(n);
  selectedIndices[0] = 1;
  selectedIndices[n - 1] = 1;

  const interiorCount = n - 2;

  if (seriesCount > 0 && seriesCount <= 16) {
    // Preserve exact per-series min and max within every bucket so spikes/oscillations
    // on low-amplitude series are never masked by high-amplitude series.
    const numBuckets = Math.max(1, Math.min(interiorCount, Math.floor(interiorBudget / (2 * seriesCount))));
    const bucketSize = interiorCount / numBuckets;

    for (let b = 0; b < numBuckets; b++) {
      const start = 1 + Math.floor(b * bucketSize);
      const end = b === numBuckets - 1 ? n - 1 : 1 + Math.floor((b + 1) * bucketSize);
      if (start >= end) continue;

      for (let s = 0; s < seriesCount; s++) {
        const key = visibleSeriesKeys[s];
        let minVal = Infinity;
        let maxVal = -Infinity;
        let minIdx = -1;
        let maxIdx = -1;

        for (let i = start; i < end; i++) {
          const v = working[i][key];
          if (typeof v !== 'number' || !Number.isFinite(v)) continue;
          if (v < minVal) {
            minVal = v;
            minIdx = i;
          }
          if (v > maxVal) {
            maxVal = v;
            maxIdx = i;
          }
        }

        if (minIdx !== -1) selectedIndices[minIdx] = 1;
        if (maxIdx !== -1) selectedIndices[maxIdx] = 1;
      }
    }
  } else {
    // Many visible series (>16) or none specified: preserve envelope of mean/max normalized
    // amplitude per bucket while guaranteeing output <= maxPoints.
    const numBuckets = Math.max(1, Math.min(interiorCount, Math.floor(interiorBudget / 2)));
    const bucketSize = interiorCount / numBuckets;

    for (let b = 0; b < numBuckets; b++) {
      const start = 1 + Math.floor(b * bucketSize);
      const end = b === numBuckets - 1 ? n - 1 : 1 + Math.floor((b + 1) * bucketSize);
      if (start >= end) continue;

      if (seriesCount === 0) {
        selectedIndices[start] = 1;
        continue;
      }

      let minVal = Infinity;
      let maxVal = -Infinity;
      let minIdx = start;
      let maxIdx = start;

      for (let i = start; i < end; i++) {
        const row = working[i];
        let sum = 0;
        let count = 0;
        for (let s = 0; s < seriesCount; s++) {
          const v = row[visibleSeriesKeys[s]];
          if (typeof v === 'number' && Number.isFinite(v)) {
            sum += v;
            count++;
          }
        }
        if (count === 0) continue;
        const avg = sum / count;
        if (avg < minVal) {
          minVal = avg;
          minIdx = i;
        }
        if (avg > maxVal) {
          maxVal = avg;
          maxIdx = i;
        }
      }

      selectedIndices[minIdx] = 1;
      selectedIndices[maxIdx] = 1;
    }
  }

  const decimated: T[] = [];
  for (let i = 0; i < n; i++) {
    if (selectedIndices[i] === 1) {
      decimated.push(working[i]);
    }
  }
  return decimated;
}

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
