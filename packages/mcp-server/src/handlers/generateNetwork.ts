import { ToolArgs, ToolResult } from '../types/index.js';
import { generateNetworkArgsSchema } from '../schemas/index.js';
import { createToolErrorResult, createToolResult, parseArgs, applyNetworkOptions, parseModelOrThrow } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeGenerateNetwork } from '../bng3NodeClient.js';

function parseNetSpeciesAndReactions(netText: string) {
    const speciesByIdx = new Map<number, string>();
    const species: Array<{ name: string; initialConcentration: number; initialExpression?: string }> = [];
    const reactions: Array<{ reactants: string[]; products: string[]; rate: string; rateConstant: number; name?: string }> = [];
    let section: 'none' | 'species' | 'reactions' = 'none';

    for (const rawLine of netText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const lower = line.toLowerCase();
        if (lower === 'begin species') { section = 'species'; continue; }
        if (lower === 'begin reactions') { section = 'reactions'; continue; }
        if (lower.startsWith('end ')) { section = 'none'; continue; }

        if (section === 'species') {
            const parts = line.replace(/#.*$/, '').trim().split(/\s+/);
            if (parts.length >= 3) {
                const idx = Number(parts[0]);
                const name = parts[1];
                const conc = Number(parts[2]);
                if (Number.isFinite(idx) && name) {
                    speciesByIdx.set(idx, name);
                    species.push({
                        name,
                        initialConcentration: Number.isFinite(conc) ? conc : 0,
                        initialExpression: parts.slice(2).join(' '),
                    });
                }
            }
        } else if (section === 'reactions') {
            const hashIdx = line.indexOf('#');
            const ruleName = hashIdx >= 0 ? line.slice(hashIdx + 1).trim() : undefined;
            const body = (hashIdx >= 0 ? line.slice(0, hashIdx) : line).trim();
            const parts = body.split(/\s+/);
            if (parts.length >= 4) {
                const rIds = parts[1].split(',').map((s) => Number(s.trim())).filter((n) => n > 0);
                const pIds = parts[2].split(',').map((s) => Number(s.trim())).filter((n) => n > 0);
                const rate = parts.slice(3).join(' ');
                const numericRate = Number(rate);
                reactions.push({
                    reactants: rIds.map((idx) => speciesByIdx.get(idx) ?? `S${idx}`),
                    products: pIds.map((idx) => speciesByIdx.get(idx) ?? `S${idx}`),
                    rate,
                    rateConstant: Number.isFinite(numericRate) ? numericRate : 0,
                    ...(ruleName ? { name: ruleName } : {}),
                });
            }
        }
    }
    return { species, reactions };
}

export async function handleGenerateNetwork(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('generate_network', generateNetworkArgsSchema, args);
        const model = applyNetworkOptions(parseModelOrThrow(parsedArgs.code), parsedArgs);
        const netRes = await bng3NodeGenerateNetwork(parsedArgs.code, {
            maxSpecies: parsedArgs.max_agents,
            maxReactions: parsedArgs.max_reactions,
            maxIterations: parsedArgs.max_iterations,
            maxAgg: parsedArgs.max_agg,
        });
        const parsed = parseNetSpeciesAndReactions(netRes.netText);
        return createToolResult({
            ...model,
            species: parsed.species.length > 0 ? parsed.species : model.species,
            reactions: parsed.reactions,
            provenance: netRes.provenance,
        });
    } catch (error: any) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolErrorResult(structured);
    }
}
