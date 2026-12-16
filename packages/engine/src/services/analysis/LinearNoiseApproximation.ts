/**
 * LinearNoiseApproximation.ts -- Compute mean and covariance of species
 * fluctuations analytically from the stoichiometry matrix and Jacobian
 * using van Kampen's system-size expansion.
 *
 * Steady-state LNA:
 *   1. Find deterministic steady state x* via Newton-Raphson.
 *   2. Build stoichiometry matrix S and propensity vector a(x*).
 *   3. Compute Jacobian A = df/dx at x*.
 *   4. Build diffusion matrix D = S * diag(a(x*)) * S^T.
 *   5. Solve Lyapunov equation  A*C + C*A^T + D = 0  for covariance C.
 *
 * Time-dependent LNA:
 *   Augment the ODE with the covariance equations:
 *     dC/dt = A(t)*C(t) + C(t)*A(t)^T + D(t)
 *   and integrate the combined system with RK4.
 */

import { findSteadyState } from './SteadyStateFinder';
import type { SteadyStateConfig } from './SteadyStateFinder';
import type { BNGLModel, BNGLReaction, BNGLSpecies } from '../../types';
import { buildStoichiometryMatrix as buildStoichiometry } from '../../utils/stoichiometry';
import { countPatternMatches } from '../parity/PatternMatcher';
import { evaluateFunctionalRate } from '../simulation/ExpressionEvaluator';

// ── Public interfaces ──────────────────────────────────────────────

export interface LNAConfig {
  model: BNGLModel;
  reactions: BNGLReaction[];
  species: BNGLSpecies[];
  /** System volume (default 1).  Covariance scales as 1/V. */
  volume?: number;
  /** If true, compute time-dependent LNA instead of steady-state. */
  timeDependent?: boolean;
  /** End time for time-dependent LNA. */
  t_end?: number;
  /** Number of output time-steps for time-dependent LNA. */
  n_steps?: number;
}

export interface LNASteadyStateResult {
  mean: number[];
  covariance: number[][];
  /** Coefficient of variation (std / mean) per species. */
  cv: number[];
  /** Fano factor (variance / mean) per species. */
  fano: number[];
  speciesNames: string[];
  converged: boolean;
}

export interface LNATimeResult {
  times: number[];
  /** means[t][i] = mean of species i at time t */
  means: number[][];
  /** variances[t][i] = variance of species i at time t */
  variances: number[][];
  /** covariances[t][i][j] = C(i,j) at time t */
  covariances?: number[][][];
  speciesNames: string[];
}


interface PrecomputedPropensity {
  rateConstant: number;
  propensityFactor: number;
  isFunctionalRate: boolean;
  rateExpression?: string;
  reactants: { idx: number; count: number }[];
}

interface ConcreteObservableDef {
  name: string;
  entries: { idx: number; coeff: number }[];
}

// ── Helper: build stoichiometry matrix (n x m) respecting fixed species ──

function buildStoichiometryMatrix(
  species: BNGLSpecies[],
  reactions: BNGLReaction[],
): number[][] {
  const speciesIndex = new Map<string, number>();
  for (let i = 0; i < species.length; i++) speciesIndex.set(species[i].name, i);
  const S = buildStoichiometry(reactions, species.length, (name) => speciesIndex.get(name));
  // Fixed species ($A) have zero net stoichiometric change while remaining in propensities
  for (let i = 0; i < species.length; i++) {
    if (species[i].isConstant) {
      for (let r = 0; r < reactions.length; r++) {
        S[i][r] = 0;
      }
    }
  }
  return S;
}

// ── Helper: compile observables for functional rate evaluation ───

