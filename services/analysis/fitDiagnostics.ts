/** BNG3 uses 1e30 for failed/truncated integrations in the SSE objective. */
export function validateFit(fit: { bestCost: number; bestParams: number[] }, lower: number[], upper: number[]) {
  if (!Number.isFinite(fit.bestCost) || fit.bestCost < 0 || fit.bestCost === 1e30 ||
      !Array.isArray(fit.bestParams) || fit.bestParams.length !== lower.length ||
      fit.bestParams.some((v, i) => !Number.isFinite(v) || v < lower[i] || v > upper[i])) {
    throw new Error('BNG3 returned an invalid fit or failed to integrate the model.');
  }
}

/** Pool within-observable sums of squares. Offsets between observables are not explained variation. */
export function fitDiagnostics(observed: number[][], sse: number) {
  const count = observed.length;
  const width = observed[0].length;
  let tss = 0;
  for (let col = 0; col < width; col++) {
    const origin = observed[0][col];
    const meanOffset = observed.reduce((sum, row) => sum + (row[col] - origin), 0) / count;
    for (const row of observed) tss += ((row[col] - origin) - meanOffset) ** 2;
  }
  return { rmse: Math.sqrt(sse / (count * width)), rSquared: tss > 0 ? 1 - sse / tss : null };
}

export function parameterRange(value: number, factor = 10) {
  const a = value / factor;
  const b = value * factor;
  return { min: Math.min(a, b), max: value === 0 ? 1 : Math.max(a, b) };
}

export function checkBounds(bounds: Array<{ name: string; min: number; max: number }>) {
  for (const { name, min, max } of bounds) {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
      throw new Error(`Expected finite increasing bounds for ${name}.`);
    }
  }
}
