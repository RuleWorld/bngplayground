/**
 * ProfileLikelihood.ts — Profile likelihood analysis for parameter identifiability.
 *
 * Computes 1D likelihood profiles by fixing each parameter across a grid
 * and re-optimizing remaining parameters. Provides confidence intervals
 * and structural/practical identifiability classification.
 */

import { chi2Quantile } from '../bngl/mathUtils';
import { parameterRange } from './fitDiagnostics';
import { nelderMead } from './optimization/nelderMead';
import { AnalysisDataError } from './AnalysisErrors';

// ── Types ────────────────────────────────────────────────────────────

export interface ProfileLikelihoodConfig {
  /** Async simulation function */
  simulate: (overrides: Record<string, number>) => Promise<{ data: Array<Record<string, number>> }>;
  /** Baseline parameter values (MLE or best-fit) */
  parameters: Record<string, number>;
  /** Parameters to profile */
  parameterNames: string[];
  /** Experimental data for SSR computation */
  experimentalData: Array<{ time: number; values: Record<string, number>; errors?: Record<string, number> }>;
  /** Number of grid points per parameter (default: 20) */
  nGrid?: number;
  /** Range factor: grid spans [value/factor, value*factor] (default: 10) */
  rangeFactor?: number;
  /** Optional explicit per-parameter bounds (defaults to parameterRange(val, rangeFactor)). */
  bounds?: Record<string, { min: number; max: number }>;
  /** Re-optimize other parameters at each grid point (default: true) */
  reoptimize?: boolean;
  /** Confidence level (default: 0.95) */
  alpha?: number;
  /** Max optimizer evaluations per grid point (default: 50) */
  maxReoptEval?: number;
  /** Bisection refinement iterations per threshold crossing (default: 10, 0 disables). */
  crossingBisectionSteps?: number;
  /**
   * Parameters to re-optimize while profiling. When omitted, every baseline
   * parameter other than the profiled parameter is treated as a nuisance
   * parameter.
   */
  nuisanceParameterNames?: string[];
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}

export type ProfileCIStatus =
  | 'bounded'
  | 'lower_grid_limited'
  | 'upper_grid_limited'
  | 'both_grid_limited'
  | 'no_threshold_crossing';

/** Hard upper bound for the estimated number of profile simulations. */
export const MAX_PROFILE_SIMULATIONS = 20_000;

export interface ProfileLikelihoodResult {
  profiles: Record<string, {
    grid: number[];
    ssr: number[];
    minSSR: number;
    ci: { lower: number; upper: number } | null;
    /** Threshold-compatible range observed within the requested grid. */
    ciGridRange: { lower: number; upper: number } | null;
    /** Whether the interval is bounded or censored by the scan window. */
    ciStatus: ProfileCIStatus;
    flat: boolean;
    identifiability: 'identifiable' | 'practically_unidentifiable' | 'structurally_unidentifiable';
  }>;
  threshold: number;
  baselineSSR: number;
}

// ── Helpers ──────────────────────────────────────────────────────────

