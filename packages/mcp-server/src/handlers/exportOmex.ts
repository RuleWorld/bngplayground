import type { ToolArgs, ToolResult } from '../types/index.js';
import { exportOmexArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeInterchangeExport } from '../bng3NodeClient.js';

export async function handleExportOmex(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('export_omex', exportOmexArgsSchema, args);
        const exported = await bng3NodeInterchangeExport(parsedArgs.code, 'omex', {
            model_name: parsedArgs.model_name ?? 'model',
            include_metadata: true,
            include_sbml: false,
            simulation_options: {
                method: parsedArgs.method ?? 'ode',
                t_start: 0,
                t_end: parsedArgs.t_end ?? 100,
                n_steps: parsedArgs.n_steps ?? 100,
            },
            ...(parsedArgs.metadata ? {
                metadata: {
                    title: parsedArgs.metadata.title,
                    creators: parsedArgs.metadata.creators,
                    description: parsedArgs.metadata.description,
                    created: new Date().toISOString(),
                },
            } : {}),
        });

        const archive = exported.archive ?? new Uint8Array(0);
        const base64 = Buffer.from(archive).toString('base64');

        return createToolResult({
            archive_base64: base64,
            format: 'COMBINE/OMEX',
            size_bytes: archive.length,
            contents: exported.files.map((f) => f.path),
            provenance: exported.provenance,
        });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
