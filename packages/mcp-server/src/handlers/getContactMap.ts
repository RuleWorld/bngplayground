import { ToolArgs, ToolResult, ContactMap, MCPErrorResult } from '../types/index.js';
import { getContactMapArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeExportText, getBng3NodeProvenance } from '../bng3NodeClient.js';

export async function handleGetContactMap(args: ToolArgs): Promise<ToolResult<ContactMap | MCPErrorResult>> {
    try {
        const parsedArgs = parseArgs('get_contact_map', getContactMapArgsSchema, args);
        const [jsonText, provenance] = await Promise.all([
            bng3NodeExportText(parsedArgs.code, 'contactmap', { outputFormat: 'json' }),
            getBng3NodeProvenance(),
        ]);
        const contactMap = JSON.parse(jsonText) as ContactMap;
        return createToolResult({ ...contactMap, provenance });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
