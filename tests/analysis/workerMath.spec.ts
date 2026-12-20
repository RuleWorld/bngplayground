import { describe, expect, it } from 'vitest';
import { analyzeWithBng3, runFiniteActionsWithBng3 } from '../../services/bng3Loader';
import { profileLikelihood } from '../../services/analysis/ProfileLikelihood';

const bnglSource = `begin model
begin parameters
  k 0.2
end parameters
begin molecule types
  A()
end molecule types
begin seed species
  A() 100
end seed species
begin observables
  Molecules X A()
end observables
begin reaction rules
  A() -> 0 k
end reaction rules
end model`;

describe('WASM analysis contract for first-order decay', () => {
  it('fits and replays a nonuniform grid starting at a nonzero time', async () => {
    const times = [2, 2.013, 2.5, 5];
    const values = times.map(t => 100 * Math.exp(-0.7 * (t - 2)));
    const options = {
      parameter_names: ['k'], observable_names: ['X'], time_points: times,
      observed_values: values.map(v => [v]), lower_bounds: [0.01], upper_bounds: [2],
      initial_guess: [0.2], max_evaluations: 500,
    };
    const { result } = await analyzeWithBng3<{ bestParams: number[]; bestCost: number; converged: boolean }>({
      bnglSource, analysis: 'fit_parameters', options: options,
    });
    expect(result.converged).toBe(true);
    expect(result.bestParams[0]).toBeCloseTo(0.7, 4);
    expect(result.bestCost).toBeLessThan(1e-5);
    const sim = await runFiniteActionsWithBng3({
      bnglSource, mode: 'one_phase', parameterOverrides: { k: result.bestParams[0] },
      phaseOptions: { method: 'ode', t_start: times[0], t_end: times[3], sample_times: times },
    });
    expect(sim.data.map(row => row.time)).toEqual(times);
    sim.data.forEach((row, i) => expect(row.X).toBeCloseTo(values[i], 3));
    const profile = async (mle: number[]) => (await analyzeWithBng3<{ bestChi2: number }>({
      bnglSource, analysis: 'profile_likelihood',
      options: { ...options, mle_params: mle, num_grid_points: 15 },
    })).result;
    expect((await profile([0.2])).bestChi2).toBeGreaterThan(1000);
    expect((await profile(result.bestParams)).bestChi2).toBeCloseTo(result.bestCost, 6);
  });
});

it('distinguishes confounding from zero sensitivity in the pinned FIM response', async () => {
  const { result } = await analyzeWithBng3<{ rank: number; unidentifiableParameters: string[] }>({
    bnglSource: bnglSource.replace('k 0.2', 'k 0.2\n  k2 0.2').replace('A() -> 0 k', 'A() -> 0 k\n  A() -> 0 k2'),
    analysis: 'fim',
    options: { parameter_names: ['k', 'k2'], observable_names: ['X'], ode_options: { t_end: 5, n_steps: 30 } },
  });
  expect(result.rank).toBe(1);
  expect(result.unidentifiableParameters).toEqual([]);
});

describe('Julia-parity profile likelihood (MLE-anchored continuation + crossing bisection)', () => {
  it('recovers exact 95% CI on a coarse grid and distinguishes one-sided vs flat confounded profiles', async () => {
    const times = [0, 1, 2, 3, 5];
    const expData = times.map(t => ({ time: t, values: { X: 100 * Math.exp(-0.7 * t) } }));

    // 1. Identifiable 1-parameter decay on wide bounds [0.02, 2] with coarse nGrid=15
    const pl1 = await profileLikelihood({
      simulate: (overrides) => runFiniteActionsWithBng3({
        bnglSource, mode: 'one_phase', parameterOverrides: overrides,
        phaseOptions: { method: 'ode', t_start: 0, t_end: 5, sample_times: times },
      }),
      parameters: { k: 0.7 },
      parameterNames: ['k'],
      experimentalData: expData,
      nGrid: 15,
      bounds: { k: { min: 0.02, max: 2 } },
    });
    expect(pl1.threshold).toBeCloseTo(3.8414588, 4);
    expect(pl1.profiles.k.ciStatus).toBe('bounded');
    expect(pl1.profiles.k.identifiability).toBe('identifiable');
    expect(pl1.profiles.k.ci?.lower).toBeCloseTo(0.6763, 3);
    expect(pl1.profiles.k.ci?.upper).toBeCloseTo(0.7250, 3);

    // 2. Confounded parallel decay (k1 + k2 = 0.7): one-sided on [0.02, 2], flat on [0.1, 0.6]
    const confounded = bnglSource
      .replace('k 0.2', 'k1 0.35\n  k2 0.35')
      .replace('A() -> 0 k', 'A() -> 0 k1\n  A() -> 0 k2');
    const simConfounded = (overrides: Record<string, number>) => runFiniteActionsWithBng3({
      bnglSource: confounded, mode: 'one_phase', parameterOverrides: overrides,
      phaseOptions: { method: 'ode', t_start: 0, t_end: 5, sample_times: times },
    });
    const plOneSided = await profileLikelihood({
      simulate: simConfounded,
      parameters: { k1: 0.35, k2: 0.35 },
      parameterNames: ['k1'],
      nuisanceParameterNames: ['k1', 'k2'],
      experimentalData: expData,
      nGrid: 11,
      bounds: { k1: { min: 0.02, max: 2 }, k2: { min: 0.02, max: 2 } },
      maxReoptEval: 80,
    });
    expect(plOneSided.profiles.k1.ciStatus).toBe('lower_grid_limited');
    expect(plOneSided.profiles.k1.ci).toBeNull();
    expect(plOneSided.profiles.k1.identifiability).toBe('practically_unidentifiable');
    expect(plOneSided.profiles.k1.ciGridRange?.upper).toBeCloseTo(0.705, 2);

    const plFlat = await profileLikelihood({
      simulate: simConfounded,
      parameters: { k1: 0.35, k2: 0.35 },
      parameterNames: ['k1'],
      nuisanceParameterNames: ['k1', 'k2'],
      experimentalData: expData,
      nGrid: 7,
      bounds: { k1: { min: 0.1, max: 0.6 }, k2: { min: 0.1, max: 0.6 } },
      maxReoptEval: 80,
    });
    expect(plFlat.profiles.k1.flat).toBe(true);
    expect(plFlat.profiles.k1.ciStatus).toBe('both_grid_limited');
    expect(plFlat.profiles.k1.identifiability).toBe('structurally_unidentifiable');
  });
});