function computeSSR(
  simData: Array<Record<string, number>>,
  expData: Array<{ time: number; values: Record<string, number>; errors?: Record<string, number> }>,
  observables: string[],
): number {
  let ssr = 0;

  for (const dp of expData) {
    const targetTime = dp.time;

    // Determine the interpolation bounds outside the inner obs loop using binary search (O(log N))
    let exactRow: Record<string, number> | null = null;
    let lowerRow: Record<string, number> | null = null;
    let upperRow: Record<string, number> | null = null;
    let interpolationAlpha = 0;

    if (targetTime <= simData[0].time) {
      exactRow = simData[0];
    } else if (targetTime >= simData[simData.length - 1].time) {
      exactRow = simData[simData.length - 1];
    } else {
      let left = 0;
      let right = simData.length - 1;
      let found = false;

      while (left <= right) {
        const mid = Math.floor((left + right) / 2);
        const midTime = simData[mid].time;
        if (Math.abs(midTime - targetTime) < 1e-12) {
          exactRow = simData[mid];
          found = true;
          break;
        }
        if (midTime < targetTime) {
          left = mid + 1;
        } else {
          right = mid - 1;
        }
      }

      if (!found) {
        // right is the largest index with time < targetTime
        // left is the smallest index with time > targetTime
        lowerRow = simData[right];
        upperRow = simData[left];
        const t0 = lowerRow.time;
        const t1 = upperRow.time;
        interpolationAlpha = t1 > t0 ? (targetTime - t0) / (t1 - t0) : 0;
      }
    }

    for (const obs of observables) {
      if (dp.values[obs] === undefined) continue;

      let simVal: number;
      if (exactRow) {
        simVal = exactRow[obs];
      } else if (lowerRow && upperRow) {
        const v0 = lowerRow[obs];
        const v1 = upperRow[obs];
        simVal = v0 + interpolationAlpha * (v1 - v0);
      } else {
        throw new AnalysisDataError(`Profile likelihood could not interpolate observable "${obs}".`);
      }

      const diff = simVal - dp.values[obs];
      const error = dp.errors?.[obs];
      if (error !== undefined && error > 0) {
        ssr += (diff * diff) / (error * error);
      } else {
        ssr += diff * diff;
      }
    }
  }
  if (!Number.isFinite(ssr)) {
    throw new AnalysisDataError('Profile likelihood SSR became non-finite; check the experimental and simulated values.');
  }
  return ssr;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function collectObservables(
  experimentalData: ProfileLikelihoodConfig['experimentalData'],
): string[] {
  if (!Array.isArray(experimentalData) || experimentalData.length === 0) {
    throw new AnalysisDataError('Profile likelihood requires a non-empty experimental data array.');
  }

  const observables = new Set<string>();
  experimentalData.forEach((dp, index) => {
    if (!dp || !Number.isFinite(dp.time)) {
      throw new AnalysisDataError(`Experimental data point ${index} has a non-finite time.`);
    }
    if (!dp.values || typeof dp.values !== 'object') {
      throw new AnalysisDataError(`Experimental data point ${index} has no observable values.`);
    }
    const entries = Object.entries(dp.values);
    if (entries.length === 0) {
      throw new AnalysisDataError(`Experimental data point ${index} has no observable values.`);
    }
    for (const [name, value] of entries) {
      if (!Number.isFinite(value)) {
        throw new AnalysisDataError(`Experimental observable "${name}" at data point ${index} is non-finite.`);
      }
      observables.add(name);
    }
    for (const [name, error] of Object.entries(dp.errors ?? {})) {
      if (!Number.isFinite(error) || error < 0) {
        throw new AnalysisDataError(`Experimental error for "${name}" at data point ${index} must be finite and non-negative.`);
      }
    }
  });

  return [...observables];
}

function validateSimulationData(
  data: unknown,
  observables: string[],
  label: string,
): Array<Record<string, number>> {
  if (!Array.isArray(data) || data.length === 0) {
    throw new AnalysisDataError(`Profile likelihood ${label} simulation returned no trajectory data.`);
  }

  let previousTime = -Infinity;
  for (const [index, rawRow] of data.entries()) {
    if (!rawRow || typeof rawRow !== 'object') {
      throw new AnalysisDataError(`Profile likelihood ${label} simulation returned an invalid row at index ${index}.`);
    }
    const row = rawRow as Record<string, unknown>;
    const time = row.time;
    if (typeof time !== 'number' || !Number.isFinite(time)) {
      throw new AnalysisDataError(`Profile likelihood ${label} simulation returned a non-finite time at row ${index}.`);
    }
    if (time < previousTime) {
      throw new AnalysisDataError(`Profile likelihood ${label} simulation returned unsorted time points.`);
    }
    previousTime = time;
    for (const observable of observables) {
      if (!Object.prototype.hasOwnProperty.call(row, observable)) {
        throw new AnalysisDataError(`Profile likelihood ${label} simulation is missing observable "${observable}".`);
      }
      const value = row[observable];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new AnalysisDataError(`Profile likelihood ${label} simulation returned a non-finite value for "${observable}".`);
      }
    }
  }
  return data as Array<Record<string, number>>;
}

