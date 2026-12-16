/**
 * Explicit migration guard for retired legacy ODE solvers (`rosenbrock23`, `rk45`, `webgpu_rk4`).
 *
 * Per BNG3 cutover rules, legacy solvers are NEVER silently mapped to `cvode`.
 * Callers must receive an explicit migration error explaining supported solvers.
 */

export const RETIRED_LEGACY_SOLVERS = ['rosenbrock23', 'rk45', 'webgpu_rk4'] as const;
export type RetiredLegacySolver = (typeof RETIRED_LEGACY_SOLVERS)[number];

const RETIRED_SOLVER_SET = new Set<string>(RETIRED_LEGACY_SOLVERS);

export class LegacySolverError extends Error {
  public readonly code = 'UNSUPPORTED_LEGACY_SOLVER';
  public readonly solver: string;

  constructor(solver: string) {
    super(
      `Solver "${solver}" has been retired and is no longer supported. ` +
      'Legacy ODE solvers (rosenbrock23, rk45, webgpu_rk4) are not silently mapped to CVODE; ' +
      'select "cvode", "cvode_sparse", "rk4", or "auto" instead.'
    );
    this.name = 'LegacySolverError';
    this.solver = solver;
  }
}

export function isRetiredLegacySolver(solver: string | undefined | null): solver is RetiredLegacySolver {
  return typeof solver === 'string' && RETIRED_SOLVER_SET.has(solver.trim().toLowerCase());
}

export function assertSupportedSolver(solver: string | undefined | null): void {
  if (isRetiredLegacySolver(solver)) {
    throw new LegacySolverError(solver.trim());
  }
}

export type SupportedFiniteSolver = 'auto' | 'cvode' | 'cvode_sparse' | 'rk4' | 'euler';

export function resolveSupportedFiniteSolver(
  solver?: string | null,
  sparse?: boolean,
): SupportedFiniteSolver {
  assertSupportedSolver(solver);
  if (solver === undefined || solver === null || solver.trim() === '') {
    return sparse ? 'cvode_sparse' : 'auto';
  }
  const normalized = solver.trim().toLowerCase();
  if (normalized === 'auto') return sparse ? 'cvode_sparse' : 'auto';
  if (normalized === 'cvode_sparse' || normalized === 'cvode_spgmr') return 'cvode_sparse';
  if (normalized === 'cvode' || normalized === 'cvode_auto' || normalized === 'cvode_jac') return 'cvode';
  if (normalized === 'rk4') return 'rk4';
  if (normalized === 'euler') return 'euler';
  throw new Error(
    `Unsupported ODE solver "${solver.trim()}". Supported solvers: auto, cvode, cvode_auto, cvode_jac, cvode_sparse, rk4, euler.`,
  );
}
