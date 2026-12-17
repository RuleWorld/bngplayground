import type { SobolResult } from '../../../../services/analysis/SobolSensitivity.ts';
import type { ToolArgs, ToolResult, MCPErrorResult } from '../types/index.js';
import { sobolSensitivityArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, applyNetworkOptions, parseModelOrThrow, buildSimulationOptions } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeAnalyze } from '../bng3NodeClient.js';

export async function handleSobolSensitivity(args: ToolArgs): Promise<ToolResult<SobolResult[] | MCPErrorResult>> {
    try {
        const parsedArgs = parseArgs('sobol_sensitivity', sobolSensitivityArgsSchema, args);

        if (!parsedArgs.code || parsedArgs.code.trim() === '') {
            return createToolResult(structureError(
                new Error('Model code must be a non-empty string.'),
            ));
        }

        const model = applyNetworkOptions(parseModelOrThrow(parsedArgs.code), parsedArgs);

        if (!model.observables || model.observables.length === 0) {
            return createToolResult(structureError(
                new Error('Model defines no observables. Sobol sensitivity requires at least one observable.'),
            ));
        }

        const modelParameterNames = new Set(Object.keys(model.parameters));
        const unknownParameters = parsedArgs.parameters
            .map((p) => p.name)
            .filter((name: string) => !modelParameterNames.has(name));
        if (unknownParameters.length > 0) {
            return createToolResult(structureError(
                new Error(`Unknown Sobol parameters: ${unknownParameters.join(', ')}. Available parameters: ${Array.from(modelParameterNames).join(', ')}`),
            ));
        }

        const invalidBounds = parsedArgs.parameters.filter((p) => !Number.isFinite(p.min) || !Number.isFinite(p.max) || p.min >= p.max);
        if (invalidBounds.length > 0) {
            const details = invalidBounds.map((p) => `${p.name} [min=${p.min}, max=${p.max}]`).join('; ');
            return createToolResult(structureError(
                new Error(`Invalid Sobol parameter bounds (expected finite min < max): ${details}`),
            ));
        }

        const modelObservableNames = new Set(model.observables.map((o) => o.name));
        if (parsedArgs.observables && parsedArgs.observables.length > 0) {
            const unknownObservables = parsedArgs.observables.filter((name: string) => !modelObservableNames.has(name));
            if (unknownObservables.length > 0) {
                return createToolResult(structureError(
                    new Error(`Unknown Sobol observables: ${unknownObservables.join(', ')}. Available observables: ${Array.from(modelObservableNames).join(', ')}`),
                ));
            }
        }

        const simOptions = buildSimulationOptions(parsedArgs);
        const targetObservables = (parsedArgs.observables && parsedArgs.observables.length > 0)
            ? parsedArgs.observables
            : model.observables.map((o) => o.name);

        const paramNames = parsedArgs.parameters.map((p) => p.name);
        const lb = parsedArgs.parameters.map((p) => p.min);
        const ub = parsedArgs.parameters.map((p) => p.max);
        const nSamples = parsedArgs.n_samples ?? 512;
        const nBootstrap = parsedArgs.n_bootstrap ?? 500;
        const seed = parsedArgs.seed ?? 42;

        const results: SobolResult[] = [];
        for (const observable of targetObservables) {
            const sobol = await bng3NodeAnalyze<{
                totalEvaluations: number;
                outputVariance: number;
                s1: number[];
                sT: number[];
            }>('sobol', parsedArgs.code, {
                parameter_names: paramNames,
                lower_bounds: lb,
                upper_bounds: ub,
                observable,
                metric: 'final',
                base_samples: Math.max(4, nSamples),
                num_bootstrap: Math.max(10, nBootstrap),
                seed,
                t_end: simOptions.t_end,
                n_steps: simOptions.n_steps,
            });
            results.push({
                observable,
                firstOrder: paramNames.map((name, i) => {
                    const value = Number(sobol.s1?.[i] ?? 0);
                    return { name, value, ci: [value, value] as [number, number] };
                }),
                totalOrder: paramNames.map((name, i) => {
                    const value = Number(sobol.sT?.[i] ?? 0);
                    return { name, value, ci: [value, value] as [number, number] };
                }),
                totalVariance: Number(sobol.outputVariance ?? 0),
                nSimulations: Number(sobol.totalEvaluations ?? nSamples),
                sampleCount: Number(sobol.totalEvaluations ?? nSamples),
            } as unknown as SobolResult);
        }

        if (!results || results.length === 0) {
            throw new Error('Sobol sensitivity produced no results. Check that requested observables exist and simulation output is non-empty.');
        }

        return createToolResult(results);
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