function buildConcreteObservables(
  model: BNGLModel | undefined,
  species: BNGLSpecies[],
): ConcreteObservableDef[] {
  const obsList = model?.observables ?? [];
  return obsList.map((obs) => {
    const patterns = obs.pattern
      .split(/[,\s]+/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    const isSpeciesType = (obs.type ?? '').toLowerCase() === 'species';
    const entries: { idx: number; coeff: number }[] = [];
    for (let i = 0; i < species.length; i++) {
      let coeff = 0;
      for (const pat of patterns) {
        const c = countPatternMatches(species[i].name, pat);
        if (isSpeciesType) {
          if (c > 0) {
            coeff = 1;
            break;
          }
        } else {
          coeff += c;
        }
      }
      if (coeff > 0) {
        entries.push({ idx: i, coeff });
      }
    }
    return { name: obs.name, entries };
  });
}

// ── Helper: propensity vector precomputation ──────────────────────

function precomputePropensities(
  reactions: BNGLReaction[],
  species: BNGLSpecies[],
): PrecomputedPropensity[] {
  const speciesIndex = new Map<string, number>();
  for (let i = 0; i < species.length; i++) speciesIndex.set(species[i].name, i);

  return reactions.map((rxn) => {
    const reactantCounts = new Map<string, number>();
    for (const name of rxn.reactants) {
      reactantCounts.set(name, (reactantCounts.get(name) ?? 0) + 1);
    }

    const reactants: { idx: number; count: number }[] = [];
    reactantCounts.forEach((count, name) => {
      const idx = speciesIndex.get(name);
      if (idx !== undefined) {
        reactants.push({ idx, count });
      }
    });

    const rawRateExpr = rxn.rateExpression ?? (typeof rxn.rate === 'string' ? rxn.rate : undefined);
    const isFunc = Boolean(rxn.isFunctionalRate) || (
      rawRateExpr !== undefined &&
      rawRateExpr.trim() !== '' &&
      Number.isNaN(Number(rawRateExpr.trim()))
    );

    return {
      rateConstant: rxn.rateConstant,
      propensityFactor: rxn.propensityFactor ?? 1,
      isFunctionalRate: isFunc,
      rateExpression: isFunc ? rawRateExpr : undefined,
      reactants,
    };
  });
}

function evaluatePropensities(
  y: Float64Array | number[],
  precomputed: PrecomputedPropensity[],
  out: number[] | Float64Array,
  model?: BNGLModel,
  observables?: ConcreteObservableDef[],
): void {
  let obsRecord: Record<string, number> | undefined;
  const getObsRecord = (): Record<string, number> => {
    if (!obsRecord) {
      obsRecord = Object.create(null) as Record<string, number>;
      if (observables) {
        for (let k = 0; k < observables.length; k++) {
          const obs = observables[k];
          let sum = 0;
          for (let j = 0; j < obs.entries.length; j++) {
            const e = obs.entries[j];
            sum += (y[e.idx] ?? 0) * e.coeff;
          }
          obsRecord[obs.name] = sum;
        }
      }
    }
    return obsRecord;
  };

  for (let r = 0; r < precomputed.length; r++) {
    const propDef = precomputed[r];
    let rateVal: number;
    if (propDef.isFunctionalRate && propDef.rateExpression) {
      rateVal = evaluateFunctionalRate(
        propDef.rateExpression,
        model?.parameters || {},
        getObsRecord(),
        model?.functions,
        undefined,
        undefined,
        true,
      );
    } else {
      rateVal = propDef.rateConstant;
    }
    let prop = rateVal * propDef.propensityFactor;
    for (let i = 0; i < propDef.reactants.length; i++) {
      const { idx, count } = propDef.reactants[i];
      const conc = y[idx] ?? 0;
      prop *= Math.pow(Math.max(conc, 0), count);
    }
    out[r] = prop;
  }
}

// ── Helper: build RHS from stoichiometry and propensities ─────────

function buildRhsFn(
  species: BNGLSpecies[],
  reactions: BNGLReaction[],
  S: number[][],
  model?: BNGLModel,
): (y: Float64Array, dydt: Float64Array) => void {
  const n = species.length;
  const m = reactions.length;
  const precomputed = precomputePropensities(reactions, species);
  const observables = buildConcreteObservables(model, species);
  const a = new Float64Array(m);

  return (y: Float64Array, dydt: Float64Array): void => {
    evaluatePropensities(y, precomputed, a, model, observables);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let r = 0; r < m; r++) {
        sum += S[i][r] * a[r];
      }
      dydt[i] = sum;
    }
  };
}

