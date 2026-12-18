import type { BNGLModel } from '../../types';
import { analyzePreparedModelUpdate, updatePreparedModel } from '../bngl/preparedModel';

/** Whole-token check retained for callers that need identifier matching. */
export function expressionReferencesAny(expr: string, names: Set<string>): boolean {
  if (names.size === 0) return false;
  const tokens = expr.match(/[A-Za-z_][A-Za-z0-9_]*/g);
  return !!tokens?.some((token) => names.has(token));
}

/** Whether numeric updates can reuse the currently expanded topology. */
export function canReuseExpandedNetworkForOverrides(
  model: BNGLModel,
  overrides: Record<string, number>,
): boolean {
  return !analyzePreparedModelUpdate(model, overrides).topologyMayChange;
}

export interface PartitionedOverrides {
  parameterOverrides?: Record<string, number>;
  speciesOverrides?: Record<string, number>;
  compartmentOverrides?: Record<string, number>;
}

/**
 * Split a unified numeric override map into BNG3's distinct parameter,
 * seed-species, and compartment override buckets.
 *
 * When a key matches both a parameter and a species name, parameters win
 * (matching ParameterScanTab's disambiguation rule). Unrecognized keys stay
 * in `parameterOverrides` so BNG3 still rejects typos explicitly.
 */
export function partitionModelOverrides(
  model: BNGLModel,
  overrides?: Record<string, number>,
): PartitionedOverrides {
  if (!overrides) return {};
  const entries = Object.entries(overrides);
  if (entries.length === 0) return {};

  const params = model.parameters ?? {};
  const speciesNames = new Set((model.species ?? []).map((s) => s.name));
  const compartmentNames = new Set((model.compartments ?? []).map((c) => c.name));

  let parameterOverrides: Record<string, number> | undefined;
  let speciesOverrides: Record<string, number> | undefined;
  let compartmentOverrides: Record<string, number> | undefined;

  for (const [key, value] of entries) {
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      (parameterOverrides ??= {})[key] = value;
    } else if (speciesNames.has(key)) {
      (speciesOverrides ??= {})[key] = value;
    } else if (compartmentNames.has(key)) {
      (compartmentOverrides ??= {})[key] = value;
    } else {
      (parameterOverrides ??= {})[key] = value;
    }
  }

  return {
    ...(parameterOverrides ? { parameterOverrides } : {}),
    ...(speciesOverrides ? { speciesOverrides } : {}),
    ...(compartmentOverrides ? { compartmentOverrides } : {}),
  };
}

/** Compatibility wrapper; parameter update semantics live in the engine. */
export function applyParameterOverrides(
  cached: BNGLModel,
  overrides: Record<string, number>,
): BNGLModel {
  if (!overrides || Object.keys(overrides).length === 0) return cached;
  return updatePreparedModel(cached, overrides).model;
}
