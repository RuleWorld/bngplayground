import type { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleSuggestAnnotations(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'suggest_annotations',
        error: 'The legacy "suggest_annotations" tool has been retired in BNG3 PR-P5.',
        diagnosis: 'Legacy full-profile alias was consolidated into "export_model".',
        recovery: 'Use "export_model" with format="annotations". See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['export_model'],
    });
}