// ── Helper: conservation-law reduction S = L * S_I ───────────────

interface ConservationReduction {
  rank: number;
  independentIndices: number[];
  /** Link matrix L (n x rank) such that S = L * S_I and x = c + L * x_I */
  L: number[][];
  /** Reduced stoichiometry matrix S_I (rank x m) */
  S_I: number[][];
}

function computeConservationReduction(
  S: number[][],
  n: number,
  m: number,
): ConservationReduction {
  if (n === 0 || m === 0) {
    return { rank: 0, independentIndices: [], L: Array.from({ length: n }, () => []), S_I: [] };
  }

  // Build M = S^T (m x n) and compute its RREF to identify pivot columns (independent species)
  const M: number[][] = Array.from({ length: m }, (_, r) =>
    Array.from({ length: n }, (_, i) => S[i][r]),
  );

  let maxEntry = 0;
  for (let r = 0; r < m; r++) {
    for (let i = 0; i < n; i++) {
      const v = Math.abs(M[r][i]);
      if (v > maxEntry) maxEntry = v;
    }
  }
  const tol = Math.max(1e-12, maxEntry * 1e-10);

  const pivotCols: number[] = [];
  let pivotRow = 0;
  for (let col = 0; col < n && pivotRow < m; col++) {
    let bestRow = pivotRow;
    let bestVal = Math.abs(M[pivotRow][col]);
    for (let r = pivotRow + 1; r < m; r++) {
      const v = Math.abs(M[r][col]);
      if (v > bestVal) {
        bestVal = v;
        bestRow = r;
      }
    }
    if (bestVal <= tol) continue;

    if (bestRow !== pivotRow) {
      const tmp = M[pivotRow];
      M[pivotRow] = M[bestRow];
      M[bestRow] = tmp;
    }

    const pivotVal = M[pivotRow][col];
    for (let j = col; j < n; j++) {
      M[pivotRow][j] /= pivotVal;
    }

    for (let r = 0; r < m; r++) {
      if (r === pivotRow) continue;
      const factor = M[r][col];
      if (Math.abs(factor) <= 1e-15) continue;
      for (let j = col; j < n; j++) {
        M[r][j] -= factor * M[pivotRow][j];
      }
    }

    pivotCols.push(col);
    pivotRow++;
  }

  const rank = pivotCols.length;
  const pivotSet = new Set(pivotCols);
  const L: number[][] = Array.from({ length: n }, () => new Array(rank).fill(0));
  for (let p = 0; p < rank; p++) {
    L[pivotCols[p]][p] = 1;
  }
  for (let i = 0; i < n; i++) {
    if (pivotSet.has(i)) continue;
    for (let p = 0; p < rank; p++) {
      const coeff = M[p][i];
      L[i][p] = Math.abs(coeff) > 1e-12 ? coeff : 0;
    }
  }

  const S_I: number[][] = pivotCols.map((idx) => S[idx].slice());
  return { rank, independentIndices: pivotCols, L, S_I };
}

