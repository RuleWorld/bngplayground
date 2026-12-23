import { describe, it, expect } from 'vitest';
import { differentialEvolution } from '../../services/analysis/optimization/differentialEvolution';
import { nelderMead } from '../../services/analysis/optimization/nelderMead';

describe('Optimizer abort state integrity', () => {
  it('differentialEvolution does not treat unevaluated trial slots as 0 fitness when aborted mid-generation', async () => {
    const controller = new AbortController();
    let calls = 0;

    // Objective is strictly >= 100 everywhere so a valid result can NEVER have value < 100.
    const objective = async (x: number[]) => {
      calls++;
      const val = 100 + (x[0] - 0.5) ** 2;
      // Abort after initial population (popSize=6) plus 2 trials of generation 1
      if (calls === 8) {
        controller.abort();
      }
      return val;
    };

    const res = await differentialEvolution(objective, [0.2], {
      lowerBounds: [0],
      upperBounds: [1],
      popSize: 6,
      maxParallel: 2,
      maxEval: 100,
      seed: 123,
      signal: controller.signal,
    });

    expect(res.stopReason).toBe('aborted');
    expect(res.converged).toBe(false);
    // Must never return an uninitialized 0 from unevaluated trialFitness slots
    expect(res.value).toBeGreaterThanOrEqual(100);
    expect(Number.isFinite(res.value)).toBe(true);
  });

  it('differentialEvolution does not treat unevaluated initial population slots as 0 fitness when aborted during init', async () => {
    const controller = new AbortController();
    let calls = 0;

    const objective = async (x: number[]) => {
      calls++;
      if (calls === 2) {
        controller.abort();
      }
      return 50 + x[0] * x[0];
    };

    const res = await differentialEvolution(objective, [0.4], {
      lowerBounds: [0],
      upperBounds: [1],
      popSize: 6,
      maxParallel: 2,
      maxEval: 100,
      seed: 7,
      signal: controller.signal,
    });

    expect(res.stopReason).toBe('aborted');
    expect(res.value).toBeGreaterThanOrEqual(50);
  });

  it('nelderMead does not pick unevaluated 0-initialized simplex vertices when aborted during initial simplex evaluation', async () => {
    const controller = new AbortController();
    let calls = 0;

    // Objective is strictly >= 25 everywhere.
    const objective = async (x: number[]) => {
      calls++;
      if (calls === 1) {
        controller.abort();
      }
      return 25 + x[0] * x[0] + x[1] * x[1];
    };

    const res = await nelderMead(objective, [2, 3], {
      maxEval: 50,
      signal: controller.signal,
    });

    expect(res.stopReason).toBe('aborted');
    expect(res.converged).toBe(false);
    // Vertex 0 was evaluated at (2, 3) => 25 + 4 + 9 = 38; vertices 1 and 2 were never evaluated.
    expect(res.value).toBeCloseTo(38, 10);
    expect(res.x).toEqual([2, 3]);
  });

  it('nelderMead stops shrink evaluations immediately when aborted mid-shrink', async () => {
    const controller = new AbortController();
    let evalCount = 0;
    let shrinkStarted = false;

    // Construct a high-dimensional function that forces a shrink step
    // (reflection and inside contraction both worse than worst vertex).
    const objective = async (x: number[]) => {
      evalCount++;
      // Initial simplex has 6 vertices for dim=5
      if (evalCount <= 6) {
        return evalCount === 1 ? 10 : 100;
      }
      // Reflection (eval 7) and contraction (eval 8) return huge values to trigger shrink
      if (evalCount === 7 || evalCount === 8) {
        return 1000;
      }
      // First shrink evaluation (eval 9) aborts
      shrinkStarted = true;
      controller.abort();
      return 50 + x[0] * x[0];
    };

    const res = await nelderMead(objective, [1, 1, 1, 1, 1], {
      maxEval: 100,
      signal: controller.signal,
    });

    expect(shrinkStarted).toBe(true);
    expect(res.stopReason).toBe('aborted');
    // Should not evaluate remaining 4 shrink vertices after abort on eval 9
    expect(evalCount).toBe(9);
    expect(res.value).toBe(10);
  });
});
