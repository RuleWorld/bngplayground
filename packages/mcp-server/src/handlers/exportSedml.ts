import type { ToolArgs, ToolResult } from '../types/index.js';
import { exportSedmlArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeInterchangeExport } from '../bng3NodeClient.js';

export async function handleExportSedml(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('export_sedml', exportSedmlArgsSchema, args);
        const exported = await bng3NodeInterchangeExport(parsedArgs.code, 'sedml', {
            method: parsedArgs.method ?? 'ode',
            t_end: parsedArgs.t_end ?? 100,
            n_steps: parsedArgs.n_steps ?? 100,
            t_start: parsedArgs.t_start ?? 0,
            ...(parsedArgs.observables ? { observables: parsedArgs.observables } : {}),
            model_name: parsedArgs.model_name ?? 'model',
            model_source: parsedArgs.model_source ?? 'model.bngl',
            ...(parsedArgs.atol !== undefined ? { atol: parsedArgs.atol } : {}),
            ...(parsedArgs.rtol !== undefined ? { rtol: parsedArgs.rtol } : {}),
        });

        return createToolResult({
            sedml: exported.text,
            format: 'SED-ML L1V4',
            size: exported.text.length,
            provenance: exported.provenance,
        });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