/** Check whether a symmetric matrix is positive semi-definite via Jacobi eigenvalues. */
function minSymmetricEigenvalue(C: number[][], n: number): number {
  if (n === 0) return 0;
  if (n === 1) return C[0][0];
  const A = C.map((row) => row.slice());
  for (let iter = 0; iter < 50 * n * n; iter++) {
    let maxVal = 0;
    let p = 0;
    let q = 1;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const v = Math.abs(A[i][j]);
        if (v > maxVal) {
          maxVal = v;
          p = i;
          q = j;
        }
      }
    }
    if (maxVal < 1e-14) break;
    const diff = A[q][q] - A[p][p];
    const t = Math.abs(A[p][q]) < Math.abs(diff) * 1e-36
      ? A[p][q] / diff
      : (diff === 0 ? 1 : Math.sign(diff) / (Math.abs(diff / (2 * A[p][q])) + Math.sqrt(1 + (diff / (2 * A[p][q])) ** 2)));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    const app = A[p][p];
    const aqq = A[q][q];
    const apq = A[p][q];
    A[p][p] = app - t * apq;
    A[q][q] = aqq + t * apq;
    A[p][q] = 0;
    A[q][p] = 0;
    for (let i = 0; i < n; i++) {
      if (i === p || i === q) continue;
      const aip = A[i][p];
      const aiq = A[i][q];
      A[i][p] = c * aip - s * aiq;
      A[p][i] = A[i][p];
      A[i][q] = s * aip + c * aiq;
      A[q][i] = A[i][q];
    }
  }
  let minEig = Infinity;
  for (let i = 0; i < n; i++) {
    if (A[i][i] < minEig) minEig = A[i][i];
  }
  return minEig;
}

// ── Helper: numerical Jacobian via central finite differences ─────

function numericalJacobian(
  rhsFn: (y: Float64Array, dydt: Float64Array) => void,
  y: Float64Array,
  n: number,
  J: number[][],
  fp: Float64Array,
  fm: Float64Array,
  yp: Float64Array,
  ym: Float64Array
): void {
  const eps = 1e-8;
  yp.set(y);
  ym.set(y);

  for (let j = 0; j < n; j++) {
    const h = Math.max(eps, Math.abs(y[j]) * eps);
    yp[j] = y[j] + h;
    ym[j] = y[j] - h;

    rhsFn(yp, fp);
    rhsFn(ym, fm);

    for (let i = 0; i < n; i++) {
      J[i][j] = (fp[i] - fm[i]) / (2 * h);
    }

    yp[j] = y[j];
    ym[j] = y[j];
  }
}

// ── Helper: diffusion matrix D = S * diag(a) * S^T ───────────────

function buildDiffusionMatrix(
  S: number[][],
  a: number[] | Float64Array,
  n: number,
  m: number,
  D: number[][]
): void {

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let sum = 0;
      for (let r = 0; r < m; r++) {
        sum += S[i][r] * a[r] * S[j][r];
      }
      D[i][j] = sum;
    }
  }
}

// ── Helper: solve Lyapunov  A*C + C*A^T + D = 0  ─────────────────
//    Vectorize: (I kron A + A kron I) * vec(C) = -vec(D)

function solveLyapunov(A: number[][], D: number[][], n: number): { C: number[][]; singular: boolean } {
  const n2 = n * n;

  // Build M = I kron A + A kron I  (n^2 x n^2)
  const M = new Float64Array(n2 * n2);

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const row_ij = i * n + j; // vec index for (i,j)
      for (let k = 0; k < n; k++) {
        // I kron A: delta(i,i2) * A[j][k] => row (i,j), col (i,k)
        const col_ik = i * n + k;
        M[row_ij * n2 + col_ik] += A[j][k];

        // A kron I: A[i][k] * delta(j,j2) => row (i,j), col (k,j)
        const col_kj = k * n + j;
        M[row_ij * n2 + col_kj] += A[i][k];
      }
    }
  }

  // Build rhs = -vec(D)
  const rhs = new Float64Array(n2);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      rhs[i * n + j] = -D[i][j];
    }
  }

  // Solve via Gaussian elimination with partial pivoting (dense LU)
  const singular = gaussianElimination(M, rhs, n2);

  // Unpack vec(C) into matrix
  const C: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      C[i][j] = rhs[i * n + j];
    }
  }

  // Symmetrize (numerical cleanup)
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const avg = (C[i][j] + C[j][i]) / 2;
      C[i][j] = avg;
      C[j][i] = avg;
    }
  }

  return { C, singular };
}

// ── Helper: Gaussian elimination with partial pivoting ────────────

