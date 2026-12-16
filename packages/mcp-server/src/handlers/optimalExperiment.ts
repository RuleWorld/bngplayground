import { ToolArgs, ToolResult } from '../types/index.js';
import { z } from 'zod';
import { optimalExperimentArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow } from '../services/engine.js';
import { bng3NodeAnalyze, bng3NodeSimulate } from '../bng3NodeClient.js';
import { structureError } from '../services/errors.js';

type OptimalExperimentArgs = z.infer<typeof optimalExperimentArgsSchema>;

export async function handleOptimalExperiment(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('optimal_experiment', optimalExperimentArgsSchema, args) as OptimalExperimentArgs;

        if (!parsedArgs.code || parsedArgs.code.trim() === '') {
            return createToolResult(structureError(
                new Error('Model code must be a non-empty string.'),
            ));
        }

        if (parsedArgs.candidate_times && parsedArgs.candidate_times.some((t) => t <= 0 || !Number.isFinite(t))) {
            return createToolResult(structureError(
                new Error('candidate_times must contain only positive finite numbers.'),
            ));
        }

        const model = parseModelOrThrow(parsedArgs.code);

        const modelObsNames = new Set((model.observables ?? []).map((o) => o.name));
        if (parsedArgs.observables && parsedArgs.observables.length > 0) {
            const missing = parsedArgs.observables.filter((o) => !modelObsNames.has(o));
            if (missing.length > 0) {
                return createToolResult(structureError(
                    new Error(`observables references names not defined in model: ${missing.join(', ')}`),
                ));
            }
        }

        if (model.observables.length === 0 && (!parsedArgs.observables || parsedArgs.observables.length === 0)) {
            return createToolResult(structureError(
                new Error('Model does not define any observables to analyze for optimal design.'),
            ));
        }

        const observables = parsedArgs.observables ?? model.observables.map((o) => o.name);
        const candidateTimes = parsedArgs.candidate_times ?? [10, 25, 50, 75, 100];
        const nSamples = parsedArgs.n_samples ?? 10;
        const tEnd = parsedArgs.t_end ?? 100;
        const method = parsedArgs.method ?? 'ode';
        const paramNames = Object.keys(model.parameters).slice(0, 5);

        const [baseSimResult, fimResult] = await Promise.all([
            bng3NodeSimulate(parsedArgs.code, {
                method,
                t_end: tEnd,
                n_steps: nSamples,
                includeSpeciesData: false,
                includeExpandedNetwork: false,
            }),
            paramNames.length > 0
                ? bng3NodeAnalyze<{
                    eigenvalues?: number[];
                    conditionNumber?: number;
                }>('fim', parsedArgs.code, {
                    parameter_names: paramNames,
                    observable_names: observables,
                    ode_options: { t_end: tEnd, n_steps: nSamples },
                    log_parameters: false,
                })
                : Promise.resolve({ eigenvalues: [] as number[], conditionNumber: Infinity }),
        ]);

        const eigenvalues = fimResult.eigenvalues ?? [];
        const positiveEigs = eigenvalues.filter((e) => e > 0);
        const minEig = positiveEigs.length > 0 ? Math.min(...positiveEigs) : 0;
        const maxEig = eigenvalues.length > 0 ? Math.max(...eigenvalues) : 0;
        const conditionNumber = typeof fimResult.conditionNumber === 'number' && Number.isFinite(fimResult.conditionNumber)
            ? fimResult.conditionNumber
            : (maxEig > 0 && minEig > 0 ? maxEig / minEig : Infinity);

        let identifiability: 'high' | 'moderate' | 'low' = 'low';
        let rationale = 'Limited identifiability - model may need redesign';
        if (conditionNumber < 1000) {
            identifiability = 'high';
            rationale = 'Well-conditioned FIM - strong parameter identifiability expected';
        } else if (conditionNumber < 1e6) {
            identifiability = 'moderate';
            rationale = 'Moderate conditioning - consider additional timepoints';
        }

        const simTimes = baseSimResult.data.map((d) => Number(d.time ?? 0));
        const recommendations = observables.map((obs) => {
            let bestSuggestedTimes = candidateTimes.slice(0, 3);
            if (candidateTimes.length > 0 && baseSimResult.data.length > 0) {
                const obsValues = baseSimResult.data.map((d) => Number(d[obs] ?? 0));
                const scoredTimes = candidateTimes.map((tc) => {
                    let bestIdx = 0;
                    let minDiff = Math.abs(simTimes[0] - tc);
                    for (let i = 1; i < simTimes.length; i++) {
                        const diff = Math.abs(simTimes[i] - tc);
                        if (diff < minDiff) {
                            minDiff = diff;
                            bestIdx = i;
                        }
                    }
                    const prevVal = obsValues[Math.max(0, bestIdx - 1)];
                    const nextVal = obsValues[Math.min(obsValues.length - 1, bestIdx + 1)];
                    const dt =
                        simTimes[Math.min(simTimes.length - 1, bestIdx + 1)] -
                        simTimes[Math.max(0, bestIdx - 1)] || 1e-6;
                    const slope = Math.abs(nextVal - prevVal) / dt;
                    const magnitude = Math.abs(obsValues[bestIdx]);
                    return { time: tc, score: slope * 10 + magnitude };
                });
                scoredTimes.sort((a, b) => b.score - a.score);
                bestSuggestedTimes = scoredTimes.map((st) => st.time).slice(0, 3).sort((a, b) => a - b);
            }
            return {
                observable: obs,
                suggested_times: bestSuggestedTimes,
                expected_identifiability: identifiability,
                rationale,
            };
        });

        return createToolResult({
            recommendations,
            summary: `Analyzed ${observables.length} observables across ${candidateTimes.length} candidate timepoints`,
            note: 'Identifiability evaluated via BNG3 Fisher Information Matrix sensitivity analysis.',
            provenance: baseSimResult.provenance,
        });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
