import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleVerifyModel(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'verify_model',
        error: 'The legacy "verify_model" heuristic tool has been retired in BNG3 PR-P5.',
        diagnosis: 'Bounded TypeScript reachability heuristics were retired in favor of BNG3 native validation and simulation.',
        recovery: 'Use "validate_model" for model validity/compatibility and "simulate" + trace BPSL checks for trajectory properties. See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['validate_model', 'simulate'],
    });
}
