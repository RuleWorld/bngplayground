import { describe, it, expect } from 'vitest';
import { fitParameters } from '../../services/analysis/paramFitter';
import type { BNGLModel, SimulationOptions, SimulationResults } from '../../types';

const makeModel = (observables: string[]): BNGLModel => ({
  parameters: { kA: 1, kB: 1 },
  moleculeTypes: [],
  species: [],
  observables: observables.map((name) => ({ type: 'Molecules', name, pattern: `${name}()` })),
  reactions: [],
  reactionRules: [],
});

describe('fitParameters sparse, unsorted, and boundary input handling', () => {
  it('fits sparse observables without dropping later-appearing observables or fabricating 0 for missing timepoints', async () => {
    // True parameters: kA = 2, kB = 5
    // A(t) = kA * t, B(t) = kB * t
    // Row 0 (t=1) only measures A; Row 1 (t=2) only measures B; Row 2 (t=3) measures both.
    const model = makeModel(['A', 'B']);
    const simulate = async (
      overrides: Record<string, number>,
      options: SimulationOptions,
    ): Promise<SimulationResults> => {
      const kA = overrides.kA ?? 1;
      const kB = overrides.kB ?? 1;
      const nSteps = Math.max(1, options.n_steps);
      const data = Array.from({ length: nSteps + 1 }, (_, i) => {
        const t = (options.t_end * i) / nSteps;
        return { time: t, A: kA * t, B: kB * t };
      });
      return { headers: ['time', 'A', 'B'], data };
    };

    const res = await fitParameters({
      model,
      paramBounds: [
        { name: 'kA', initial: 1.5, min: 0.1, max: 10 },
        { name: 'kB', initial: 2.0, min: 0.1, max: 10 },
      ],
      experimentalData: [
        { time: 1, values: { A: 2 } },
        { time: 2, values: { B: 10 } },
        { time: 3, values: { A: 6, B: 15 } },
      ],
      simulate,
      algorithm: 'nelder-mead',
      maxEval: 300,
      ftol: 1e-10,
    });

    // Both kA and kB must be recovered cleanly with near-zero SSE (not corrupted by B(t=1)=0 or dropped B)
    expect(res.params[0]).toBeCloseTo(2, 2);
    expect(res.params[1]).toBeCloseTo(5, 2);
    expect(res.sse).toBeLessThan(1e-4);
    expect(res.rSquared).toBeGreaterThan(0.999);
  });

  it('handles unsorted experimental data timestamps and single-timepoint endpoint data', async () => {
    const model = makeModel(['A']);
    const observedOptions: SimulationOptions[] = [];
    const simulate = async (
      overrides: Record<string, number>,
      options: SimulationOptions,
    ): Promise<SimulationResults> => {
      observedOptions.push(options);
      const kA = overrides.kA ?? 1;
      const nSteps = Math.max(1, options.n_steps);
      const data = Array.from({ length: nSteps + 1 }, (_, i) => {
        const t = (options.t_end * i) / nSteps;
        return { time: t, A: kA * t };
      });
      return { headers: ['time', 'A'], data };
    };

    // Unsorted timestamps: max time is 10, not 2
    const unsortedRes = await fitParameters({
      model,
      paramBounds: [{ name: 'kA', initial: 1, min: 0.1, max: 10 }],
      experimentalData: [
        { time: 10, values: { A: 30 } },
        { time: 2, values: { A: 6 } },
      ],
      simulate,
      maxEval: 100,
    });

    expect(observedOptions[0].t_end).toBe(10);
    expect(unsortedRes.params[0]).toBeCloseTo(3, 2);
    expect(unsortedRes.sse).toBeLessThan(1e-4);

    // Single endpoint measurement must not pass n_steps = 0
    observedOptions.length = 0;
    const singleRes = await fitParameters({
      model,
      paramBounds: [{ name: 'kA', initial: 1, min: 0.1, max: 10 }],
      experimentalData: [{ time: 5, values: { A: 20 } }],
      simulate,
      maxEval: 100,
    });

    expect(observedOptions[0].n_steps).toBeGreaterThanOrEqual(1);
    expect(singleRes.params[0]).toBeCloseTo(4, 2);
    expect(singleRes.sse).toBeLessThan(1e-4);
  });

  it('clamps non-positive initial guess into positive log-space bounds instead of producing NaN', async () => {
    const model = makeModel(['A']);
    const simulate = async (
      overrides: Record<string, number>,
      options: SimulationOptions,
    ): Promise<SimulationResults> => {
      const kA = overrides.kA;
      if (!Number.isFinite(kA)) {
        throw new Error(`Non-finite parameter override: ${kA}`);
      }
      const nSteps = Math.max(1, options.n_steps);
      const data = Array.from({ length: nSteps + 1 }, (_, i) => {
        const t = (options.t_end * i) / nSteps;
        return { time: t, A: kA * t };
      });
      return { headers: ['time', 'A'], data };
    };

    const res = await fitParameters({
      model,
      paramBounds: [{ name: 'kA', initial: 0, min: 0.1, max: 10 }],
      experimentalData: [
        { time: 0, values: { A: 0 } },
        { time: 4, values: { A: 12 } },
      ],
      simulate,
      algorithm: 'nelder-mead',
      maxEval: 100,
    });

    expect(Number.isFinite(res.params[0])).toBe(true);
    expect(res.params[0]).toBeCloseTo(3, 2);
    expect(res.sse).toBeLessThan(1e-4);
  });
});
