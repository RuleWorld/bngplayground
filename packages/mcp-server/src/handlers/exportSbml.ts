import type { ToolArgs, ToolResult } from '../types/index.js';
import { exportSbmlArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeInterchangeExport } from '../bng3NodeClient.js';

export async function handleExportSbml(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('export_sbml', exportSbmlArgsSchema, args);
        const exported = await bng3NodeInterchangeExport(parsedArgs.code, 'sbml', {
            networks_export: true,
        });

        return createToolResult({
            xml: exported.text,
            format: 'SBML Level 3 Version 2 (BNG3)',
            isNetworkExpanded: true,
            size: exported.text.length,
            note: 'Exported via BNG3 native SBML writer.',
            provenance: exported.provenance,
        });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