function gaussianElimination(
  A: Float64Array,
  b: Float64Array,
  n: number,
): boolean {
  let maxMatrixEntry = 0;
  for (let i = 0; i < n * n; i++) {
    const v = Math.abs(A[i]);
    if (v > maxMatrixEntry) maxMatrixEntry = v;
  }
  const pivotTol = Math.max(1e-30, maxMatrixEntry * 1e-12);
  let singular = false;

  // Forward elimination
  for (let col = 0; col < n; col++) {
    // Partial pivoting: find max in column
    let maxVal = Math.abs(A[col * n + col]);
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(A[row * n + col]);
      if (val > maxVal) {
        maxVal = val;
        maxRow = row;
      }
    }

    // Swap rows
    if (maxRow !== col) {
      for (let k = col; k < n; k++) {
        const tmp = A[col * n + k];
        A[col * n + k] = A[maxRow * n + k];
        A[maxRow * n + k] = tmp;
      }
      const tmp = b[col];
      b[col] = b[maxRow];
      b[maxRow] = tmp;
    }

    const pivot = A[col * n + col];
    if (Math.abs(pivot) < pivotTol) {
      singular = true;
      continue;
    }

    // Eliminate below
    for (let row = col + 1; row < n; row++) {
      const factor = A[row * n + col] / pivot;
      for (let k = col + 1; k < n; k++) {
        A[row * n + k] -= factor * A[col * n + k];
      }
      A[row * n + col] = 0;
      b[row] -= factor * b[col];
    }
  }

  // Back substitution
  for (let row = n - 1; row >= 0; row--) {
    let sum = b[row];
    for (let k = row + 1; k < n; k++) {
      sum -= A[row * n + k] * b[k];
    }
    const diag = A[row * n + row];
    if (Math.abs(diag) >= pivotTol) {
      b[row] = sum / diag;
    } else {
      singular = true;
      b[row] = 0;
    }
  }

  return singular;
}

// ── Steady-state LNA ──────────────────────────────────────────────

