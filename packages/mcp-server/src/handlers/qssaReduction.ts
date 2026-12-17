import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleQssaReduction(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'qssa_reduction',
        error: 'The legacy "qssa_reduction" heuristic tool has been retired in BNG3 PR-P5.',
        diagnosis: 'Legacy TypeScript QSSA pre-reduction was retired in favor of BNG3 stiff CVODE integration.',
        recovery: 'Run "simulate" with method="ode" (CVODE) or inspect stiffness via "diagnose_model". See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['simulate', 'diagnose_model'],
    });
}
