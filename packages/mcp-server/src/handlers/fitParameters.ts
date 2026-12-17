import { ParamBounds, ExperimentalDataPoint, fitParameters } from '../../../../services/analysis/paramFitter.ts';
import { z } from 'zod';
import { ToolArgs, ToolResult } from '../types/index.js';
import { fitParametersArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, applyNetworkOptions, parseModelOrThrow } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeSimulate } from '../bng3NodeClient.js';

type FitParametersArgs = z.infer<typeof fitParametersArgsSchema>;

export async function handleFitParameters(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('fit_parameters', fitParametersArgsSchema, args) as FitParametersArgs;
        const model = applyNetworkOptions(parseModelOrThrow(parsedArgs.code), parsedArgs);

        const paramBounds: ParamBounds[] = Object.entries(parsedArgs.parameters).map(([name, b]) => ({
            name,
            min: b.min,
            max: b.max,
            initial: b.initial ?? (model.parameters[name] || (b.min + b.max) / 2)
        }));

        const experimentalData: ExperimentalDataPoint[] = parsedArgs.data.map((d: any) => ({
            time: d.time,
            values: d.observables
        }));

        const simulationOptions = {
            method: parsedArgs.method as any,
            t_end: Math.max(...parsedArgs.data.map((d: any) => d.time)),
            n_steps: Math.max(100, parsedArgs.data.length * 2), // Resolution (min 100 per Claude feedback)
        };

        const result = await fitParameters({
            model,
            paramBounds,
            experimentalData,
            simulate: async (overrides, options) => {
                const sim = await bng3NodeSimulate(parsedArgs.code, {
                    method: (options?.method ?? simulationOptions.method ?? 'ode') as any,
                    solver: options?.solver,
                    t_end: options?.t_end ?? simulationOptions.t_end,
                    n_steps: options?.n_steps ?? simulationOptions.n_steps,
                    parameterOverrides: overrides,
                    includeSpeciesData: false,
                    includeExpandedNetwork: false,
                });
                return { headers: sim.headers ?? [], data: sim.data };
            },
            algorithm: parsedArgs.algorithm as any,
            maxEval: parsedArgs.max_iterations ?? 500,
            simOptions: simulationOptions as any
        });

        return createToolResult(result);
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
