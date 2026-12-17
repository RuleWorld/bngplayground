import { describe, expect, it } from 'vitest';

import {
  RETIRED_MCP_TOOLS,
  fullToolNames,
  getToolDefinitions,
  getToolNames,
  resolveToolProfile,
  stableToolNames,
} from '../src/index.js';

const EXPECTED_STABLE_TOOLS = [
  'parse_bngl', 'generate_network', 'simulate', 'parameter_scan', 'validate_model', 'get_contact_map',
  'fit_parameters', 'import_petab',
  'sobol_sensitivity', 'identifiability_analysis', 'bayesian_inference', 'optimal_experiment', 'compute_fim',
  'edit_model', 'diagnose_model', 'explain_model',
  'bifurcation_analysis', 'temporal_analysis', 'symbolic_steady_state', 'compare_models',
  'check_hysteresis', 'check_phase_handoff',
  'pkpd', 'perturbation_screen', 'dose_response', 'first_passage_time',
  'lna_analysis', 'reaction_information_flow',
  'export_model', 'query_pathway_commons', 'search_models',
].sort();

const EXPECTED_FULL_ONLY = [
  'export_omex', 'export_sbml', 'export_sedml',
].sort();

describe('MCP tool registry profiles', () => {
  it('derives the stable profile from one declarative inventory', () => {
    expect([...stableToolNames].sort()).toEqual(EXPECTED_STABLE_TOOLS);
    expect(stableToolNames).toHaveLength(31);
    expect(getToolDefinitions('stable').every((definition) => definition.outputSchema)).toBe(true);
  });

  it('keeps export aliases in full without removing stable tools or exposing retired legacy tools', () => {
    expect(fullToolNames).toHaveLength(34);
    expect([...fullToolNames].sort()).toEqual([...stableToolNames, ...EXPECTED_FULL_ONLY].sort());
    expect(EXPECTED_FULL_ONLY.every((name) => !stableToolNames.includes(name))).toBe(true);
    expect(getToolNames('full')).toEqual(fullToolNames);
    for (const retired of Object.keys(RETIRED_MCP_TOOLS)) {
      expect(fullToolNames).not.toContain(retired);
    }
  });

  it('defaults to stable and rejects unknown profile values', () => {
    expect(resolveToolProfile(undefined)).toBe('stable');
    expect(resolveToolProfile('full')).toBe('full');
    expect(() => resolveToolProfile('experimental')).toThrow(/stable|full/);
  });
});
