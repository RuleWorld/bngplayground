import {
    fitHillEquation,
    generateDosePoints,
    type DoseResponseCurve,
    type DoseResponseResult,
} from '../../../../services/bngl/DoseResponseFit.ts';
import type { ToolArgs, ToolResult } from '../types/index.js';
import { doseResponseArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeParameterScan, bng3NodeSimulate } from '../bng3NodeClient.js';

export async function handleDoseResponse(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('dose_response', doseResponseArgsSchema, args);

        if (!parsedArgs.code || parsedArgs.code.trim() === '') {
            return createToolResult(structureError(
                new Error(`Model code must be a non-empty string. Received: '${parsedArgs.code}'`),
            ));
        }

        const model = parseModelOrThrow(parsedArgs.code);

        if (!(parsedArgs.input_parameter in model.parameters)) {
            return createToolResult(structureError(
                new Error(
                    `input_parameter '${parsedArgs.input_parameter}' is not declared in the model. ` +
                    `Known parameters: ${Object.keys(model.parameters).join(', ')}`,
                ),
            ));
        }

        const modelObsNames = new Set((model.observables ?? []).map((o) => o.name));
        const missing = parsedArgs.observables.filter((o) => !modelObsNames.has(o));
        if (missing.length > 0) {
            return createToolResult(structureError(
                new Error(`Observables not declared in model: ${missing.join(', ')}`),
            ));
        }

        if (parsedArgs.input_min >= parsedArgs.input_max) {
            return createToolResult(structureError(
                new Error('input_min must be strictly less than input_max'),
            ));
        }

        const doses = generateDosePoints(
            parsedArgs.input_min,
            parsedArgs.input_max,
            parsedArgs.n_points ?? 50,
            parsedArgs.log_scale ?? true,
        );

        const useSteadyState = parsedArgs.method !== 'simulate';
        const tEnd = parsedArgs.t_end ?? (useSteadyState ? 1e4 : 1e4);
        const failedDoses: number[] = [];
        const responseByObs = new Map<string, number[]>();
        const doseByObs = new Map<string, number[]>();
        for (const obsName of parsedArgs.observables) {
            responseByObs.set(obsName, []);
            doseByObs.set(obsName, []);
        }

        let provenance;
        try {
            const scanRes = await bng3NodeParameterScan(parsedArgs.code, {
                parameter: parsedArgs.input_parameter,
                start: parsedArgs.input_min,
                end: parsedArgs.input_max,
                steps: doses.length,
                logarithmic: parsedArgs.log_scale ?? true,
                values: doses,
                method: 'ode',
                t_end: tEnd,
                n_steps: 20,
                steadyState: useSteadyState,
                observableNames: parsedArgs.observables,
            });
            provenance = scanRes.provenance;
            const scanX = scanRes.xValues ?? doses;
            scanX.forEach((doseVal, idx) => {
                for (const obsName of parsedArgs.observables) {
                    const series = scanRes.observables[obsName] as number[] | undefined;
                    const val = Number(series?.[idx]);
                    if (Number.isFinite(val)) {
                        doseByObs.get(obsName)!.push(doseVal);
                        responseByObs.get(obsName)!.push(val);
                    }
                }
            });
        } catch {
            // Fall back to sequential BNG3 ODE runs if batch steady_state scan fails on any dose
            for (const dose of doses) {
                try {
                    const sim = await bng3NodeSimulate(parsedArgs.code, {
                        method: 'ode',
                        t_end: tEnd,
                        n_steps: 20,
                        parameterOverrides: { [parsedArgs.input_parameter]: dose },
                        includeSpeciesData: false,
                        includeExpandedNetwork: false,
                    });
                    provenance = sim.provenance;
                    const lastRow = sim.data.at(-1) ?? {};
                    for (const obsName of parsedArgs.observables) {
                        const val = Number(lastRow[obsName] ?? NaN);
                        if (Number.isFinite(val)) {
                            doseByObs.get(obsName)!.push(dose);
                            responseByObs.get(obsName)!.push(val);
                        }
                    }
                } catch {
                    failedDoses.push(dose);
                }
            }
        }

        const curves: DoseResponseCurve[] = parsedArgs.observables.map((obsName) => {
            const obsDoses = doseByObs.get(obsName) ?? [];
            const obsResponses = responseByObs.get(obsName) ?? [];
            let hillFit;
            if (useSteadyState && obsDoses.length >= 4) {
                try {
                    const fit = fitHillEquation(obsDoses, obsResponses);
                    if (Number.isFinite(fit.r2) && fit.r2 >= 0) {
                        hillFit = fit;
                    }
                } catch {
                    // Leave hillFit undefined if optimization fails
                }
            }
            return {
                observable: obsName,
                doses: obsDoses,
                responses: obsResponses,
                ...(hillFit ? { hillFit } : {}),
            };
        });

        const totalPoints = curves.reduce((acc, curve) => acc + curve.responses.length, 0);
        if (totalPoints === 0) {
            return createToolResult(structureError(
                new Error(
                    `dose_response analysis failed: BNG3 ODE steady-state sweep failed to converge for input parameter '${parsedArgs.input_parameter}' over range [${parsedArgs.input_min}, ${parsedArgs.input_max}]. ` +
                    'Check that your parameter ranges, rate constants, or initial species concentrations are physically reasonable.',
                ),
            ));
        }

        const result: DoseResponseResult & { provenance?: unknown } = {
            inputParameter: parsedArgs.input_parameter,
            methodUsed: parsedArgs.method === 'simulate' ? 'simulate' : 'steady_state',
            summary: {
                nCurves: curves.length,
                nFailed: failedDoses.length,
                nFitted: curves.filter((c) => c.hillFit !== undefined).length,
                nBifurcationPoints: 0,
            },
            curves,
            failedDoses,
            ...(provenance ? { provenance } : {}),
        };

        return createToolResult(result);
    } catch (error) {
        return createToolResult(structureError(error instanceof Error ? error : new Error(String(error), { cause: error })));
    }
}
