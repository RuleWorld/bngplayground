import type { SimulationResults } from '../../types';

export interface ExperimentalDataPoint {
    time: number;
    observables: Record<string, number>;
}

export interface ResidualAnalysisResult {
    by_observable: Record<string, {
        times: number[];
        observed: number[];
        simulated: number[];
        residuals: number[];
        statistics: {
            sse: number;
            mse: number;
            rmse: number;
            r_squared: number | null;
        };
    }>;
    overall: {
        sse: number;
        rmse: number;
        n_points: number;
    };
    diagnostics: {
        residual_mean: number;
        residual_std: number;
        skewness: number;
        normality_hint: string;
    };
    interpretation: string;
}

export function analyzeResiduals(
    simResult: SimulationResults,
    experimentalData: ExperimentalDataPoint[],
    _tEnd: number
): ResidualAnalysisResult {
    const rows = simResult.data;
    if (!rows.length || rows.some((row, i) => !Number.isFinite(row.time) || (i > 0 && row.time <= rows[i - 1].time))) {
        throw new Error('Expected a nonempty, strictly increasing simulation time grid.');
    }
    const residualsByObservable: ResidualAnalysisResult['by_observable'] = Object.create(null);
    const observableNames = new Set(experimentalData.flatMap(d => Object.keys(d.observables)));
    if (!observableNames.size) throw new Error('No measurements to compare.');

    for (const obsName of observableNames) {
        const observed: number[] = [];
        const simulated: number[] = [];
        const residuals: number[] = [];
        const times: number[] = [];
        for (const { time, observables } of experimentalData) {
            if (!Object.hasOwn(observables, obsName)) continue;
            const obsValue = observables[obsName];
            if (!Number.isFinite(obsValue) || !Number.isFinite(time) || time < rows[0].time || time > rows[rows.length - 1].time) {
                throw new Error(`Invalid or out-of-range measurement for ${obsName} at ${time}`);
            }
            let lo = 0;
            let hi = rows.length - 1;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (rows[mid].time < time) lo = mid + 1;
                else hi = mid;
            }
            const right = rows[hi];
            const left = right.time === time ? right : rows[hi - 1];
            if (!Number.isFinite(left[obsName]) || !Number.isFinite(right[obsName])) {
                throw new Error(`Missing simulation value for ${obsName} at ${time}`);
            }
            const fraction = left === right ? 0 : (time - left.time) / (right.time - left.time);
            const simValue = left[obsName] + fraction * (right[obsName] - left[obsName]);
            times.push(time);
            observed.push(obsValue);
            simulated.push(simValue);
            residuals.push(obsValue - simValue);
        }

        const sse = residuals.reduce((sum, r) => sum + r * r, 0);
        const mse = sse / residuals.length;
        const rmse = Math.sqrt(mse);

        // R-squared calculation
        const meanObs = observed.reduce((a, b) => a + b, 0) / observed.length;
        const ssTot = observed.reduce((sum, v) => sum + Math.pow(v - meanObs, 2), 0);
        const rSquared = ssTot > 0 ? 1 - sse / ssTot : null;

        residualsByObservable[obsName] = {
            times,
            observed,
            simulated,
            residuals,
            statistics: {
                sse,
                mse,
                rmse,
                r_squared: rSquared,
            },
        };
    }

    // Overall statistics
    const allResiduals = Object.values(residualsByObservable).flatMap(r => r.residuals);
    const overallSSE = allResiduals.reduce((sum, r) => sum + r * r, 0);
    const overallRMSE = Math.sqrt(overallSSE / allResiduals.length);

    // Normality check (simple skewness)
    const mean = allResiduals.reduce((a, b) => a + b, 0) / allResiduals.length;
    const std = Math.sqrt(allResiduals.reduce((sum, r) => sum + Math.pow(r - mean, 2), 0) / allResiduals.length);
    const skewness = std > 0
        ? allResiduals.reduce((sum, r) => sum + Math.pow((r - mean) / std, 3), 0) / allResiduals.length
        : 0;

    const peak = Object.values(residualsByObservable).reduce(
        (max, series) => series.observed.reduce((m, v) => Math.max(m, Math.abs(v)), max), 0);
    const interpretation = overallRMSE === 0 ? 'All predictions match the observations'
        : peak > 0 ? `RMSE is ${(100 * overallRMSE / peak).toPrecision(3)}% of the largest absolute observation`
        : 'All observations are zero. Relative RMSE is undefined.';

    return {
        by_observable: residualsByObservable,
        overall: {
            sse: overallSSE,
            rmse: overallRMSE,
            n_points: allResiduals.length,
        },
        diagnostics: {
            residual_mean: mean,
            residual_std: std,
            skewness,
            normality_hint: Math.abs(skewness) < 0.5
                ? 'Residuals appear approximately symmetric'
                : Math.abs(skewness) > 1
                ? 'Residuals are highly skewed - consider model structure issues'
                : 'Residuals show moderate asymmetry',
        },
        interpretation,
    };
}
