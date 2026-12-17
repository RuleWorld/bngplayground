import { computeFirstPassageTimes } from '../../../../services/analysis/FirstPassageTime.ts';
import type { ToolArgs, ToolResult } from '../types/index.js';
import { firstPassageTimeArgsSchema } from '../schemas/index.js';
import {
    createToolResult,
    parseArgs,
    parseModelOrThrow,
} from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeOpenSession, bng3NodeSimulate } from '../bng3NodeClient.js';

/**
 * first_passage_time
 *
 * From an SSA trajectory ensemble, compute first-passage-time distributions
 * for any set of above/below threshold conditions on declared observables.
 *
 * Engine entry point: `computeFirstPassageTimes(config)` from
 * `packages/engine/src/services/analysis/FirstPassageTime.ts` (already
 * exported from the engine barrel at line 238 of packages/engine/src/index.ts).
 *
 * The engine function is pure (takes raw trajectory data, no simulator
 * dependency). The handler's work is:
 *   1. Validate thresholds reference real observables.
 *   2. Run N seeded SSA trajectories.
 *   3. Reshape the SSA output into the function's expected layout.
 *   4. Call computeFirstPassageTimes.
 *
 * Serial SSA for n_trajectories ≤ 100 on a ~10-species model finishes in
 * seconds. For larger ensembles the handler should route through BnglWorkerPool;
 * that routing is deferred to a follow-up (the worker-pool API is
 * browser-worker-coupled and the MCP server runs in Node).
 */
export async function handleFirstPassageTime(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('first_passage_time', firstPassageTimeArgsSchema, args);

        if (!parsedArgs.code || parsedArgs.code.trim() === '') {
            return createToolResult(structureError(
                new Error('Model code must be a non-empty string.'),
            ));
        }

        if (parsedArgs.t_end <= 0) {
            return createToolResult(structureError(
                new Error('t_end must be positive.'),
            ));
        }

        if (parsedArgs.n_steps <= 0) {
            return createToolResult(structureError(
                new Error('n_steps must be positive.'),
            ));
        }

        if (parsedArgs.n_trajectories <= 0) {
            return createToolResult(structureError(
                new Error('n_trajectories must be positive.'),
            ));
        }

        if (!parsedArgs.thresholds || parsedArgs.thresholds.length === 0) {
            return createToolResult(structureError(
                new Error('thresholds must be a non-empty array.'),
            ));
        }

        if (parsedArgs.n_trajectories > 500) {
            return createToolResult(structureError(
                new Error('n_trajectories > 500 not supported by this handler (serial SSA). ' +
                          'Split the request or use the UI-side worker-pool path.'),
            ));
        }

        const sessionCheck = await bng3NodeOpenSession(parsedArgs.code);
        if (!sessionCheck.ok) {
            const errMsg = sessionCheck.error?.message
                ?? sessionCheck.diagnostics?.map((d) => d.message).join('; ')
                ?? 'Syntax or model parse error';
            throw new Error(`BNGL parse failed: ${errMsg}`);
        }

        const model = parseModelOrThrow(parsedArgs.code);

        if ((model.reactionRules?.length ?? 0) === 0 && (model.reactions?.length ?? 0) === 0) {
            return createToolResult(structureError(
                new Error('Model has no reactions — cannot run SSA simulation for first passage time'),
            ));
        }

        const requiredObs = new Set(parsedArgs.thresholds.map((t) => t.observable));
        const modelObsNames = new Set((model.observables ?? []).map((o) => o.name));
        const missing = [...requiredObs].filter((o) => !modelObsNames.has(o));
        if (missing.length > 0) {
            return createToolResult(structureError(
                new Error(`Thresholds reference observables not in model: ${missing.join(', ')}`),
            ));
        }

        const baseSeed = parsedArgs.seed ?? 42;
        const trajectories: Array<{ times: number[]; values: Record<string, number[]> }> = [];
        let nFailed = 0;

        for (let i = 0; i < parsedArgs.n_trajectories; i++) {
            try {
                const simResult = await bng3NodeSimulate(parsedArgs.code, {
                    method: 'ssa',
                    t_end: parsedArgs.t_end,
                    n_steps: parsedArgs.n_steps,
                    seed: baseSeed + i,
                    includeSpeciesData: false,
                    includeExpandedNetwork: false,
                });

                const times = simResult.data.map((d) => Number(d.time));
                const values: Record<string, number[]> = {};
                for (const obsName of requiredObs) {
                    values[obsName] = simResult.data.map((d) => Number(d[obsName] ?? NaN));
                }
                trajectories.push({ times, values });
            } catch {
                nFailed++;
            }
        }

        if (trajectories.length === 0) {
            return createToolResult(structureError(
                new Error(`All ${parsedArgs.n_trajectories} SSA trajectories failed.`),
            ));
        }

        const distributions = computeFirstPassageTimes({
            trajectories,
            thresholds: parsedArgs.thresholds,
        });

        return createToolResult({
            summary: {
                nTrajectoriesRequested: parsedArgs.n_trajectories,
                nTrajectoriesSuccessful: trajectories.length,
                nTrajectoriesFailed: nFailed,
                nThresholds: parsedArgs.thresholds.length,
            },
            distributions: distributions.map((d) => ({
                label: d.label,
                observable: d.observable,
                threshold: d.threshold,
                direction: d.direction,
                crossingFraction: d.crossingFraction,
                nCrossings: d.times.length,
                mean: d.mean,
                median: d.median,
                std: d.std,
                cv: d.cv,
                percentiles: d.percentiles,
            })),
        });
    } catch (error) {
        return createToolResult(structureError(error instanceof Error ? error : new Error(String(error), { cause: error })));
    }
}