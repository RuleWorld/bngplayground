import { describe, expect, it } from 'vitest';
import {
  parseBNGLStrict,
  generateExpandedNetwork,
  loadEvaluator,
  computeLNASteadyState,
  computeFIM,
  analyzeNetwork,
  checkDeficiencyZeroTheorem,
  Rxn,
} from '@bngplayground/engine';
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
      expect(ans.covariance[0][1]).toBeCloseTo(-25, 5);
      expect(ans.covariance[1][0]).toBeCloseTo(-25, 5);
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

  it('LNA direct engine API matches MCP handler on conserved and fixed models', async () => {
    await loadEvaluator();
    const code = build({
      seeds: 'A() 80\n B() 20',
      rule: 'A() <-> B() k,k',
    });
    const expanded = await generateExpandedNetwork(parseBNGLStrict(code), () => {}, () => {});
    const res = computeLNASteadyState({
      model: expanded,
      species: expanded.species,
      reactions: expanded.reactions ?? [],
      volume: 1,
    });
    expect(res.converged).toBe(true);
    expect(res.mean[0]).toBeCloseTo(50, 6);
    expect(res.covariance[0][0]).toBeCloseTo(25, 5);
  });

  it('FIM marks zero-information parameters unidentifiable and is invariant to rate rescaling', async () => {
    // Zero-information single parameter
    const unusedOnly = build({
      params: 'k 1\n unused 9',
      seeds: 'A() 100',
      rule: 'A() -> B() k',
    });
    const rUnused = (
      await handleComputeFim({
        code: unusedOnly,
        parameters: ['unused'],
        method: 'ode',
        t_end: 1,
        n_steps: 5,
      })
    ).structuredContent?.fim as any;
    expect(rUnused.identifiableParams).toEqual([]);
    expect(rUnused.unidentifiableParams).toEqual(['unused']);
    expect(rUnused.nullspaceCombinations.length).toBe(1);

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
    const rScaled = (
      await handleComputeFim({
        code: scaledCollinear,
        parameters: ['k', 'q'],
        method: 'ode',
        t_end: 1,
        n_steps: 5,
      })
    ).structuredContent?.fim as any;
    expect(rScaled.identifiableParams).toEqual([]);
    expect(rScaled.unidentifiableParams).toEqual(['k', 'q']);
    expect(rScaled.nullspaceCombinations[0].components.map((c: any) => c.name)).toEqual(['k', 'q']);
  });

  it('FIM rejects perturbed simulations with mismatched time grids', async () => {
    await expect(
      computeFIM({
        parameters: { k: 1 },
        parameterNames: ['k'],
        simulate: async ({ k }) => ({
          data: [
            { time: 0, nA: 0 },
            { time: k, nA: k },
          ],
        }),
      })
    ).rejects.toThrow(/mismatched time coordinate/i);
  });

  it('CRNT Deficiency Zero check rejects inactive (zero-rate) reactions that break weak reversibility', () => {
    const inactive = analyzeNetwork([new Rxn([0], [1], 0), new Rxn([1], [0], 1)], 2);
    const inactiveCheck = checkDeficiencyZeroTheorem(inactive);
    expect(inactiveCheck.applies).toBe(false);
    expect(inactiveCheck.hasUniqueStableSSS).toBe(false);

    const active = analyzeNetwork([new Rxn([0], [1], 1), new Rxn([1], [0], 1)], 2);
    const activeCheck = checkDeficiencyZeroTheorem(active);
    expect(activeCheck.applies).toBe(true);
    expect(activeCheck.hasUniqueStableSSS).toBe(true);
    expect(activeCheck.explanation).toMatch(/strictly positive mass-action/i);
  });
});
