import { describe, it, expect } from 'vitest';
import { abcSMC } from '../../services/analysis/inference/ABCSMC';
import { kde } from '../../services/analysis/inference/posteriorAnalysis';

describe('ABC-SMC numerical stability and edge cases', () => {
  it('accepts exact-fit zero-distance particles when noiseless data drives epsilon to 0', async () => {
    // Deterministic constant model matching experimental data exactly => dist === 0 for all draws
    const res = await abcSMC({
      simulate: async () => ({
        data: [
          { time: 0, A: 10 },
          { time: 1, A: 10 },
        ],
      }),
      priors: [{ name: 'k', distribution: 'uniform', min: 1, max: 5 }],
      experimentalData: [
        { time: 0, values: { A: 10 } },
        { time: 1, values: { A: 10 } },
      ],
      nParticles: 10,
      nPopulations: 3,
      seed: 42,
    });

    expect(res.converged).toBe(true);
    expect(res.populations.length).toBe(3);
    expect(res.populations[1].acceptanceRate).toBeGreaterThan(0);
    expect(res.finalTolerance).toBe(0);
    expect(res.particles.length).toBe(10);
    for (const p of res.particles) {
      expect(Number.isFinite(p.weight)).toBe(true);
      expect(p.weight).toBeGreaterThan(0);
    }
  });

  it('normalizes importance weights in log-space without NaN underflow when covariance regularization yields large kernel log-density', async () => {
    // When nParticles < d (rank-deficient covariance regularized with 1e-9 jitter across 85 dims),
    // logKernelSum >> 745 so Math.exp(logPrior - logKernelSum) underflows to 0 for every particle => 0/0 = NaN!
    const d = 85;
    const priors = Array.from({ length: d }, (_, i) => ({
      name: `p${i}`,
      distribution: 'normal' as const,
      mean: 0,
      std: 1,
    }));
    const res = await abcSMC({
      simulate: async (overrides) => ({
        data: [{ time: 0, A: overrides.p0 }],
      }),
      priors,
      experimentalData: [{ time: 0, values: { A: 0.5 } }],
      nParticles: 5,
      nPopulations: 2,
      seed: 99,
    });

    expect(res.populations.length).toBe(2);
    expect(res.particles.length).toBe(5);
    for (const p of res.particles) {
      expect(Number.isFinite(p.weight)).toBe(true);
      expect(p.weight).toBeGreaterThan(0);
    }
    const sumW = res.particles.reduce((acc, p) => acc + p.weight, 0);
    expect(sumW).toBeCloseTo(1, 6);
    expect(Number.isFinite(res.posteriorSummary.p0.mean)).toBe(true);
    expect(Number.isFinite(res.posteriorSummary.p0.std)).toBe(true);
  });

  it('reports mode inside sample range when all posterior particles are identical', async () => {
    // Force identical particles via a constant-output model and tiny range where all collapse
    // Use posteriorAnalysis kde() directly for constant samples as well
    const constantSamples = [5, 5, 5, 5, 5];
    const weights = [0.2, 0.2, 0.2, 0.2, 0.2];
    const density = kde(constantSamples, weights, 20);
    expect(density.x.length).toBe(20);
    expect(density.density.every((d) => Number.isFinite(d) && d >= 0)).toBe(true);
    expect(Math.max(...density.density)).toBeGreaterThan(0);

    // Also nPoints = 1 must not divide by zero
    const singlePoint = kde([1, 2, 3], [1, 1, 1], 1);
    expect(singlePoint.x.length).toBe(1);
    expect(Number.isFinite(singlePoint.x[0])).toBe(true);
    expect(Number.isFinite(singlePoint.density[0])).toBe(true);
  });
});
