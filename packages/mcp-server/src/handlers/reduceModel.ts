import { fitParameters, pruneModel } from '@bngplayground/engine';
import { z } from 'zod';
import type { ParamBounds, ExperimentalDataPoint, RegularizationConfig } from '@bngplayground/engine';
import type { ToolArgs, ToolResult } from '../types/index.js';
import { reduceModelArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeSimulate } from '../bng3NodeClient.js';

type ReduceModelArgs = z.infer<typeof reduceModelArgsSchema>;

export async function handleReduceModel(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('reduce_model', reduceModelArgsSchema, args) as ReduceModelArgs;
        const model = parseModelOrThrow(parsedArgs.code);

        const paramBounds: ParamBounds[] = Object.entries(parsedArgs.parameters).map(([name, bound]) => ({
            name,
            min: bound.min,
            max: bound.max,
            initial: bound.initial ?? (model.parameters[name] || (bound.min + bound.max) / 2),
        }));

        const experimentalData: ExperimentalDataPoint[] = parsedArgs.data.map((datum) => ({
            time: datum.time,
            values: datum.observables,
        }));

        const regularization: RegularizationConfig = {
            type: parsedArgs.regularization,
            lambda: parsedArgs.lambda,
            pruneThreshold: parsedArgs.prune_threshold,
        };

        const tEnd = Math.max(...parsedArgs.data.map((datum) => datum.time));

        const fitResult = await fitParameters({
            model,
            paramBounds,
            experimentalData,
            simulate: async (overrides, options) => {
                const sim = await bng3NodeSimulate(parsedArgs.code, {
                    method: (parsedArgs.method ?? options?.method ?? 'ode') as any,
                    solver: options?.solver,
                    t_end: tEnd,
                    n_steps: 100,
                    parameterOverrides: overrides,
                    includeSpeciesData: false,
                    includeExpandedNetwork: false,
                });
                return { headers: sim.headers ?? [], data: sim.data };
            },
            algorithm: 'sbplx',
            maxEval: parsedArgs.max_iterations,
            regularization,
        });

        const nominals = paramBounds.map((bound) => bound.initial);
        const reduction = pruneModel(
            parsedArgs.code,
            fitResult.params,
            fitResult.paramNames,
            nominals,
            regularization,
        );

        return createToolResult({
            fit: {
                sse: fitResult.sse,
                rSquared: fitResult.rSquared,
                nEval: fitResult.nEval,
                converged: fitResult.converged,
                params: Object.fromEntries(fitResult.paramNames.map((name, index) => [name, fitResult.params[index]])),
            },
            reduction: {
                reducedCode: reduction.reducedCode,
                prunedParameters: reduction.prunedParameters,
                prunedRules: reduction.prunedRules,
                keptRules: reduction.keptRules,
                reductionRatio: reduction.reductionRatio,
                summary: reduction.summary,
            },
        });
    } catch (error) {
        return createToolResult(structureError(error instanceof Error ? error : new Error(String(error), { cause: error })));
    }
}
