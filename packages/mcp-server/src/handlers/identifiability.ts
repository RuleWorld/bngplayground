import { profileLikelihood } from '@bngplayground/engine';
import type { ProfileLikelihoodResult } from '@bngplayground/engine';
import type { ToolArgs, ToolResult, MCPErrorResult } from '../types/index.js';
import { identifiabilityArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, applyNetworkOptions, parseModelOrThrow, buildSimulationOptions } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeSimulate } from '../bng3NodeClient.js';

export async function handleIdentifiability(args: ToolArgs): Promise<ToolResult<ProfileLikelihoodResult | MCPErrorResult>> {
    try {
        const parsedArgs = parseArgs('identifiability_analysis', identifiabilityArgsSchema, args);

        if (!parsedArgs.code || parsedArgs.code.trim() === '') {
            return createToolResult(structureError(
                new Error('Model code must be a non-empty string.'),
            ));
        }

        if (!parsedArgs.data || parsedArgs.data.length === 0) {
            return createToolResult(structureError(
                new Error('Experimental data array must be non-empty.'),
            ));
        }

        const model = applyNetworkOptions(parseModelOrThrow(parsedArgs.code), parsedArgs);

        const modelParamKeys = Object.keys(model.parameters);
        if (modelParamKeys.length === 0) {
            return createToolResult(structureError(
                new Error('Model defines no parameters for identifiability analysis.'),
            ));
        }

        if (parsedArgs.parameters) {
            if (parsedArgs.parameters.length === 0) {
                return createToolResult(structureError(
                    new Error('Parameters array must be non-empty when specified.'),
                ));
            }

            const modelParamSet = new Set(modelParamKeys);
            const unknownParameters = parsedArgs.parameters.filter((p) => !modelParamSet.has(p));
            if (unknownParameters.length > 0) {
                return createToolResult(structureError(
                    new Error(`Unknown parameters for identifiability analysis: ${unknownParameters.join(', ')}. Available parameters: ${modelParamKeys.join(', ')}`),
                ));
            }
        }

        const simOptions = buildSimulationOptions(parsedArgs);

        const parameterNames = parsedArgs.parameters ?? modelParamKeys;
        const parameters: Record<string, number> = { ...model.parameters };

        const experimentalData = parsedArgs.data.map((d) => ({
            time: d.time,
            values: d.observables,
        }));

        const result = await profileLikelihood({
            simulate: async (overrides) => {
                const sim = await bng3NodeSimulate(parsedArgs.code, {
                    method: simOptions.method === 'nf' || simOptions.method === 'nfsim' ? 'ode' : simOptions.method,
                    solver: simOptions.solver,
                    t_end: simOptions.t_end,
                    n_steps: simOptions.n_steps,
                    parameterOverrides: overrides,
                    includeSpeciesData: false,
                    includeExpandedNetwork: false,
                });
                return { data: sim.data };
            },
            parameters,
            parameterNames,
            experimentalData,
            nGrid: parsedArgs.n_grid ?? 20,
            rangeFactor: parsedArgs.range_factor ?? 10,
            reoptimize: parsedArgs.reoptimize ?? true,
            alpha: parsedArgs.alpha ?? 0.95,
            maxReoptEval: parsedArgs.max_reopt_eval ?? 50,
        });

        return createToolResult(result);
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