export function computeLNASteadyState(config: LNAConfig): LNASteadyStateResult {
  const { species, reactions, model, volume = 1 } = config;
  const n = species.length;
  const m = reactions.length;
  const speciesNames = species.map((s) => s.name);

  // Build stoichiometry matrix (respecting fixed/constant species)
  const S = buildStoichiometryMatrix(species, reactions);
  const precomputed = precomputePropensities(reactions, species);
  const observables = buildConcreteObservables(model, species);

  // Initial concentrations define the stoichiometric compatibility class
  const x0 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x0[i] = species[i].initialConcentration;
  }

  // Reduce to independent species in the conserved stoichiometric subspace:
  //   S = L * S_I,   x(x_I) = c + L * x_I,   c = x0 - L * x0_I
  const { rank, independentIndices, L, S_I } = computeConservationReduction(S, n, m);

  if (rank === 0) {
    const zeroCov = Array.from({ length: n }, () => new Array(n).fill(0));
    return {
      mean: Array.from(x0),
      covariance: zeroCov,
      cv: new Array(n).fill(0),
      fano: new Array(n).fill(0),
      speciesNames,
      converged: true,
    };
  }

  const x0_I = new Float64Array(rank);
  for (let p = 0; p < rank; p++) {
    x0_I[p] = x0[independentIndices[p]];
  }
  const cOffset = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let lx0 = 0;
    for (let p = 0; p < rank; p++) {
      lx0 += L[i][p] * x0_I[p];
    }
    cOffset[i] = x0[i] - lx0;
  }

  const reconstructFullState = (xI: Float64Array, out: Float64Array): void => {
    for (let i = 0; i < n; i++) {
      let val = cOffset[i];
      for (let p = 0; p < rank; p++) {
        val += L[i][p] * xI[p];
      }
      out[i] = val;
    }
  };

  const fullWork = new Float64Array(n);
  const propWork = new Float64Array(m);
  const reducedRhsFn = (xI: Float64Array, dxIdt: Float64Array): void => {
    reconstructFullState(xI, fullWork);
    evaluatePropensities(fullWork, precomputed, propWork, model, observables);
    for (let p = 0; p < rank; p++) {
      let sum = 0;
      for (let r = 0; r < m; r++) {
        sum += S_I[p][r] * propWork[r];
      }
      dxIdt[p] = sum;
    }
  };

  // Find deterministic steady state inside the conserved compatibility class
  const ssConfig: SteadyStateConfig = {
    nSpecies: rank,
    parameters: config.model.parameters,
    rhsFn: reducedRhsFn,
    tolerance: 1e-10,
    maxIterations: 500,
  };

  const ss = findSteadyState(ssConfig, x0_I);
  const xStarI = ss.y;
  const xStar = new Float64Array(n);
  reconstructFullState(xStarI, xStar);

  // Propensity at steady state
  const aStar = new Float64Array(m);
  evaluatePropensities(xStar, precomputed, aStar, model, observables);

  // Reduced Jacobian A_I = d(f_I)/d(x_I) at xStar_I
  const A_I: number[][] = Array.from({ length: rank }, () => new Array(rank).fill(0));
  const fp = new Float64Array(rank);
  const fm = new Float64Array(rank);
  const yp = new Float64Array(rank);
  const ym = new Float64Array(rank);
  numericalJacobian(reducedRhsFn, xStarI, rank, A_I, fp, fm, yp, ym);

  // Reduced diffusion matrix D_I = S_I * diag(a*) * S_I^T
  const D_I: number[][] = Array.from({ length: rank }, () => new Array(rank).fill(0));
  buildDiffusionMatrix(S_I, aStar, rank, m, D_I);

  // Solve reduced Lyapunov equation A_I * C_I + C_I * A_I^T + D_I = 0
  const { C: C_I, singular: lyapunovSingular } = solveLyapunov(A_I, D_I, rank);

  // Verify positive semi-definiteness of reduced covariance C_I
  let maxAbsCI = 0;
  for (let p = 0; p < rank; p++) {
    for (let q = 0; q < rank; q++) {
      const v = Math.abs(C_I[p][q]);
      if (v > maxAbsCI) maxAbsCI = v;
    }
  }
  const minEig = minSymmetricEigenvalue(C_I, rank);
  const isPSD = Number.isFinite(minEig) && minEig >= -1e-7 * Math.max(1, maxAbsCI);
  const converged = ss.converged && !lyapunovSingular && isPSD;

  // Reconstruct full covariance C = (1 / V) * L * C_I * L^T
  const C: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const LC: number[][] = Array.from({ length: n }, () => new Array(rank).fill(0));
  for (let i = 0; i < n; i++) {
    for (let q = 0; q < rank; q++) {
      let sum = 0;
      for (let p = 0; p < rank; p++) {
        sum += L[i][p] * C_I[p][q];
      }
      LC[i][q] = sum;
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let sum = 0;
      for (let q = 0; q < rank; q++) {
        sum += LC[i][q] * L[j][q];
      }
      C[i][j] = sum / volume;
    }
  }

  // Compute derived quantities
  const mean = Array.from(xStar);
  const cv = new Array<number>(n);
  const fano = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const variance = C[i][i];
    const std = Math.sqrt(Math.max(variance, 0));
    cv[i] = mean[i] > 1e-30 ? std / mean[i] : 0;
    fano[i] = mean[i] > 1e-30 ? variance / mean[i] : 0;
  }

  return {
    mean,
    covariance: C,
    cv,
    fano,
    speciesNames,
    converged,
  };
}

// ── Time-dependent LNA ────────────────────────────────────────────

