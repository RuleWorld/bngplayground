// Parameter scan formatting & range utilities (simulation executes in BNG3 WASM).

export interface ParameterScanOptions {
  code: string;
  parameter: string;
  start: number;
  end: number;
  steps: number;
  logarithmic?: boolean;
  /** Use logarithmic spacing on the second axis; defaults to logarithmic. */
  logarithmic2?: boolean;
  parameter2?: string;
  start2?: number;
  end2?: number;
  steps2?: number;
  // standard simulation options passed through
  method?: 'default' | 'ode' | 'ssa' | 'nf' | 'nfsim' | 'pla' | 'psa';
  solver?: 'auto' | 'cvode' | 'cvode_auto' | 'cvode_sparse' | 'cvode_jac' | 'rosenbrock23' | 'rk45' | 'rk4' | 'webgpu_rk4';
  t_end?: number;
  n_steps?: number;
}

export interface RunParameterScanResult {
  mode: '1d' | '2d';
  parameter: string;
  parameter2?: string;
  xValues: number[];
  yValues?: number[];
  observables: Record<string, number[] | number[][]>;
}

/**
 * Pure logic for Parameter Scan functionality.
 * Extracted from ParameterScanTab.tsx for testing.
 */

export const roundForInput = (value: number): string => {
    if (!Number.isFinite(value)) return '';
    if (Math.abs(value) < 1 || Math.abs(value) > 1e300) return Number(value.toPrecision(12)).toString();
    const rounded = Math.round(value * 1e6) / 1e6;
    return rounded.toString();
};

export const DEFAULT_ZERO_DELTA = 0.1;

// Formatting helper shared with UI components. Uses scientific notation for
// magnitudes <1 or >1000, otherwise prints three decimal places.
export const formatNumber = (value: number): string => {
    if (!Number.isFinite(value)) return '0';
    if (Math.abs(value) > 1000 || (Math.abs(value) < 1 && value !== 0)) {
        return value.toExponential(2);
    }
    return value.toFixed(3);
};

// Returns a reasonable default scan range centered around `value`.
// Historically we simply used a ±10% window with a fixed delta for zero.
// Although it might be tempting to special‑case species, the UI already
// provides explicit start/end editable by the user, so keeping the logic
// uniform avoids unexpected surprises if we tweak it later.
export const computeDefaultBounds = (value: number): [number, number] => {
    if (!Number.isFinite(value)) return [0, 0];

    if (value === 0) {
        return [0, DEFAULT_ZERO_DELTA];
    }
    const delta = Math.abs(value) * 0.1;
    return [value - delta, value + delta];
};

export const generateRange = (start: number, end: number, steps: number, isLog = false): number[] => {
    // Edge case: Steps < 1 usually meaningless, return empty or start?
    // Original code returned [start] if steps <= 1
    if (steps <= 1) return [start];

    if (isLog) {
        // Log scale requires positive start/end; fall back to linear if invalid
        if (start <= 0 || end <= 0) {
            console.warn('Log scale requires positive start/end values. Falling back to linear.');
            // Fallthrough to linear
        } else {
            const logStart = Math.log10(start);
            const logEnd = Math.log10(end);
            const delta = (logEnd - logStart) / (steps - 1);
            return Array.from({ length: steps }, (_, index) => index === 0 ? start : index === steps - 1 ? end : Math.pow(10, logStart + index * delta));
        }
    }

    const delta = (end - start) / (steps - 1);
    return Array.from({ length: steps }, (_, index) => index === steps - 1 ? end : start + index * delta);
};

export const validateScanSettings = (
    parameter: string,
    start: string,
    end: string,
    steps: string,
    isLog: boolean
): boolean => {
    if (!parameter) return false;
    const s = Number(start);
    const e = Number(end);
    const st = Number(steps);

    if (start === '' || end === '' || steps === '') return false;
    if (!Number.isFinite(s) || !Number.isFinite(e) || !Number.isFinite(st)) return false;
    if (!Number.isSafeInteger(st) || st < 1) return false;
    if (isLog && (s <= 0 || e <= 0)) return false;
    return true;
};

