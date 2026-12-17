import { ToolArgs, ToolResult } from '../types/index.js';
import { parseBnglArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeExportText, bng3NodeOpenSession, getBng3NodeProvenance } from '../bng3NodeClient.js';

export async function handleParseBngl(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('parse_bngl', parseBnglArgsSchema, args);
        let sessionResp;
        try {
            sessionResp = await bng3NodeOpenSession(parsedArgs.code);
        } catch {
            sessionResp = undefined;
        }

        if (sessionResp && !sessionResp.ok) {
            const errors = (sessionResp.diagnostics ?? []).map((d) => ({
                line: d.line ?? 1,
                column: d.column ?? 0,
                message: d.message,
            }));
            return createToolResult({
                success: false,
                errors,
                provenance: sessionResp.provenance,
            });
        }

        const model = parseModelOrThrow(parsedArgs.code);
        const provenance = sessionResp?.provenance ?? (await getBng3NodeProvenance());
        const result = {
            success: true,
            model,
            errors: [] as Array<{ line: number; column: number; message: string }>,
        };

        try {
            const regText = await bng3NodeExportText(parsedArgs.code, 'regulatory', { outputFormat: 'json', generateNetwork: false });
            const regRaw = JSON.parse(regText) as {
                nodes?: Array<{ id: string; label?: string; type?: string }>;
                edges?: Array<{ source: string; target: string; effect?: number }>;
            };
            const rinfText = await bng3NodeExportText(parsedArgs.code, 'rinf', { outputFormat: 'json', generateNetwork: false });
            const rinfRaw = JSON.parse(rinfText) as {
                nodes?: Array<{ id: number; label?: string }>;
                edges?: Array<{ sourceRule?: number; targetRule?: number; source?: number; target?: number; mediatingSpecies?: string }>;
            };
            return createToolResult({
                ...result,
                provenance,
                regulatoryGraph: regRaw?.nodes && regRaw?.edges ? {
                    nodes: regRaw.nodes.map((n) => ({
                        id: String(n.id),
                        type: n.type === 'rule' ? 'rule' as const : 'atom' as const,
                        label: String(n.label ?? n.id),
                    })),
                    edges: regRaw.edges.map((e) => ({
                        from: String(e.source),
                        to: String(e.target),
                        edgeType: ((e.effect ?? 0) >= 0 ? 'produces' : 'consumes') as 'produces' | 'consumes',
                    })),
                } : undefined,
                influenceGraph: rinfRaw?.nodes && rinfRaw?.edges ? {
                    nodes: rinfRaw.nodes.map((n, idx) => ({
                        ruleIndex: Number(n.id ?? idx),
                        ruleName: String(n.label ?? `Rule_${idx + 1}`),
                        ruleExpression: String(n.label ?? `Rule_${idx + 1}`),
                    })),
                    edges: rinfRaw.edges.map((e) => ({
                        sourceRuleIndex: Number(e.sourceRule ?? e.source ?? 0),
                        targetRuleIndex: Number(e.targetRule ?? e.target ?? 0),
                        activation: 1 as const,
                        inhibition: -1 as const,
                        reasons: [e.mediatingSpecies ? `Mediating species: ${e.mediatingSpecies}` : 'Rule influence'],
                    })),
                } : undefined,
            });
        } catch {
            // Fall back to base parse result if graph export fails on incomplete snippets
        }
        return createToolResult({ ...result, provenance });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
