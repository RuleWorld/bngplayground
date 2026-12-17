import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleReduceModel(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'reduce_model',
        error: 'The legacy "reduce_model" heuristic tool has been retired in BNG3 PR-P5.',
        diagnosis: 'Legacy regularized model-pruning heuristics were retired; calibration and identifiability use BNG3.',
        recovery: 'Use "fit_parameters", "identifiability_analysis", and "edit_model". See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['fit_parameters', 'identifiability_analysis', 'edit_model'],
    });
}