function validateConfiguration(
  parameters: Record<string, number>,
  parameterNames: string[],
  nuisanceParameterNames: string[],
  nGrid: number,
  rangeFactor: number,
  alpha: number,
  maxReoptEval: number,
  reoptimize: boolean,
): void {
  if (!Array.isArray(parameterNames) || parameterNames.length === 0) {
    throw new AnalysisDataError('Profile likelihood requires at least one parameter to profile.');
  }
  if (new Set(parameterNames).size !== parameterNames.length) {
    throw new AnalysisDataError('Profile likelihood parameter names must be unique.');
  }
  if (new Set(nuisanceParameterNames).size !== nuisanceParameterNames.length) {
    throw new AnalysisDataError('Profile likelihood nuisance parameter names must be unique.');
  }
  if (!Number.isInteger(nGrid) || nGrid < 2) {
    throw new AnalysisDataError('Profile likelihood requires nGrid >= 2.');
  }
  if (!Number.isFinite(rangeFactor) || rangeFactor <= 1) {
    throw new AnalysisDataError('Profile likelihood rangeFactor must be greater than 1.');
  }
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new AnalysisDataError('Profile likelihood alpha must be between 0 and 1.');
  }
  if (!Number.isInteger(maxReoptEval) || maxReoptEval < 1) {
    throw new AnalysisDataError('Profile likelihood maxReoptEval must be a positive integer.');
  }

  for (const [name, value] of Object.entries(parameters)) {
    if (!Number.isFinite(value)) {
      throw new AnalysisDataError(`Profile likelihood parameter "${name}" is non-finite.`);
    }
  }
  for (const name of [...parameterNames, ...nuisanceParameterNames]) {
    if (!Object.prototype.hasOwnProperty.call(parameters, name)) {
      throw new AnalysisDataError(`Profile likelihood parameter "${name}" is not present in the baseline parameter set.`);
    }
  }
  // Nelder-Mead evaluates its initial simplex before checking maxEval and can
  // overshoot the limit during a shrink/expansion step. Include a conservative
  // nuisance-dimension allowance in the workload estimate.
  const optimizerEvalBound = reoptimize && nuisanceParameterNames.length > 0
    ? maxReoptEval + nuisanceParameterNames.length
    : 1;
  const estimatedSimulations = 1 + parameterNames.length * nGrid * optimizerEvalBound;
  if (estimatedSimulations > MAX_PROFILE_SIMULATIONS) {
    throw new AnalysisDataError(
      `Profile likelihood request could require ${estimatedSimulations} simulations; the limit is ${MAX_PROFILE_SIMULATIONS}. Reduce nGrid, the number of profiled parameters, or maxReoptEval.`,
    );
  }
}

// ── Main API ─────────────────────────────────────────────────────────

