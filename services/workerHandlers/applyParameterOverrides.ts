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
function isSafeRecordKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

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

  const parameterOverrides = new Map<string, number>();
  const speciesOverrides = new Map<string, number>();
  const compartmentOverrides = new Map<string, number>();

  for (const [key, value] of entries) {
    if (!isSafeRecordKey(key)) continue;
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      parameterOverrides.set(key, value);
    } else if (speciesNames.has(key)) {
      speciesOverrides.set(key, value);
    } else if (compartmentNames.has(key)) {
      compartmentOverrides.set(key, value);
    } else {
      parameterOverrides.set(key, value);
    }
  }

  return {
    ...(parameterOverrides.size > 0 ? { parameterOverrides: Object.fromEntries(parameterOverrides) } : {}),
    ...(speciesOverrides.size > 0 ? { speciesOverrides: Object.fromEntries(speciesOverrides) } : {}),
    ...(compartmentOverrides.size > 0 ? { compartmentOverrides: Object.fromEntries(compartmentOverrides) } : {}),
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
