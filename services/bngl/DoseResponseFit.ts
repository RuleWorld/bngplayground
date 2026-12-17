export interface HillFit {
  n: number;
  ec50: number;
  baseline: number;
  maximum: number;
  r2: number;
}

export interface DoseResponseCurve {
  observable: string;
  doses: number[];
  responses: number[];
  hillFit?: HillFit;
  bifurcationPoints?: Array<{
    dose: number;
    type: 'saddle-node' | 'hopf';
    response: number;
  }>;
}

export interface DoseResponseResult {
  inputParameter: string;
  curves: DoseResponseCurve[];
  failedDoses: number[];
  fallbackUsed?: string;
  warning?: string;
  methodUsed?: string;
  summary?: {
    nCurves: number;
    nFailed: number;
    nFitted: number;
    nBifurcationPoints: number;
  };
}

export function generateDosePoints(
  minVal: number,
  maxVal: number,
  nPoints: number,
  logScale: boolean,
): number[] {
  const count = Math.max(2, Math.floor(nPoints));
  const points: number[] = [];
  if (logScale && minVal > 0 && maxVal > 0) {
    const logMin = Math.log10(minVal);
    const logMax = Math.log10(maxVal);
    for (let i = 0; i < count; i++) {
      points.push(Math.pow(10, logMin + (logMax - logMin) * (i / (count - 1))));
    }
    return points;
  }
  for (let i = 0; i < count; i++) {
    points.push(minVal + (maxVal - minVal) * (i / (count - 1)));
  }
  return points;
}

function getInitialHillGuesses(
  doses: number[],
  responses: number[],
  nData: number,
) {
  const baseline0 = responses[0];
  const maximum0 = responses[nData - 1];
  const halfMax = (baseline0 + maximum0) / 2;

  let ec50Guess = (doses[0] + doses[nData - 1]) / 2;
  let minDist = Infinity;
  for (let i = 0; i < nData; i++) {
    const dist = Math.abs(responses[i] - halfMax);
    if (dist < minDist) {
      minDist = dist;
      ec50Guess = doses[i];
    }
  }
  if (ec50Guess <= 0) ec50Guess = 1;

  return { baseline0, maximum0, ec50Guess };
}

function createHillObjective(
  doses: number[],
  responses: number[],
  nData: number,
) {
  return function objective(x: number[]): number {
    const hillN = x[0];
    const hillEC50 = Math.abs(x[1]);
    const hillBaseline = x[2];
    const hillMaximum = x[3];

    let sse = 0;
    for (let i = 0; i < nData; i++) {
      const d = doses[i];
      const dN = Math.pow(Math.max(d, 0), hillN);
      const ec50N = Math.pow(Math.max(hillEC50, 1e-30), hillN);
      const predicted =
        hillBaseline + ((hillMaximum - hillBaseline) * dN) / (ec50N + dN);
      const residual = responses[i] - predicted;
      sse += residual * residual;
    }
    return sse;
  };
}

function calculateHillR2(
  fittedN: number,
  fittedEC50: number,
  fittedBaseline: number,
  fittedMaximum: number,
  doses: number[],
  responses: number[],
  nData: number,
): number {
  let mean = 0;
  for (let i = 0; i < nData; i++) mean += responses[i];
  mean /= nData;

  let sst = 0;
  let sse = 0;
  for (let i = 0; i < nData; i++) {
    sst += (responses[i] - mean) * (responses[i] - mean);
    const d = doses[i];
    const dN = Math.pow(Math.max(d, 0), fittedN);
    const ec50N = Math.pow(Math.max(fittedEC50, 1e-30), fittedN);
    const predicted =
      fittedBaseline + ((fittedMaximum - fittedBaseline) * dN) / (ec50N + dN);
    const residual = responses[i] - predicted;
    sse += residual * residual;
  }

  return sst > 1e-30 ? 1 - sse / sst : 0;
}