export function computeLNATimeCourse(config: LNAConfig): LNATimeResult {
  const { species, reactions, model, volume = 1, t_end = 10, n_steps = 100 } = config;
  const n = species.length;
  const m = reactions.length;
  const speciesNames = species.map((s) => s.name);

  // Build stoichiometry matrix
  const S = buildStoichiometryMatrix(species, reactions);

  // Build RHS function
  const rhsFn = buildRhsFn(species, reactions, S, model);

  const dt = t_end / n_steps;

  const precomputed = precomputePropensities(reactions, species);
  const observables = buildConcreteObservables(model, species);
  const aCurr = new Float64Array(m);
  const A_tmp: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const D_tmp: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const fp_tmp = new Float64Array(n);
  const fm_tmp = new Float64Array(n);
  const yp_tmp = new Float64Array(n);
  const ym_tmp = new Float64Array(n);
  const dydt_tmp = new Float64Array(n);

  // Augmented state: [y_1,...,y_n, C_11, C_12,...,C_1n, C_21,...,C_nn]
  // Total dimension: n + n*n
  const augDim = n + n * n;
  const state = new Float64Array(augDim);

  // Initialize concentrations
  for (let i = 0; i < n; i++) {
    state[i] = species[i].initialConcentration;
  }
  // Initialize covariance to zero (no initial fluctuations)

  // Output storage
  const times: number[] = [0];
  const means: number[][] = [species.map((s) => s.initialConcentration)];
  const variances: number[][] = [new Array(n).fill(0)];
  const covariances: number[][][] = [
    Array.from({ length: n }, () => new Array(n).fill(0)),
  ];

  // RHS for the augmented system
  function augmentedRHS(s: Float64Array, dsdt: Float64Array): void {
    // Extract y
    const y = s.subarray(0, n);
    rhsFn(y, dydt_tmp);

    // Copy dy/dt
    for (let i = 0; i < n; i++) dsdt[i] = dydt_tmp[i];

    // Extract C (n x n, row-major starting at index n)
    // Compute A(t) and D(t) at current y
    evaluatePropensities(y, precomputed, aCurr, model, observables);
    numericalJacobian(rhsFn, y, n, A_tmp, fp_tmp, fm_tmp, yp_tmp, ym_tmp);
    buildDiffusionMatrix(S, aCurr, n, m, D_tmp);
    const A = A_tmp;
    const D = D_tmp;

    // dC/dt = A*C + C*A^T + D
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const cIdx = n + i * n + j;
        let val = D[i][j];

        for (let k = 0; k < n; k++) {
          // A*C term: sum_k A[i][k] * C[k][j]
          val += A[i][k] * s[n + k * n + j];
          // C*A^T term: sum_k C[i][k] * A[j][k]
          val += s[n + i * n + k] * A[j][k];
        }

        dsdt[cIdx] = val;
      }
    }
  }

  // RK4 integration
  const k1 = new Float64Array(augDim);
  const k2 = new Float64Array(augDim);
  const k3 = new Float64Array(augDim);
  const k4 = new Float64Array(augDim);
  const tmp = new Float64Array(augDim);

  for (let step = 0; step < n_steps; step++) {
    // k1
    augmentedRHS(state, k1);

    // k2
    for (let i = 0; i < augDim; i++) tmp[i] = state[i] + 0.5 * dt * k1[i];
    augmentedRHS(tmp, k2);

    // k3
    for (let i = 0; i < augDim; i++) tmp[i] = state[i] + 0.5 * dt * k2[i];
    augmentedRHS(tmp, k3);

    // k4
    for (let i = 0; i < augDim; i++) tmp[i] = state[i] + dt * k3[i];
    augmentedRHS(tmp, k4);

    // Update
    for (let i = 0; i < augDim; i++) {
      state[i] += (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
    }

    // Enforce non-negative concentrations
    for (let i = 0; i < n; i++) {
      if (state[i] < 0) state[i] = 0;
    }

    // Record output
    const t = (step + 1) * dt;
    times.push(t);

    const meanVec = new Array<number>(n);
    const varVec = new Array<number>(n);
    const covMat: number[][] = Array.from({ length: n }, () =>
      new Array(n).fill(0),
    );

    for (let i = 0; i < n; i++) {
      meanVec[i] = state[i];
      // Apply volume scaling
      varVec[i] = state[n + i * n + i] / volume;
      for (let j = 0; j < n; j++) {
        covMat[i][j] = state[n + i * n + j] / volume;
      }
    }

    means.push(meanVec);
    variances.push(varVec);
    covariances.push(covMat);
  }

  return {
    times,
    means,
    variances,
    covariances,
    speciesNames,
  };
}
