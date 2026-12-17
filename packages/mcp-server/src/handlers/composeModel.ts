import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleComposeModel(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'compose_model',
        error: 'The legacy "compose_model" tool has been retired in BNG3 PR-P5.',
        diagnosis: 'Legacy NLP/INDRA model composition alias was removed from the MCP surface.',
        recovery: 'Author BNGL directly or use "edit_model" (including add_statement) and validate with "validate_model". See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['edit_model', 'validate_model'],
    });
}
