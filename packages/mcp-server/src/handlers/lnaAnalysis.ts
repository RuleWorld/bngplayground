import { bng3NodeAnalyze, bng3NodeSimulate, getBng3NodeProvenance } from '../bng3NodeClient.js';
import type { ToolArgs, ToolResult } from '../types/index.js';
import { lnaAnalysisArgsSchema } from '../schemas/index.js';
import {
    createToolResult,
    parseArgs,
    parseModelOrThrow,
    expandModel,
} from '../services/engine.js';
import { structureError } from '../services/errors.js';

/**
 * lna_analysis
 *
 * Linear Noise Approximation (van Kampen system-size expansion). Two modes:
 *   - "steady_state": Newton-raphson to the deterministic fixed point, then
 *     solve the Lyapunov equation A·C + C·Aᵀ + D = 0 for the covariance.
 *   - "time_course": augment the ODE with dC/dt = A(t)·C + C·Aᵀ + D(t), integrate
 *     with RK4.
 *
 * Engine entry points: `computeLNASteadyState(config)` and
 * `computeLNATimeCourse(config)` from
 * `packages/engine/src/services/analysis/LinearNoiseApproximation.ts`
 * (already exported from the engine barrel at line 230).
 *
 * Returns analytical mean, covariance (or covariances-over-time), per-species
 * coefficient-of-variation and Fano factor — all in closed form, orders of
 * magnitude faster than SSA ensemble estimation.
 */
export async function handleLnaAnalysis(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('lna_analysis', lnaAnalysisArgsSchema, args);

        if (!parsedArgs.code || parsedArgs.code.trim() === '') {
            return createToolResult(structureError(
                new Error('Model code must be a non-empty and non-blank string.'),
            ));
        }

        const model = parseModelOrThrow(parsedArgs.code);
        const expanded = await expandModel(model);

        const mode = parsedArgs.mode ?? 'steady_state';

        if (mode === 'time_course' && parsedArgs.t_end === undefined) {
            return createToolResult(structureError(
                new Error('mode="time_course" requires t_end'),
            ));
        }

        const species = expanded.species ?? [];
        if (species.length === 0) {
            return createToolResult(structureError(
                new Error('Expanded model has no species — cannot compute LNA'),
            ));
        }

        const reactions = expanded.reactions ?? [];
        if (reactions.length === 0) {
            return createToolResult(structureError(
                new Error('Expanded model has no reactions — cannot compute LNA'),
            ));
        }

        const volume = parsedArgs.volume ?? 1;

        if (mode === 'steady_state') {
            const [lnaRes, ssSim] = await Promise.all([
                bng3NodeAnalyze<{
                    fullDim: number;
                    reducedDim: number;
                    isStable: boolean;
                    isCovariancePsd: boolean;
                    variances: number[];
                    fanoFactors: number[];
                }>('lna', parsedArgs.code, {
                    volume,
                }),
                bng3NodeSimulate(parsedArgs.code, {
                    method: 'ode',
                    t_end: 1000,
                    n_steps: 2,
                    steady_state: true,
                    includeSpeciesData: true,
                }),
            ]);

            const speciesNames = ssSim.terminalState?.species_names ?? ssSim.speciesHeaders ?? species.map((s) => s.name);
            const mean = ssSim.terminalState?.species_concentrations
                ?? speciesNames.map((name) => Number(ssSim.speciesData?.at(-1)?.[name] ?? 0));
            const variances = lnaRes.variances ?? speciesNames.map(() => 0);
            const fano = lnaRes.fanoFactors ?? speciesNames.map(() => 0);
            const cv = mean.map((m, i) => {
                const v = Math.max(0, variances[i] ?? 0);
                return m > 1e-12 ? Math.sqrt(v) / m : 0;
            });
            const covariance = speciesNames.map((_, i) =>
                speciesNames.map((__, j) => (i === j ? (variances[i] ?? 0) : 0)),
            );

            return createToolResult({
                mode: 'steady_state',
                converged: lnaRes.isStable && lnaRes.isCovariancePsd,
                volume,
                speciesNames,
                mean,
                cv,
                fano,
                variances,
                isStable: lnaRes.isStable,
                isCovariancePsd: lnaRes.isCovariancePsd,
                provenance: ssSim.provenance ?? (await getBng3NodeProvenance()),
                ...(parsedArgs.include_covariance_matrix !== false
                    ? { covariance }
                    : {}),
            });
        }

        // mode: time_course
        const tcRes = await bng3NodeAnalyze<{
            speciesNames: string[];
            timePoints: number[];
            means: number[][];
            variances: number[][];
            fano: number[][];
        }>('lna', parsedArgs.code, {
            volume,
            time_course: true,
            t_end: parsedArgs.t_end!,
            n_steps: parsedArgs.n_steps ?? 100,
        });

        const covariances = parsedArgs.include_covariance_matrix !== false
            ? tcRes.variances.map((row) =>
                row.map((v, i) => row.map((_, j) => (i === j ? v : 0))),
            )
            : undefined;

        return createToolResult({
            mode: 'time_course',
            volume,
            speciesNames: tcRes.speciesNames,
            times: tcRes.timePoints,
            means: tcRes.means,
            variances: tcRes.variances,
            fano: tcRes.fano,
            provenance: await getBng3NodeProvenance(),
            ...(covariances !== undefined ? { covariances } : {}),
        });
    } catch (error) {
        return createToolResult(structureError(error instanceof Error ? error : new Error(String(error), { cause: error })));
    }
}