export async function profileLikelihood(
  config: ProfileLikelihoodConfig,
): Promise<ProfileLikelihoodResult> {
  const {
    simulate,
    parameters,
    parameterNames,
    experimentalData,
    nGrid = 20,
    rangeFactor = 10,
    bounds,
    reoptimize = true,
    alpha = 0.95,
    maxReoptEval = 50,
    crossingBisectionSteps = 10,
    signal,
    onProgress,
  } = config;

  const nuisanceParameterNames = config.nuisanceParameterNames ?? Object.keys(parameters);
  validateConfiguration(
    parameters,
    parameterNames,
    nuisanceParameterNames,
    nGrid,
    rangeFactor,
    alpha,
    maxReoptEval,
    reoptimize,
  );
  const observables = collectObservables(experimentalData);

  // 1. Baseline SSR at the MLE
  let baseResult: { data: Array<Record<string, number>> };
  try {
    baseResult = await simulate(parameters);
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error;
    throw new AnalysisDataError(`Profile likelihood baseline simulation failed: ${errorMessage(error)}`);
  }
  const baseData = validateSimulationData(baseResult?.data, observables, 'baseline');
  const baselineSSR = computeSSR(baseData, experimentalData, observables);

  // Chi-squared threshold: chi2(MLE) + chi2_{1, 1 - alpha}
  const chi2Delta = chi2Quantile(alpha, 1);
  const threshold = baselineSSR + chi2Delta;

  const total = parameterNames.length * nGrid;
  let completed = 0;

  const profiles: ProfileLikelihoodResult['profiles'] = {};

  const resolveBound = (name: string): { min: number; max: number } => {
    const explicit = bounds?.[name];
    if (explicit && Number.isFinite(explicit.min) && Number.isFinite(explicit.max) && explicit.min < explicit.max) {
      return explicit;
    }
    return parameterRange(parameters[name], rangeFactor);
  };

  const makeBranchGrid = (from: number, to: number, count: number): number[] => {
    if (count <= 0 || from === to) return [];
    const useLog = from > 0 && to > 0;
    const pts: number[] = [];
    for (let i = 1; i <= count; i++) {
      const frac = i / count;
      if (useLog) {
        pts.push(Math.exp(Math.log(from) + frac * (Math.log(to) - Math.log(from))));
      } else {
        pts.push(from + frac * (to - from));
      }
    }
    pts[pts.length - 1] = to;
    return pts;
  };

  for (const paramName of parameterNames) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const baseValue = parameters[paramName];
    const { min: loBound, max: hiBound } = resolveBound(paramName);
    const otherParams = nuisanceParameterNames.filter((n) => n !== paramName);
    const otherBounds = otherParams.map((n) => resolveBound(n));

    const evaluateAt = async (
      fixedVal: number,
      warmStart: Record<string, number>,
    ): Promise<{ cost: number; optParams: Record<string, number> }> => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      if (!reoptimize || otherParams.length === 0) {
        const overrides = { ...parameters, [paramName]: fixedVal };
        try {
          const result = await simulate(overrides);
          const data = validateSimulationData(result?.data, observables, `profile for "${paramName}"`);
          return { cost: computeSSR(data, experimentalData, observables), optParams: overrides };
        } catch (error) {
          if (signal?.aborted || isAbortError(error)) throw error;
          return { cost: Infinity, optParams: overrides };
        }
      }

      const decode = (x: number[]): Record<string, number> => {
        const overrides = { ...parameters, [paramName]: fixedVal };
        otherParams.forEach((n, i) => {
          const b = otherBounds[i];
          const raw = b.min > 0 && b.max > 0 ? Math.exp(x[i]) : x[i];
          overrides[n] = Math.min(b.max, Math.max(b.min, raw));
        });
        return overrides;
      };

      const objective = async (x: number[]): Promise<number> => {
        let penalty = 0;
        const overrides = { ...parameters, [paramName]: fixedVal };
        otherParams.forEach((n, i) => {
          const b = otherBounds[i];
          const raw = b.min > 0 && b.max > 0 ? Math.exp(x[i]) : x[i];
          if (!Number.isFinite(raw)) {
            penalty += 1e12;
            overrides[n] = warmStart[n];
          } else if (raw < b.min) {
            penalty += 1e6 * (1 + (b.min - raw) ** 2);
            overrides[n] = b.min;
          } else if (raw > b.max) {
            penalty += 1e6 * (1 + (raw - b.max) ** 2);
            overrides[n] = b.max;
          } else {
            overrides[n] = raw;
          }
        });
        if (penalty > 0) return penalty;
        try {
          const result = await simulate(overrides);
          const data = validateSimulationData(result?.data, observables, `profile for "${paramName}"`);
          return computeSSR(data, experimentalData, observables);
        } catch (error) {
          if (signal?.aborted || isAbortError(error)) throw error;
          return 1e12;
        }
      };

      const x0 = otherParams.map((n, i) => {
        const b = otherBounds[i];
        const v = Math.min(b.max, Math.max(b.min, warmStart[n]));
        return b.min > 0 && b.max > 0 ? Math.log(v) : v;
      });
      try {
        const optResult = await nelderMead(objective, x0, {
          maxEval: maxReoptEval,
          ftol: 1e-6,
          signal,
        });
        return { cost: optResult.value, optParams: decode(optResult.x) };
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) throw error;
        const fallback = { ...warmStart, [paramName]: fixedVal };
        try {
          const result = await simulate(fallback);
          const data = validateSimulationData(result?.data, observables, `profile for "${paramName}"`);
          return { cost: computeSSR(data, experimentalData, observables), optParams: fallback };
        } catch (fallbackError) {
          if (signal?.aborted || isAbortError(fallbackError)) throw fallbackError;
          return { cost: Infinity, optParams: fallback };
        }
      }
    };

    // Anchor at the MLE and walk outward along left & right branches with warm-starting
    // (matches ProfileLikelihood.jl / LikelihoodProfiler.jl continuation semantics).
    const nLeft = baseValue > loBound ? Math.max(1, Math.floor((nGrid - 1) / 2)) : 0;
    const nRight = baseValue < hiBound ? Math.max(1, nGrid - 1 - nLeft) : 0;
    const leftVals = makeBranchGrid(baseValue, loBound, nLeft);
    const rightVals = makeBranchGrid(baseValue, hiBound, nRight);

    const points: Array<{ val: number; cost: number }> = [{ val: baseValue, cost: baselineSSR }];
    completed++;
    onProgress?.(Math.min(completed, total), total);

    const bisectCrossing = async (
      inVal: number,
      outVal: number,
      inParams: Record<string, number>,
    ): Promise<{ val: number; cost: number }> => {
      let lo = inVal;
      let hi = outVal;
      let warm = inParams;
      let lastCost = threshold;
      const tol = 1e-4 * Math.max(1e-12, Math.abs(baseValue));
      const useLog = lo > 0 && hi > 0;
      for (let step = 0; step < crossingBisectionSteps; step++) {
        if (Math.abs(hi - lo) <= tol) break;
        const mid = useLog ? Math.exp(0.5 * (Math.log(lo) + Math.log(hi))) : 0.5 * (lo + hi);
        const res = await evaluateAt(mid, warm);
        lastCost = res.cost;
        if (Number.isFinite(res.cost) && res.cost <= threshold) {
          lo = mid;
          warm = res.optParams;
        } else {
          hi = mid;
        }
      }
      const crossingVal = useLog ? Math.exp(0.5 * (Math.log(lo) + Math.log(hi))) : 0.5 * (lo + hi);
      return { val: crossingVal, cost: Number.isFinite(lastCost) ? lastCost : threshold };
    };

    let ciLow: number | null = null;
    let warmLeft: Record<string, number> = { ...parameters };
    let prevLeftVal = baseValue;
    let prevLeftBelow = true;
    for (const val of leftVals) {
      const res = await evaluateAt(val, warmLeft);
      points.push({ val, cost: res.cost });
      if (ciLow === null && prevLeftBelow && (!Number.isFinite(res.cost) || res.cost > threshold)) {
        if (crossingBisectionSteps > 0) {
          const crossing = await bisectCrossing(prevLeftVal, val, warmLeft);
          ciLow = crossing.val;
          points.push(crossing);
        } else {
          ciLow = prevLeftVal;
        }
      }
      if (Number.isFinite(res.cost) && res.cost <= threshold) {
        warmLeft = res.optParams;
        prevLeftVal = val;
        prevLeftBelow = true;
      } else {
        prevLeftBelow = false;
      }
      completed++;
      onProgress?.(Math.min(completed, total), total);
    }

    let ciHigh: number | null = null;
    let warmRight: Record<string, number> = { ...parameters };
    let prevRightVal = baseValue;
    let prevRightBelow = true;
    for (const val of rightVals) {
      const res = await evaluateAt(val, warmRight);
      points.push({ val, cost: res.cost });
      if (ciHigh === null && prevRightBelow && (!Number.isFinite(res.cost) || res.cost > threshold)) {
        if (crossingBisectionSteps > 0) {
          const crossing = await bisectCrossing(prevRightVal, val, warmRight);
          ciHigh = crossing.val;
          points.push(crossing);
        } else {
          ciHigh = prevRightVal;
        }
      }
      if (Number.isFinite(res.cost) && res.cost <= threshold) {
        warmRight = res.optParams;
        prevRightVal = val;
        prevRightBelow = true;
      } else {
        prevRightBelow = false;
      }
      completed++;
      onProgress?.(Math.min(completed, total), total);
    }

    points.sort((a, b) => a.val - b.val);
    const grid = points.map((p) => p.val);
    const ssr = points.map((p) => p.cost);

    const finiteSsr = ssr.filter(Number.isFinite);
    if (finiteSsr.length === 0) {
      throw new AnalysisDataError(`Profile likelihood for "${paramName}" produced no finite SSR values.`);
    }
    const minSSR = Math.min(...finiteSsr);
    const maxSSR = Math.max(...finiteSsr);
    const flatTolerance = Math.max(chi2Delta * 0.01, 1e-12);
    const flat = maxSSR - minSSR <= flatTolerance;

    const lowerCrossed = ciLow !== null;
    const upperCrossed = ciHigh !== null;
    const lowerVal = lowerCrossed ? ciLow! : loBound;
    const upperVal = upperCrossed ? ciHigh! : hiBound;
    const ciGridRange = { lower: lowerVal, upper: upperVal };

    let ci: { lower: number; upper: number } | null = null;
    let ciStatus: ProfileCIStatus;
    if (lowerCrossed && upperCrossed) {
      ciStatus = 'bounded';
      ci = ciGridRange;
    } else if (!lowerCrossed && upperCrossed) {
      ciStatus = 'lower_grid_limited';
    } else if (lowerCrossed && !upperCrossed) {
      ciStatus = 'upper_grid_limited';
    } else {
      ciStatus = 'both_grid_limited';
    }

    let identifiability: 'identifiable' | 'practically_unidentifiable' | 'structurally_unidentifiable';
    if (ciStatus === 'bounded') {
      identifiability = 'identifiable';
    } else if (flat) {
      identifiability = 'structurally_unidentifiable';
    } else {
      identifiability = 'practically_unidentifiable';
    }

    profiles[paramName] = { grid, ssr, minSSR, ci, ciGridRange, ciStatus, flat, identifiability };
  }

  return { profiles, threshold, baselineSSR };
}
