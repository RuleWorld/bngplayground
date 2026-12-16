import { ToolArgs, ToolResult } from '../types/index.js';
import { z } from 'zod';
import { checkHysteresisArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow } from '../services/engine.js';
import { bng3NodeParameterScan } from '../bng3NodeClient.js';
import { structureError } from '../services/errors.js';

type CheckHysteresisArgs = z.infer<typeof checkHysteresisArgsSchema>;

export async function handleCheckHysteresis(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('check_hysteresis', checkHysteresisArgsSchema, args) as CheckHysteresisArgs;

        if (!parsedArgs.code || parsedArgs.code.trim() === '') {
            throw new Error('Model code cannot be empty.');
        }

        const model = parseModelOrThrow(parsedArgs.code);

        if (!(parsedArgs.parameter in model.parameters)) {
            throw new Error(`Unknown parameter '${parsedArgs.parameter}'. Available parameters: ${Object.keys(model.parameters).join(', ') || '(none)'}`);
        }

        if (parsedArgs.observable && !model.observables.some((o) => o.name === parsedArgs.observable)) {
            throw new Error(`Unknown observable '${parsedArgs.observable}'. Available observables: ${model.observables.map((o) => o.name).join(', ') || '(none)'}`);
        }

        const [minVal, maxVal] = parsedArgs.sweep_range;
        if (minVal >= maxVal) {
            throw new Error(`Invalid sweep range: min value (${minVal}) must be strictly less than max value (${maxVal}).`);
        }

        const steps = parsedArgs.steps ?? 20;
        if (steps <= 1) {
            throw new Error('Steps must be greater than or equal to 2.');
        }

        const tEnd = parsedArgs.t_end ?? 50;
        if (tEnd <= 0) {
            throw new Error('t_end must be a positive number.');
        }

        const obsName = parsedArgs.observable ?? model.observables[0]?.name ?? '';
        if (!obsName) {
            throw new Error('No observables available in the model to analyze.');
        }

        const stepSize = (maxVal - minVal) / (steps - 1);
        const paramValues = Array.from({ length: steps }, (_, i) => minVal + i * stepSize);
        const combinedSweepValues = [...paramValues, ...[...paramValues].reverse()];

        const scanRes = await bng3NodeParameterScan(parsedArgs.code, {
            parameter: parsedArgs.parameter,
            start: minVal,
            end: maxVal,
            steps,
            values: combinedSweepValues,
            resetState: false,
            method: parsedArgs.method ?? 'ode',
            t_end: tEnd,
            n_steps: 50,
            observableNames: [obsName],
        });

        const series = (scanRes.observables[obsName] as number[] | undefined) ?? [];
        const forwardValues = series.slice(0, steps).map((v) => Number(v ?? 0));
        const backwardChronological = series.slice(steps, steps * 2).map((v) => Number(v ?? 0));
        // Align backward values with ascending paramValues for pointwise hysteresis comparison
        const backwardValues = [...backwardChronological].reverse();

        let maxDiff = 0;
        let hysteresisRegion: { param: number; diff: number } | null = null;
        for (let i = 0; i < paramValues.length; i++) {
            const diff = Math.abs((forwardValues[i] ?? 0) - (backwardValues[i] ?? 0));
            if (diff > maxDiff) {
                maxDiff = diff;
                hysteresisRegion = { param: paramValues[i], diff };
            }
        }

        const scale = Math.max(...forwardValues.map(Math.abs), 1e-9);
        const normalizedDiff = maxDiff / scale;
        const hasHysteresis = normalizedDiff > 0.05;

        return createToolResult({
            has_hysteresis: hasHysteresis,
            hysteresis_magnitude: normalizedDiff,
            hysteresis_region: hysteresisRegion,
            forward_curve: paramValues.map((p, i) => ({ param: p, value: forwardValues[i] ?? 0 })),
            backward_curve: paramValues.map((p, i) => ({ param: p, value: backwardValues[i] ?? 0 })),
            interpretation: hasHysteresis
                ? `Detected hysteresis (${(normalizedDiff * 100).toFixed(1)}% difference). The system shows history-dependent behavior - parameter changes produce different steady-states depending on sweep direction.`
                : 'No significant hysteresis detected - system behaves reversibly in parameter range.',
            provenance: scanRes.provenance,
        });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
