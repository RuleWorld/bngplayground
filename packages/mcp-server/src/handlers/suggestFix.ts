import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleSuggestFix(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'suggest_fix',
        error: 'The legacy "suggest_fix" alias has been retired in BNG3 PR-P5.',
        diagnosis: 'Standalone legacy fix-suggestion alias was consolidated into diagnose_model and validate_model.',
        recovery: 'Use "diagnose_model" with include_fix_suggestions=true or "validate_model". See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['diagnose_model', 'validate_model'],
    });
}
