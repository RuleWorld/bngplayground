import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleAnalyzeResiduals(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'analyze_residuals',
        error: 'The legacy "analyze_residuals" tool has been retired in BNG3 PR-P5.',
        diagnosis: 'Legacy full-profile alias was consolidated into "diagnose_model".',
        recovery: 'Use "diagnose_model" with include_residuals=true and experimental_data. See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['diagnose_model'],
    });
}
