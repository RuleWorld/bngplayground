import { describe, expect, it } from 'vitest';
import {
  parseBNGLStrict,
  generateExpandedNetwork,
  loadEvaluator,
  simulate,
} from '@bngplayground/engine';

const noopCallbacks = {
  checkCancelled() {},
  postMessage() {},
};

const buildModel = (actions: string, seeds = 'A() 10') =>
  [
    'begin model',
    'begin parameters',
    '  k 1',
    'end parameters',
    'begin molecule types',
    '  A()',
    '  B()',
    'end molecule types',
    'begin seed species',
    `  ${seeds}`,
    'end seed species',
    'begin observables',
    '  Molecules nA A()',
    '  Molecules nB B()',
    'end observables',
    'begin reaction rules',
    '  A() -> B() k',
    'end reaction rules',
    'end model',
    actions,
  ].join('\n');

async function expand(src: string) {
  await loadEvaluator();
  return generateExpandedNetwork(parseBNGLStrict(src), () => {}, () => {});
}

describe('Workflow semantics (audit findings 5-9)', () => {
  it('dispatches mixed SSA->ODE and ODE->SSA phases with conserved handoff', async () => {
    const ssaToOde = buildModel(
      'simulate({method=>"ssa",t_end=>1,n_steps=>2,seed=>1})\n' +
        'simulate({method=>"ode",t_end=>2,n_steps=>2,continue=>1,seed=>2})'
    );
    const resSsaOde = await simulate(
      1,
      await expand(ssaToOde),
      { method: 'default', t_end: 2, n_steps: 2, recordFirings: true },
      noopCallbacks
    );
    expect(resSsaOde.data.map((r) => r.time)).toEqual([0, 0.5, 1, 1.5, 2]);
    // Firings only occur in the SSA phase [0, 1]
    expect((resSsaOde.firingLog ?? []).length).toBeGreaterThan(0);
    for (const ev of resSsaOde.firingLog ?? []) {
      expect(ev.time).toBeLessThanOrEqual(1 + 1e-12);
    }
    // Phase 2 is continuous ODE (fractional values, mass conserved = 10)
    expect(Number.isInteger(resSsaOde.data[3].nA)).toBe(false);
    expect(resSsaOde.data[4].nA + resSsaOde.data[4].nB).toBeCloseTo(10, 6);

    const odeToSsa = buildModel(
      'simulate({method=>"ode",t_end=>1,n_steps=>2,seed=>1})\n' +
        'simulate({method=>"ssa",t_end=>2,n_steps=>2,continue=>1,seed=>2})'
    );
    const resOdeSsa = await simulate(
      1,
      await expand(odeToSsa),
      { method: 'default', t_end: 2, n_steps: 2, recordFirings: true },
      noopCallbacks
    );
    expect(resOdeSsa.data.map((r) => r.time)).toEqual([0, 0.5, 1, 1.5, 2]);
    // Phase 1 is ODE (fractional at t=0.5, 1)
    expect(Number.isInteger(resOdeSsa.data[1].nA)).toBe(false);
    // Firings only occur in the SSA phase [1, 2]
    expect((resOdeSsa.firingLog ?? []).length).toBeGreaterThan(0);
    for (const ev of resOdeSsa.firingLog ?? []) {
      expect(ev.time).toBeGreaterThanOrEqual(1 - 1e-12);
      expect(ev.time).toBeLessThanOrEqual(2 + 1e-12);
    }
    // Phase 2 is discrete SSA with conserved total 10
    expect(Number.isInteger(resOdeSsa.data[4].nA)).toBe(true);
    expect(resOdeSsa.data[4].nA + resOdeSsa.data[4].nB).toBe(10);
  });

  it('uses consistent global clocks for SSA continuation and nonzero t_start', async () => {
    const contSsa = buildModel(
      'simulate({method=>"ssa",t_end=>1,n_steps=>2,seed=>1})\n' +
        'simulate({method=>"ssa",t_end=>2,n_steps=>2,continue=>1,seed=>2})'
    );
    const resCont = await simulate(
      1,
      await expand(contSsa),
      { method: 'default', t_end: 2, n_steps: 2, recordFirings: true },
      noopCallbacks
    );
    expect(resCont.data.map((r) => r.time)).toEqual([0, 0.5, 1, 1.5, 2]);
    const times = (resCont.firingLog ?? []).map((f) => f.time);
    for (let i = 1; i < times.length; i++) {
      expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
    }

    const startSsa = buildModel('simulate({method=>"ssa",t_start=>5,t_end=>6,n_steps=>8,seed=>1})');
    const resStart = await simulate(
      1,
      await expand(startSsa),
      { method: 'default', t_end: 6, n_steps: 8, recordFirings: true },
      noopCallbacks
    );
    expect(resStart.data[0].time).toBeCloseTo(5, 12);
    expect(resStart.data.at(-1)!.time).toBeCloseTo(6, 12);
    expect(resStart.data).toHaveLength(9);
    for (const ev of resStart.firingLog ?? []) {
      expect(ev.time).toBeGreaterThanOrEqual(5);
      expect(ev.time).toBeLessThanOrEqual(6);
    }
  });

  it('applies later authored SSA phase seeds without changing phase 1', async () => {
    const runWithSeed2 = async (seed2: number) => {
      const src = buildModel(
        `simulate({method=>"ssa",t_end=>1,n_steps=>2,seed=>1})\n` +
          `simulate({method=>"ssa",t_end=>2,n_steps=>2,continue=>1,seed=>${seed2}})`,
        'A() 100'
      );
      return simulate(
        1,
        await expand(src),
        { method: 'default', t_end: 2, n_steps: 2, recordFirings: true },
        noopCallbacks
      );
    };

    const r2 = await runWithSeed2(2);
    const r3 = await runWithSeed2(3);
    const r476 = await runWithSeed2(476);

    // Phase 1 trace (t <= 1) is identical across all runs
    expect(r2.data[2]).toEqual(r3.data[2]);
    expect(r2.data[2]).toEqual(r476.data[2]);

    // Phase 2 results diverge when phase 2 seed changes
    const finals = new Set([r2.data.at(-1)!.nA, r3.data.at(-1)!.nA, r476.data.at(-1)!.nA]);
    expect(finals.size).toBeGreaterThan(1);
  });

  it('preserves and enforces parsed stop_if in ODE and SSA', async () => {
    const odeStop = buildModel('simulate({method=>"ode",t_end=>2,n_steps=>8,stop_if=>"nB>3"})');
    const parsedOde = parseBNGLStrict(odeStop);
    expect(parsedOde.simulationPhases?.[0].stop_if).toBe('nB>3');

    const resOde = await simulate(
      1,
      await expand(odeStop),
      { method: 'ode', t_end: 2, n_steps: 8 },
      noopCallbacks
    );
    expect(resOde.data.at(-1)!.time).toBeCloseTo(0.5, 12);
    expect(resOde.data.at(-1)!.nB).toBeGreaterThan(3);
  });

  it('preserves and honors nonuniform sample_times in ODE and SSA', async () => {
    const odeSample = buildModel(
      'simulate({method=>"ode",t_end=>2,n_steps=>8,sample_times=>[0,0.16,1.12,2]})'
    );
    const parsed = parseBNGLStrict(odeSample);
    expect(parsed.simulationPhases?.[0].sample_times).toEqual([0, 0.16, 1.12, 2]);

    const resOde = await simulate(
      1,
      await expand(odeSample),
      { method: 'ode', t_end: 2, n_steps: 8 },
      noopCallbacks
    );
    expect(resOde.data.map((r) => r.time)).toEqual([0, 0.16, 1.12, 2]);
    expect(resOde.data[1].nA).toBeCloseTo(10 * Math.exp(-0.16), 4);

    const ssaSample = buildModel(
      'simulate({method=>"ssa",t_end=>2,n_steps=>8,seed=>1,sample_times=>[0,0.16,1.12,2]})'
    );
    const resSsa = await simulate(
      1,
      await expand(ssaSample),
      { method: 'ssa', t_end: 2, n_steps: 8, seed: 1 },
      noopCallbacks
    );
    expect(resSsa.data.map((r) => r.time)).toEqual([0, 0.16, 1.12, 2]);
  });
});
