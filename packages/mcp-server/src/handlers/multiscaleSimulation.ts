import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolErrorResult } from '../services/engine.js';

export async function handleMultiscaleSimulation(_args: ToolArgs): Promise<ToolResult<any>> {
    return createToolErrorResult({
        code: 'UNSUPPORTED_LEGACY_TOOL',
        tool: 'multiscale_simulation',
        error: 'The legacy "multiscale_simulation" tool has been retired in BNG3 PR-P5.',
        diagnosis: 'Experimental TypeScript agent/extracellular multiscale simulation was retired in the BNG3 cutover.',
        recovery: 'Use "simulate" for compartmental ODE/SSA/NFsim models. See docs/MCP_MIGRATION_v1.md.',
        severity: 'fatal',
        relatedTools: ['simulate'],
    });
}
