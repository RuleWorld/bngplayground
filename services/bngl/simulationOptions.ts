import type { BNGLModel, SimulationOptions, SimulationPhase } from '../../types';

const DEFAULT_TIMECOURSE = { t_end: 100, n_steps: 100 };

/**
 * For multi-phase ODE models (like Hat_2016), aggregate all phases for UI display.
 * NOTE: This is intended for UI total time calculation only. Actual simulation
 * execution must run phases separately to handle parameter/concentration changes.
 * Returns a synthetic phase with cumulative t_end and total n_steps.
 */
function aggregateOdePhases(phases: SimulationPhase[]): SimulationPhase | undefined {
  const odePhases = phases.filter((p) => p.method === 'ode');
  if (odePhases.length === 0) return undefined;

  // For single phase, return as-is
  if (odePhases.length === 1) return odePhases[0];

  // For multiple phases, aggregate:
  // - sum all t_end values (cumulative time)
  // - sum all n_steps (total output points from all phases)
  let cumulative_t_end = 0;
  let total_n_steps = 0;
  let atol: number | undefined;
  let rtol: number | undefined;

  for (const phase of odePhases) {
    cumulative_t_end += phase.t_end ?? 0;
    total_n_steps += phase.n_steps ?? 100; // default 100 per phase
    // Use the tightest tolerance across all phases
    if (phase.atol !== undefined && (atol === undefined || phase.atol < atol)) {
      atol = phase.atol;
    }
    if (phase.rtol !== undefined && (rtol === undefined || phase.rtol < rtol)) {
      rtol = phase.rtol;
    }
  }

  return {
    method: 'ode',
    t_end: cumulative_t_end,
    n_steps: total_n_steps,
    ...(atol !== undefined ? { atol } : {}),
    ...(rtol !== undefined ? { rtol } : {}),
  };
}

function pickPhase(model: BNGLModel, method: SimulationOptions['method']): SimulationPhase | undefined {
  const phases = model.simulationPhases ?? [];
  if (phases.length === 0) return undefined;

  if (method === 'ode') {
    // Aggregate all ODE phases for multi-phase models
    return aggregateOdePhases(phases);
  }

  if (method === 'ssa' || method === 'pla' || method === 'psa' || method === 'nf' || method === 'nfsim') {
    const exact = phases.find((p) => p.method === method);
    return exact ?? phases[0];
  }

  // method === 'default': pick the first authored phase (BNG interprets phases in order).
  return phases[0];
}

/**
 * Resolves 'default' (Auto) method to the actual method specified in the model.
 * If model has multiple phases, returns the method of the first phase.
 * If no phases, defaults to 'ode'.
 */
export function resolveAutoMethod(model: BNGLModel, method: SimulationOptions['method']): 'ode' | 'ssa' | 'pla' | 'psa' | 'nf' | 'nfsim' {
  if (method !== 'default') return method as any; // caller is responsible for passing valid string

  const phases = model.simulationPhases ?? [];
  if (phases.length > 0) {
    const firstMethod = phases[0].method;
    if (firstMethod === 'nf' || firstMethod === 'nfsim' || firstMethod === 'ssa' || firstMethod === 'pla' || firstMethod === 'psa' || firstMethod === 'ode') {
      return firstMethod;
    }
  }

  // Default fallback
  return 'ode';
}

/**
 * Resolves and constructs the complete simulation configuration options for a parsed BNGL model.
 *
 * This function extracts, aggregates, and prioritizes simulation settings across several potential
 * sources in the following strict order of precedence (highest to lowest):
 * 1. Explicit properties passed in the `overrides` argument.
 * 2. Authored configurations from the appropriate `SimulationPhase` within the model (e.g. `t_end`, `n_steps`, tolerances).
 * 3. Fallback options defined globally under the model's top-level `simulationOptions`.
 * 4. Hardcoded system defaults (e.g., `t_end = 100`, `n_steps = 100`).
 *
 * Special Behaviors:
 * - When `method` is set to `'ode'`, it aggregates all ODE simulation phases present in the model's
 *   `simulationPhases` to compute a cumulative end-time (`t_end`), summed steps (`n_steps`), and compiles the
 *   tightest tolerances (`atol` and `rtol`) across those phases.
 * - For stochastic and network-free simulation methods (e.g. `'ssa'`, `'pla'`, `'nf'`, `'nfsim'`), it identifies and extracts
 *   the exact authored phase corresponding to that method, falling back to the first available phase if not found.
 * - Integrates support for advanced parameters including random seeds (`seed`), ODE solvers (`solver`), and steady-state
 *   options (`steadyState`, `steadyStateTolerance`, `steadyStateWindow`), along with `strictFunctionalRates` checks.
 *
 * @invariant Must remain free of browser APIs (browser-API-free) to allow clean server-side execution.
 *
 * @param model - The fully parsed BNGL model representation of type `BNGLModel`.
 * @param method - The target simulation method (e.g. `'ode'`, `'ssa'`, `'nfsim'`, `'default'`).
 * @param overrides - Optional dictionary containing partial overrides to enforce on the final options.
 * @returns A fully populated `SimulationOptions` configuration object ready for solver initialization.
 */
export function getSimulationOptionsFromParsedModel(
  model: BNGLModel,
  method: SimulationOptions['method'],
  overrides?: Partial<SimulationOptions>
): SimulationOptions {
  const phase = pickPhase(model, method);

  const fallbackFromModelOptions = model.simulationOptions ?? {};
  const t_end =
    overrides?.t_end ??
    phase?.t_end ??
    (typeof fallbackFromModelOptions.t_end === 'number' ? fallbackFromModelOptions.t_end : undefined) ??
    DEFAULT_TIMECOURSE.t_end;

  const n_steps =
    overrides?.n_steps ??
    phase?.n_steps ??
    (typeof fallbackFromModelOptions.n_steps === 'number' ? fallbackFromModelOptions.n_steps : undefined) ??
    DEFAULT_TIMECOURSE.n_steps;

  const atol = overrides?.atol ?? phase?.atol ?? (typeof fallbackFromModelOptions.atol === 'number' ? fallbackFromModelOptions.atol : undefined);
  const rtol = overrides?.rtol ?? phase?.rtol ?? (typeof fallbackFromModelOptions.rtol === 'number' ? fallbackFromModelOptions.rtol : undefined);

  const options: SimulationOptions = {
    method,
    t_end,
    n_steps,
    ...(overrides?.seed !== undefined ? { seed: overrides.seed } : {}),
    ...(atol !== undefined ? { atol } : {}),
    ...(rtol !== undefined ? { rtol } : {}),
    ...(overrides?.solver ? { solver: overrides.solver } : {}),
    ...(overrides?.maxSteps ? { maxSteps: overrides.maxSteps } : {}),
    ...(overrides?.steadyState ? { steadyState: overrides.steadyState } : {}),
    ...(overrides?.steadyStateTolerance ? { steadyStateTolerance: overrides.steadyStateTolerance } : {}),
    ...(overrides?.steadyStateWindow ? { steadyStateWindow: overrides.steadyStateWindow } : {}),
    ...(overrides?.includeSpeciesData !== undefined ? { includeSpeciesData: overrides.includeSpeciesData } : {}),
    ...(overrides?.includeExpandedNetwork !== undefined ? { includeExpandedNetwork: overrides.includeExpandedNetwork } : {}),
    ...(overrides?.strictFunctionalRates !== undefined ? { strictFunctionalRates: overrides.strictFunctionalRates } : {}),
  };

  return options;
}
