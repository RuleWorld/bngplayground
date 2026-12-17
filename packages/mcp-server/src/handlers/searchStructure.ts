import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleSearchStructure(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'search_structure',
        error: 'The legacy "search_structure" heuristic tool has been retired in BNG3 PR-P5.',
        diagnosis: 'Legacy TypeScript rule-enumeration structure search was retired.',
        recovery: 'Use "edit_model" + "fit_parameters" / "bayesian_inference" or "search_models" for RuleHub discovery. See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['edit_model', 'fit_parameters', 'search_models'],
    });
}
