import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { ToolArgs, ToolResult } from '../types/index.js';
import { simulateArgsSchema } from '../schemas/index.js';
import { createToolErrorResult, createToolResult, parseArgs, buildSimulationOptions } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { assertSupportedMcpSolver, bng3NodeSimulate } from '../bng3NodeClient.js';

function throwIfAborted(signal?: AbortSignal): void {
    if (!signal?.aborted) return;
    const error = new Error('Simulation request was cancelled.');
    error.name = 'AbortError';
    throw error;
}

export async function handleSimulate(args: ToolArgs, signal?: AbortSignal): Promise<ToolResult<any>> {
    const parsedArgs = parseArgs('simulate', simulateArgsSchema, args);
    try {
        throwIfAborted(signal);
        let code = '';
        if (parsedArgs.file !== undefined) {
            const baseDir = process.cwd();
            const resolvedPath = resolve(baseDir, parsedArgs.file);
            const safeBase = baseDir.endsWith(sep) ? baseDir : baseDir + sep;

            // SECURITY: Validate boundaries to prevent path traversal
            if (!resolvedPath.startsWith(safeBase) && resolvedPath !== baseDir) {
                throw new Error(`Access denied: Invalid file path`);
            }
            code = readFileSync(resolvedPath, 'utf-8');
        } else {
            code = parsedArgs.code ?? '';
        }

        const simulationOptions = buildSimulationOptions(parsedArgs);
        assertSupportedMcpSolver(simulationOptions.solver);
        const outputMode = parsedArgs.output_mode ?? 'full';
        const includeSpeciesData = outputMode === 'observables_only'
            ? false
            : (parsedArgs.include_species_data ?? false);

        throwIfAborted(signal);
        const simResult = await bng3NodeSimulate(code, {
            method: simulationOptions.method,
            solver: simulationOptions.solver,
            t_end: simulationOptions.t_end,
            n_steps: simulationOptions.n_steps,
            atol: simulationOptions.atol,
            rtol: simulationOptions.rtol,
            max_steps: simulationOptions.maxSteps,
            max_events: parsedArgs.max_events,
            seed: simulationOptions.seed,
            sparse: simulationOptions.sparse,
            includeSpeciesData,
            includeExpandedNetwork: false,
            recordFirings: parsedArgs.record_firings,
            maxFiringEvents: parsedArgs.max_firing_events,
            maxSpecies: parsedArgs.max_agents,
            maxReactions: parsedArgs.max_reactions,
            maxIterations: parsedArgs.max_iterations,
            maxAgg: parsedArgs.max_agg,
            ...(parsedArgs.method === 'default' ? { authoredActions: true } : {}),
        });
        throwIfAborted(signal);

        const payload = {
            headers: simResult.headers,
            data: simResult.data,
            ...(simResult.dataBySuffix ? { dataBySuffix: simResult.dataBySuffix } : {}),
            ...(includeSpeciesData && simResult.speciesHeaders ? { speciesHeaders: simResult.speciesHeaders } : {}),
            ...(includeSpeciesData && simResult.speciesData ? { speciesData: simResult.speciesData } : {}),
            ...(simResult.terminalState ? { terminalState: simResult.terminalState } : {}),
            provenance: simResult.provenance,
            ...(Array.isArray(simResult.warnings) && simResult.warnings.length > 0 ? { warnings: simResult.warnings } : {}),
        };

        if (simResult.truncated || simResult.reachedRequestedEnd === false) {
            const lastRow = payload.data.at(-1);
            return createToolErrorResult({
                success: false,
                stage: 'simulation',
                error: simResult.truncationReason ?? 'SIMULATION_TRUNCATED',
                message: `Simulation stopped at t=${simResult.lastValidTime ?? lastRow?.time ?? 0} before requested t_end=${simulationOptions.t_end}.`,
                solver: simulationOptions.solver,
                requested_end_time: simulationOptions.t_end,
                last_time: simResult.lastValidTime ?? (typeof lastRow?.time === 'number' ? lastRow.time : null),
                partial_result: payload,
            });
        }
        return createToolResult(payload);
    } catch (error: any) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolErrorResult(structured);
    }
}
