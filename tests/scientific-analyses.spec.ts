import { describe, expect, it } from 'vitest';
import { analyzeWithBng3, runFiniteActionsWithBng3 } from '../services/bng3Loader';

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
      const [lnaRes, ssSim] = await Promise.all([
        analyzeWithBng3<{
          isStable: boolean;
          isCovariancePsd: boolean;
          variances: number[];
          fanoFactors: number[];
        }>({
          analysis: 'lna',
          bnglSource: code,
          options: { volume: 1 },
        }),
        runFiniteActionsWithBng3({
          bnglSource: code,
          mode: 'one_phase',
          phaseOptions: { method: 'ode', t_end: 1000, n_steps: 2, steady_state: true },
          includeSpeciesData: true,
        }),
      ]);
      const ans = lnaRes.result;
      const mean = ssSim.terminalState?.species_concentrations ?? [];
      expect(ans.isStable).toBe(true);
      expect(ans.isCovariancePsd).toBe(true);
      expect(mean[0]).toBeCloseTo(50, 6);
      expect(mean[1]).toBeCloseTo(50, 6);
      expect(ans.variances[0]).toBeCloseTo(25, 5);
      expect(ans.variances[1]).toBeCloseTo(25, 5);
      expect(ans.fanoFactors[0]).toBeCloseTo(0.5, 5);
      expect(ans.fanoFactors[1]).toBeCloseTo(0.5, 5);
    }
  });

  it('LNA honors functional feedback rates and fixed reservoir species ($A)', async () => {
    const feedback = build({
      mols: 'A()',
      seeds: 'A() 1',
      obs: 'Molecules nA A()',
      rule: '0 -> A() 110/(1+nA)\n A() -> 0 k',
    });
    const [fbLna, fbSim] = await Promise.all([
      analyzeWithBng3<{ isStable: boolean; isCovariancePsd: boolean; variances: number[] }>({
        analysis: 'lna',
        bnglSource: feedback,
        options: { volume: 1 },
      }),
      runFiniteActionsWithBng3({
        bnglSource: feedback,
        mode: 'one_phase',
          phaseOptions: { method: 'ode', t_end: 1000, n_steps: 2, steady_state: true },
        includeSpeciesData: true,
      }),
    ]);
    expect(fbLna.result.isStable).toBe(true);
    expect(fbLna.result.isCovariancePsd).toBe(true);
    expect(fbSim.terminalState?.species_concentrations?.[0]).toBeCloseTo(10, 6);
    // Exact variance for 110/(1+x) - x at x=10: D=20, A=-1-110/121=-231/121 => C = 20 / (2*231/121) = 1210/231 ≈ 5.238095
    expect(fbLna.result.variances[0]).toBeCloseTo(1210 / 231, 4);

    const reservoir = build({
      seeds: '$A() 10',
      rule: 'A() -> B() k\n B() -> 0 k',
    });
    const [resLna, resSim] = await Promise.all([
      analyzeWithBng3<{ isStable: boolean; isCovariancePsd: boolean; variances: number[] }>({
        analysis: 'lna',
        bnglSource: reservoir,
        options: { volume: 1 },
      }),
      runFiniteActionsWithBng3({
        bnglSource: reservoir,
        mode: 'one_phase',
          phaseOptions: { method: 'ode', t_end: 1000, n_steps: 2, steady_state: true },
        includeSpeciesData: true,
      }),
    ]);
    expect(resLna.result.isStable).toBe(true);
    expect(resSim.terminalState?.species_concentrations?.[0]).toBeCloseTo(10, 6);
    expect(resSim.terminalState?.species_concentrations?.[1]).toBeCloseTo(10, 6);
    expect(resLna.result.variances[0]).toBeCloseTo(0, 6);
    expect(resLna.result.variances[1]).toBeCloseTo(10, 5);
  });

  it('LNA direct BNG3 API succeeds on conserved and fixed models', async () => {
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
    type FimResult = {
      eigenvalues: number[];
      determinant: number;
      rank: number;
      nullspaceDim: number;
      unidentifiableParameters: string[];
    };

    // Zero-information single parameter
    const unusedOnly = build({
      params: 'k 1\n unused 9',
      seeds: 'A() 100',
      rule: 'A() -> B() k',
    });
    const rUnused = (
      await analyzeWithBng3<FimResult>({
        analysis: 'fim',
        bnglSource: unusedOnly,
        options: {
          parameter_names: ['unused'],
          observable_names: ['nA', 'nB'],
          ode_options: { t_end: 1, n_steps: 5 },
          log_parameters: false,
        },
      })
    ).result;
    expect(rUnused.unidentifiableParameters).toEqual(['unused']);
    expect(rUnused.nullspaceDim).toBe(1);

    // k identifiable, unused unidentifiable
    const rBoth = (
      await analyzeWithBng3<FimResult>({
        analysis: 'fim',
        bnglSource: unusedOnly,
        options: {
          parameter_names: ['k', 'unused'],
          observable_names: ['nA', 'nB'],
          ode_options: { t_end: 1, n_steps: 5 },
          log_parameters: false,
        },
      })
    ).result;
    expect(rBoth.unidentifiableParameters).toEqual(['unused']);
    expect(rBoth.rank).toBe(1);

    // Rate 10*k + q: neither k nor q is individually identifiable despite 10x scale factor
    const scaledCollinear = build({
      params: 'k 1\n q 1',
      seeds: 'A() 100',
      rule: 'A() -> B() 10*k+q',
    });
    const rScaled = (
      await analyzeWithBng3<FimResult>({
        analysis: 'fim',
        bnglSource: scaledCollinear,
        options: {
          parameter_names: ['k', 'q'],
          observable_names: ['nA', 'nB'],
          ode_options: { t_end: 1, n_steps: 5 },
          log_parameters: false,
        },
      })
    ).result;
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
