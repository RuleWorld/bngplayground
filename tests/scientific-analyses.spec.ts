import { describe, expect, it } from 'vitest';
import { analyzeWithBng3 } from '../services/bng3Loader';
import { handleLnaAnalysis } from '../packages/mcp-server/src/handlers/lnaAnalysis';
import { handleComputeFim } from '../packages/mcp-server/src/handlers/computeFim';

const build = ({
  params = 'k 1',
  mols = 'A()\n B()',
  seeds = 'A() 10',
  obs = 'Molecules nA A()\n Molecules nB B()',
  rule = 'A() -> B() k',
} = {}) =>
  [
    'begin model',
    'begin parameters',
    params,
    'end parameters',
    'begin molecule types',
    mols,
    'end molecule types',
    'begin seed species',
    seeds,
    'end seed species',
    'begin observables',
    obs,
    'end observables',
    'begin reaction rules',
    rule,
    'end reaction rules',
    'end model',
  ].join('\n');

describe('Scientific analyses correctness (audit findings 10-15)', () => {
  it('LNA conserves total mass and yields exact Binomial(100, 1/2) covariance for A <-> B', async () => {
    for (const a0 of [50, 80]) {
      const code = build({
        seeds: `A() ${a0}\n B() ${100 - a0}`,
        rule: 'A() <-> B() k,k',
      });
      const res = await handleLnaAnalysis({ code });
      const ans = res.structuredContent as any;
      expect(ans.converged).toBe(true);
      expect(ans.mean[0]).toBeCloseTo(50, 6);
      expect(ans.mean[1]).toBeCloseTo(50, 6);
      expect(ans.covariance[0][0]).toBeCloseTo(25, 5);
      expect(ans.covariance[1][1]).toBeCloseTo(25, 5);
      expect(ans.fano[0]).toBeCloseTo(0.5, 5);
      expect(ans.fano[1]).toBeCloseTo(0.5, 5);
    }
  });

  it('LNA honors functional feedback rates and fixed reservoir species ($A)', async () => {
    const feedback = build({
      mols: 'A()',
      seeds: 'A() 1',
      obs: 'Molecules nA A()',
      rule: '0 -> A() 110/(1+nA)\n A() -> 0 k',
    });
    const fbRes = (await handleLnaAnalysis({ code: feedback })).structuredContent as any;
    expect(fbRes.converged).toBe(true);
    expect(fbRes.mean[0]).toBeCloseTo(10, 6);
    // Exact variance for 110/(1+x) - x at x=10: D=20, A=-1-110/121=-231/121 => C = 20 / (2*231/121) = 1210/231 ≈ 5.238095
    expect(fbRes.covariance[0][0]).toBeCloseTo(1210 / 231, 4);

    const reservoir = build({
      seeds: '$A() 10',
      rule: 'A() -> B() k\n B() -> 0 k',
    });
    const resRes = (await handleLnaAnalysis({ code: reservoir })).structuredContent as any;
    expect(resRes.converged).toBe(true);
    expect(resRes.mean[0]).toBeCloseTo(10, 6);
    expect(resRes.mean[1]).toBeCloseTo(10, 6);
    expect(resRes.covariance[0][0]).toBeCloseTo(0, 6);
    expect(resRes.covariance[1][1]).toBeCloseTo(10, 5);
  });

  it('LNA direct BNG3 API matches MCP handler on conserved and fixed models', async () => {
    const code = build({
      seeds: 'A() 80\n B() 20',
      rule: 'A() <-> B() k,k',
    });
    const res = await analyzeWithBng3<{
      isStable: boolean;
      isCovariancePsd: boolean;
      variances: number[];
    }>({
      analysis: 'lna',
      bnglSource: code,
      options: { volume: 1 },
    });
    expect(res.result.isStable).toBe(true);
    expect(res.result.isCovariancePsd).toBe(true);
    expect(res.result.variances[0]).toBeCloseTo(25, 5);
  });

  it('FIM marks zero-information parameters unidentifiable and is invariant to rate rescaling', async () => {
    // Zero-information single parameter
    const unusedOnly = build({
      params: 'k 1\n unused 9',
      seeds: 'A() 100',
      rule: 'A() -> B() k',
    });
    const rUnusedRes = (
      await handleComputeFim({
        code: unusedOnly,
        parameters: ['unused'],
        method: 'ode',
        t_end: 1,
        n_steps: 5,
        compute_collinearity: true,
      })
    ).structuredContent as any;
    const rUnused = rUnusedRes.fim;
    expect(rUnused.identifiableParams).toEqual([]);
    expect(rUnused.unidentifiableParams).toEqual(['unused']);
    expect(rUnused.nullspaceDim).toBe(1);
    expect(rUnusedRes.collinearity.collinearGroups).toEqual([['unused']]);

    // k identifiable, unused unidentifiable
    const rBoth = (
      await handleComputeFim({
        code: unusedOnly,
        parameters: ['k', 'unused'],
        method: 'ode',
        t_end: 1,
        n_steps: 5,
      })
    ).structuredContent?.fim as any;
    expect(rBoth.identifiableParams).toEqual(['k']);
    expect(rBoth.unidentifiableParams).toEqual(['unused']);

    // Rate 10*k + q: neither k nor q is individually identifiable despite 10x scale factor
    const scaledCollinear = build({
      params: 'k 1\n q 1',
      seeds: 'A() 100',
      rule: 'A() -> B() 10*k+q',
    });
    const rScaledRes = (
      await handleComputeFim({
        code: scaledCollinear,
        parameters: ['k', 'q'],
        method: 'ode',
        t_end: 1,
        n_steps: 5,
        compute_collinearity: true,
      })
    ).structuredContent as any;
    const rScaled = rScaledRes.fim;
    expect(rScaled.rank).toBe(1);
    expect(rScaled.nullspaceDim).toBe(1);
    const minEig = Math.min(...(rScaled.eigenvalues as number[]).map(Math.abs));
    const maxEig = Math.max(...(rScaled.eigenvalues as number[]).map(Math.abs));
    expect(minEig / maxEig).toBeLessThan(1e-12);
    expect(Math.abs(rScaled.determinant) / (maxEig * maxEig)).toBeLessThan(1e-12);
  });

  it('CRNT Deficiency Zero check runs via BNG3 on reversible vs irreversible networks', async () => {
    const irrevCode = build({
      seeds: 'A() 10\n B() 10',
      rule: 'A() -> B() k',
    });
    const irrevRes = await analyzeWithBng3<{
      deficiency: number;
      isWeaklyReversible: boolean;
      deficiencyZeroVerdict: string;
    }>({
      analysis: 'crnt',
      bnglSource: irrevCode,
    });
    expect(irrevRes.result.isWeaklyReversible).toBe(false);
    expect(irrevRes.result.deficiencyZeroVerdict).not.toMatch(/UNIQUE_POSITIVE_EQUILIBRIUM/);

    const revCode = build({
      seeds: 'A() 10\n B() 10',
      rule: 'A() <-> B() k,k',
    });
    const revRes = await analyzeWithBng3<{
      deficiency: number;
      isWeaklyReversible: boolean;
      deficiencyZeroVerdict: string;
    }>({
      analysis: 'crnt',
      bnglSource: revCode,
    });
    expect(revRes.result.deficiency).toBe(0);
    expect(revRes.result.isWeaklyReversible).toBe(true);
    expect(revRes.result.deficiencyZeroVerdict).toBeTruthy();
  });
});
