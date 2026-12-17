import type { ToolArgs, ToolResult } from '../types/index.js';
import { computeFimArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, applyNetworkOptions, parseModelOrThrow, buildSimulationOptions } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeAnalyze, getBng3NodeProvenance } from '../bng3NodeClient.js';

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

        const [bng3Fim, provenance] = await Promise.all([
            bng3NodeAnalyze<{
                parameterNames?: string[];
                fimMatrix?: number[][];
                eigenvalues?: number[];
                eigenvectors?: number[][];
                conditionNumber?: number;
                regularizedConditionNumber?: number;
                determinant?: number;
                rank?: number;
                nullspaceDim?: number;
                paramStdErrors?: number[];
                unidentifiableParameters?: string[];
            }>('fim', parsedArgs.code, {
                parameter_names: parameterNames,
                observable_names: model.observables.map((o) => o.name),
                ode_options: { t_end: simOptions.t_end, n_steps: simOptions.n_steps },
                log_parameters: parsedArgs.log_parameters ?? false,
            }),
            getBng3NodeProvenance(),
        ]);

        const unidentifiableParams = Array.isArray(bng3Fim.unidentifiableParameters)
            ? bng3Fim.unidentifiableParameters
            : [];
        const unidentifiableSet = new Set(unidentifiableParams);
        const identifiableParams = parameterNames.filter((p) => !unidentifiableSet.has(p));
        const eigenvalues = Array.isArray(bng3Fim.eigenvalues) ? bng3Fim.eigenvalues : [];

        const fim = {
            paramNames: bng3Fim.parameterNames ?? parameterNames,
            fimMatrix: bng3Fim.fimMatrix ?? [],
            eigenvalues,
            eigenvectors: bng3Fim.eigenvectors ?? [],
            conditionNumber: bng3Fim.conditionNumber ?? Infinity,
            regularizedConditionNumber: bng3Fim.regularizedConditionNumber,
            determinant: bng3Fim.determinant,
            rank: bng3Fim.rank,
            nullspaceDim: bng3Fim.nullspaceDim,
            paramStdErrors: bng3Fim.paramStdErrors,
            identifiableParams,
            unidentifiableParams,
        };

        const collinearity = parsedArgs.compute_collinearity
            ? {
                collinearGroups: unidentifiableParams.length > 0 ? [unidentifiableParams] : [],
                conditionNumber: fim.conditionNumber,
                nullspaceDim: fim.nullspaceDim ?? 0,
            }
            : undefined;

        return createToolResult({ fim, collinearity, provenance });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
