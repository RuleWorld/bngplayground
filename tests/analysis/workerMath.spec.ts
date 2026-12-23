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

describe('BNG3 WASM analytical / Julia-package parity suite', () => {
  it('matches GlobalSensitivity.jl Sobol indices on additive and multiplicative models', async () => {
    const additive = `begin model
begin parameters
  k1 1.0
  k2 0.5
end parameters
begin molecule types
  X()
end molecule types
begin seed species
  X() 0
end seed species
begin observables
  Molecules X X()
end observables
begin reaction rules
  0 -> X() k1
  0 -> X() k2
end reaction rules
end model`;
    const sobAdd = (await analyzeWithBng3<{ s1: number[]; sT: number[]; outputVariance: number }>({
      bnglSource: additive, analysis: 'sobol',
      options: { parameter_names: ['k1', 'k2'], lower_bounds: [0, 0], upper_bounds: [2, 1], observable: 'X', metric: 'final', base_samples: 256, t_end: 10 },
    })).result;
    expect(sobAdd.s1[0]).toBeCloseTo(0.8, 1);
    expect(sobAdd.s1[1]).toBeCloseTo(0.2, 1);
    expect(sobAdd.sT[0]).toBeCloseTo(0.8, 1);
    expect(sobAdd.sT[1]).toBeCloseTo(0.2, 1);

    const mult = additive.replace('0 -> X() k1\n  0 -> X() k2', '0 -> X() k1*k2');
    const sobMult = (await analyzeWithBng3<{ s1: number[]; sT: number[] }>({
      bnglSource: mult, analysis: 'sobol',
      options: { parameter_names: ['k1', 'k2'], lower_bounds: [0, 0], upper_bounds: [1, 1], observable: 'X', metric: 'final', base_samples: 256, t_end: 10 },
    })).result;
    expect(sobMult.s1[0]).toBeCloseTo(3 / 7, 1);
    expect(sobMult.sT[0]).toBeCloseTo(4 / 7, 1);
    expect(sobMult.sT[0]).toBeGreaterThan(sobMult.s1[0]);
  });

  it('matches exact linear and log-parameter Fisher Information eigenvalues and standard errors', async () => {
    const k = 0.2;
    let exactF = 0;
    for (let i = 0; i <= 50; i++) {
      const t = (5 * i) / 50;
      const dXdk = -t * 100 * Math.exp(-k * t);
      exactF += dXdk * dXdk;
    }
    const fimLin = (await analyzeWithBng3<{ eigenvalues: number[]; paramStdErrors: number[]; rank: number }>({
      bnglSource, analysis: 'fim',
      options: { parameter_names: ['k'], observable_names: ['X'], log_parameters: false, ode_options: { t_end: 5, n_steps: 50 } },
    })).result;
    expect(fimLin.rank).toBe(1);
    expect(fimLin.eigenvalues[0]).toBeCloseTo(exactF, 1);
    expect(fimLin.paramStdErrors[0]).toBeCloseTo(1 / Math.sqrt(exactF), 6);

    const fimLog = (await analyzeWithBng3<{ eigenvalues: number[]; paramStdErrors: number[]; rank: number }>({
      bnglSource, analysis: 'fim',
      options: { parameter_names: ['k'], observable_names: ['X'], log_parameters: true, ode_options: { t_end: 5, n_steps: 50 } },
    })).result;
    expect(fimLog.eigenvalues[0]).toBeCloseTo(k * k * exactF, 1);
    expect(fimLog.paramStdErrors[0]).toBeCloseTo(1 / (k * Math.sqrt(exactF)), 6);
  });

  it('matches BifurcationKit.jl on Brusselator Hopf (B=2, omega=1) and toggle switch bistability (alpha=2)', async () => {
    const brusselator = `begin model
begin parameters
  A 1.0
  B 1.5
end parameters
begin molecule types
  X()
  Y()
end molecule types
begin seed species
  X() 1.0
  Y() 1.5
end seed species
begin observables
  Molecules X X()
  Molecules Y Y()
end observables
begin reaction rules
  0 -> X() A
  X() + X() + Y() -> X() + X() + X() 2
  X() -> Y() B
  X() -> 0 1
end reaction rules
end model`;
    const bifBruss = (await analyzeWithBng3<{ hasHopf: boolean; bifurcations: Array<{ type: string; paramValue: number; frequency?: number }> }>({
      bnglSource: brusselator, analysis: 'bifurcation_stability',
      options: { parameter_name: 'B', param_min: 1.0, param_max: 3.0, num_steps: 40, bidirectional: false },
    })).result;
    expect(bifBruss.hasHopf).toBe(true);
    const hopf = bifBruss.bifurcations.find(b => b.type.toLowerCase() === 'hopf');
    expect(hopf).toBeDefined();
    expect(hopf!.paramValue).toBeCloseTo(2.0, 3);
    expect(hopf!.frequency).toBeCloseTo(1.0, 2);

    const toggle = `begin model
begin parameters
  alpha 4.0
end parameters
begin molecule types
  U()
  V()
end molecule types
begin seed species
  U() 4.0
  V() 0.1
end seed species
begin observables
  Molecules U U()
  Molecules V V()
end observables
begin functions
  prodU() = alpha / (1 + V*V)
  prodV() = alpha / (1 + U*U)
end functions
begin reaction rules
  0 -> U() prodU()
  U() -> 0 1
  0 -> V() prodV()
  V() -> 0 1
end reaction rules
end model`;
    const bifToggle = (await analyzeWithBng3<{ hasBistability: boolean; hasSaddleNode: boolean; bifurcations: Array<{ type: string; paramValue: number }> }>({
      bnglSource: toggle, analysis: 'bifurcation_stability',
      options: { parameter_name: 'alpha', param_min: 1.0, param_max: 4.0, num_steps: 40, bidirectional: true },
    })).result;
    // Symmetric toggle switch has a pitchfork bifurcation at alpha = 2: forward continuation from
    // alpha = 1 stays on the symmetric branch U = V (unstable for alpha > 2), so BNG3 (which
    // requires both branches to be stable for hysteresis) reports hasBistability = false while
    // pinpointing the real-eigenvalue crossing at alpha = 2.
    expect(bifToggle.hasBistability).toBe(false);
    expect(bifToggle.hasSaddleNode).toBe(true);
    const sn = bifToggle.bifurcations.find(b => b.type.toLowerCase() === 'saddle_node');
    expect(sn).toBeDefined();
    expect(sn!.paramValue).toBeCloseTo(2.0, 2);

    // Asymmetric toggle switch (sweeping alphaU with fixed alphaV = 4) exhibits genuine
    // two-stable-branch hysteresis and fold bifurcations.
    const asymmetricToggle = `begin model
begin parameters
  alphaU 4.0
  alphaV 4.0
end parameters
begin molecule types
  U()
  V()
end molecule types
begin seed species
  U() 4.0
  V() 0.1
end seed species
begin observables
  Molecules U U()
  Molecules V V()
end observables
begin functions
  prodU() = alphaU / (1 + V*V)
  prodV() = alphaV / (1 + U*U)
end functions
begin reaction rules
  0 -> U() prodU()
  U() -> 0 1
  0 -> V() prodV()
  V() -> 0 1
end reaction rules
end model`;
    const bifAsym = (await analyzeWithBng3<{ hasBistability: boolean; hasSaddleNode: boolean; bifurcations: Array<{ type: string; paramValue: number }> }>({
      bnglSource: asymmetricToggle, analysis: 'bifurcation_stability',
      options: { parameter_name: 'alphaU', param_min: 0.5, param_max: 6.0, num_steps: 40, bidirectional: true },
    })).result;
    expect(bifAsym.hasBistability).toBe(true);
    expect(bifAsym.hasSaddleNode).toBe(true);
  });

  it('matches Catalyst.jl / MomentClosure.jl on conservation laws, CRNT deficiency, LNA Poisson variance, and integrated flux', async () => {
    const binding = `begin model
begin parameters
  kf 0.1
  kr 0.05
end parameters
begin molecule types
  A(b)
  B(a)
end molecule types
begin seed species
  A(b) 100
  B(a) 80
end seed species
begin observables
  Molecules C A(b!1).B(a!1)
end observables
begin reaction rules
  A(b) + B(a) <-> A(b!1).B(a!1) kf, kr
end reaction rules
end model`;
    const cons = (await analyzeWithBng3<{ numLaws: number }>({ bnglSource: binding, analysis: 'conservation_laws', options: {} })).result;
    expect(cons.numLaws).toBe(2);
    const crnt = (await analyzeWithBng3<{ deficiency: number; isWeaklyReversible: boolean }>({ bnglSource: binding, analysis: 'crnt', options: {} })).result;
    expect(crnt.deficiency).toBe(0);
    expect(crnt.isWeaklyReversible).toBe(true);

    const birthDeath = `begin model
begin parameters
  ksyn 10
  kdeg 0.5
end parameters
begin molecule types
  X()
end molecule types
begin seed species
  X() 0
end seed species
begin observables
  Molecules X X()
end observables
begin reaction rules
  0 -> X() ksyn
  X() -> 0 kdeg
end reaction rules
end model`;
    const lna = (await analyzeWithBng3<{ means: number[][]; variances: number[][]; fano: number[][] }>({
      bnglSource: birthDeath, analysis: 'lna', options: { t_end: 50, n_steps: 50 },
    })).result;
    expect(lna.means.at(-1)![0]).toBeCloseTo(20, 4);
    expect(lna.variances.at(-1)![0]).toBeCloseTo(20, 4);
    expect(lna.fano.at(-1)![0]).toBeCloseTo(1, 4);

    const flux = (await analyzeWithBng3<{ integratedReactionFlux: number[] }>({
      bnglSource: birthDeath, analysis: 'flux', options: { t_end: 200, n_steps: 100 },
    })).result;
    expect(flux.integratedReactionFlux[0]).toBeCloseTo(2000, 1);
  });
});
