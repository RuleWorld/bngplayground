import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleAssessModelMaturity(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'assess_model_maturity',
        error: 'The legacy "assess_model_maturity" tool has been retired in BNG3 PR-P5.',
        diagnosis: 'Legacy full-profile alias was consolidated into "diagnose_model".',
        recovery: 'Use "diagnose_model" with include_maturity=true. See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['diagnose_model'],
    });
}
