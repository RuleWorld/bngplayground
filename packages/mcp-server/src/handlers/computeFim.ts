import { computeFIM, computeCollinearity } from '@bngplayground/engine';
import type { ToolArgs, ToolResult } from '../types/index.js';
import { computeFimArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, applyNetworkOptions, parseModelOrThrow, buildSimulationOptions } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeAnalyze, bng3NodeSimulate, getBng3NodeProvenance } from '../bng3NodeClient.js';

export async function handleComputeFim(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('compute_fim', computeFimArgsSchema, args);
        const model = applyNetworkOptions(parseModelOrThrow(parsedArgs.code), parsedArgs);
        const simOptions = buildSimulationOptions(parsedArgs);

        const parameterNames = parsedArgs.parameters ?? Object.keys(model.parameters);
        const unknownParams = parameterNames.filter((name) => !(name in model.parameters));
        if (unknownParams.length > 0) {
            throw new Error(`Unknown parameter(s): ${unknownParams.join(', ')}. Available parameters: ${Object.keys(model.parameters).join(', ') || '(none)'}`);
        }
        const parameters: Record<string, number> = {};
        for (const name of parameterNames) {
            parameters[name] = model.parameters[name] ?? 1;
        }

        const [bng3Fim, result] = await Promise.all([
            bng3NodeAnalyze<{
                eigenvalues?: number[];
                conditionNumber?: number;
                regularizedConditionNumber?: number;
                unidentifiableParameters?: string[];
            }>('fim', parsedArgs.code, {
                parameter_names: parameterNames,
                observable_names: model.observables.map((o) => o.name),
                ode_options: { t_end: simOptions.t_end, n_steps: simOptions.n_steps },
                log_parameters: parsedArgs.log_parameters ?? false,
            }),
            computeFIM({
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
                allTimepoints: parsedArgs.all_timepoints ?? true,
                logParameters: parsedArgs.log_parameters ?? false,
                approxProfile: parsedArgs.approx_profile ?? false,
            }),
        ]);

        if (bng3Fim && Array.isArray(bng3Fim.eigenvalues) && bng3Fim.eigenvalues.length > 0) {
            result.eigenvalues = bng3Fim.eigenvalues;
            if (typeof bng3Fim.conditionNumber === 'number') {
                result.conditionNumber = bng3Fim.conditionNumber;
            }
            if (typeof bng3Fim.regularizedConditionNumber === 'number') {
                result.regularizedConditionNumber = bng3Fim.regularizedConditionNumber;
            }
            if (Array.isArray(bng3Fim.unidentifiableParameters)) {
                result.unidentifiableParams = bng3Fim.unidentifiableParameters;
            }
        }

        // Also compute collinearity if requested
        let collinearity = undefined;
        if (parsedArgs.compute_collinearity) {
            collinearity = computeCollinearity(
                result.jacobian,
                result.paramNames,
                parsedArgs.collinearity_subset_size ?? 2,
            );
        }

        return createToolResult({ fim: result, collinearity, provenance: await getBng3NodeProvenance() });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