function nelderMeadSync(
  objective: (x: number[]) => number,
  x0: number[],
  dim: number = 4,
  maxIter: number = 5000,
  ftol: number = 1e-10,
): number[] {
  const simplex: number[][] = Array.from({ length: dim + 1 }, () => [...x0]);
  for (let i = 0; i < dim; i++) {
    const step = Math.abs(x0[i]) > 1e-10 ? 0.1 * Math.abs(x0[i]) : 0.1;
    simplex[i + 1][i] += step;
  }

  const fVal = new Float64Array(dim + 1);
  for (let i = 0; i <= dim; i++) {
    fVal[i] = objective(simplex[i]);
  }

  const ALPHA = 1.0;
  const GAMMA = 2.0;
  const RHO = 0.5;
  const SIGMA = 0.5;

  for (let iter = 0; iter < maxIter; iter++) {
    const order = Array.from({ length: dim + 1 }, (_, i) => i).sort(
      (a, b) => fVal[a] - fVal[b],
    );
    const tmpS = simplex.map((v) => [...v]);
    const tmpF = Float64Array.from(fVal);
    for (let i = 0; i <= dim; i++) {
      for (let j = 0; j < dim; j++) simplex[i][j] = tmpS[order[i]][j];
      fVal[i] = tmpF[order[i]];
    }

    if (fVal[dim] - fVal[0] < ftol) break;

    const centroid = new Array<number>(dim).fill(0);
    for (let i = 0; i < dim; i++) {
      for (let j = 0; j < dim; j++) centroid[j] += simplex[i][j];
    }
    for (let j = 0; j < dim; j++) centroid[j] /= dim;

    const xr = new Array<number>(dim);
    for (let j = 0; j < dim; j++) {
      xr[j] = centroid[j] + ALPHA * (centroid[j] - simplex[dim][j]);
    }
    const fr = objective(xr);

    if (fr < fVal[0]) {
      const xe = new Array<number>(dim);
      for (let j = 0; j < dim; j++) {
        xe[j] = centroid[j] + GAMMA * (xr[j] - centroid[j]);
      }
      const fe = objective(xe);
      if (fe < fr) {
        simplex[dim] = xe;
        fVal[dim] = fe;
      } else {
        simplex[dim] = xr;
        fVal[dim] = fr;
      }
    } else if (fr < fVal[dim - 1]) {
      simplex[dim] = xr;
      fVal[dim] = fr;
    } else if (fr < fVal[dim]) {
      const xc = new Array<number>(dim);
      for (let j = 0; j < dim; j++) {
        xc[j] = centroid[j] + RHO * (xr[j] - centroid[j]);
      }
      const fc = objective(xc);
      if (fc <= fr) {
        simplex[dim] = xc;
        fVal[dim] = fc;
      } else {
        for (let i = 1; i <= dim; i++) {
          for (let j = 0; j < dim; j++) {
            simplex[i][j] = simplex[0][j] + SIGMA * (simplex[i][j] - simplex[0][j]);
          }
          fVal[i] = objective(simplex[i]);
        }
      }
    } else {
      const xc = new Array<number>(dim);
      for (let j = 0; j < dim; j++) {
        xc[j] = centroid[j] - RHO * (centroid[j] - simplex[dim][j]);
      }
      const fc = objective(xc);
      if (fc < fVal[dim]) {
        simplex[dim] = xc;
        fVal[dim] = fc;
      } else {
        for (let i = 1; i <= dim; i++) {
          for (let j = 0; j < dim; j++) {
            simplex[i][j] = simplex[0][j] + SIGMA * (simplex[i][j] - simplex[0][j]);
          }
          fVal[i] = objective(simplex[i]);
        }
      }
    }
  }

  let bestIdx = 0;
  for (let i = 1; i <= dim; i++) {
    if (fVal[i] < fVal[bestIdx]) bestIdx = i;
  }

  return simplex[bestIdx];
}

export function fitHillEquation(doses: number[], responses: number[]): HillFit {
  const nData = doses.length;
  if (nData < 2) {
    return { n: 1, ec50: 1, baseline: 0, maximum: 0, r2: 0 };
  }

  const { baseline0, maximum0, ec50Guess } = getInitialHillGuesses(
    doses,
    responses,
    nData,
  );

  const x0 = [1, ec50Guess, baseline0, maximum0];
  const objective = createHillObjective(doses, responses, nData);
  const bestX = nelderMeadSync(objective, x0);

  const fittedN = bestX[0];
  const fittedEC50 = Math.abs(bestX[1]);
  const fittedBaseline = bestX[2];
  const fittedMaximum = bestX[3];

  const r2 = calculateHillR2(
    fittedN,
    fittedEC50,
    fittedBaseline,
    fittedMaximum,
    doses,
    responses,
    nData,
  );

  return {
    n: fittedN,
    ec50: fittedEC50,
    baseline: fittedBaseline,
    maximum: fittedMaximum,
    r2,
  };
}
