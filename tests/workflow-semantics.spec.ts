import { describe, expect, it } from 'vitest';
import { runFiniteActionsWithBng3 } from '../services/bng3Loader';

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

async function runAuthored(src: string, recordFirings = true) {
  return runFiniteActionsWithBng3({
    bnglSource: src,
    mode: 'authored',
    recordFirings,
  });
}

describe('Workflow semantics (audit findings 5-9)', () => {
  it('dispatches mixed SSA->ODE and ODE->SSA phases with conserved handoff', async () => {
    const ssaToOde = buildModel(
      'simulate({method=>"ssa",t_end=>1,n_steps=>2,seed=>1})\n' +
        'simulate({method=>"ode",t_end=>2,n_steps=>2,continue=>1,seed=>2})'
    );
    const resSsaOde = await runAuthored(ssaToOde, true);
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
    const resOdeSsa = await runAuthored(odeToSsa, true);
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
    const resCont = await runAuthored(contSsa, true);
    expect(resCont.data.map((r) => r.time)).toEqual([0, 0.5, 1, 1.5, 2]);
    const times = (resCont.firingLog ?? []).map((f) => f.time);
    for (let i = 1; i < times.length; i++) {
      expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
    }

    const startSsa = buildModel('simulate({method=>"ssa",t_start=>5,t_end=>6,n_steps=>8,seed=>1})');
    const resStart = await runAuthored(startSsa, true);
    expect(resStart.data[0].time).toBeCloseTo(5, 12);
    expect(resStart.data.at(-1)!.time).toBeCloseTo(6, 12);
    expect(resStart.data).toHaveLength(9);
    for (const ev of resStart.firingLog ?? []) {
      expect(ev.time).toBeGreaterThanOrEqual(5);
      expect(ev.time).toBeLessThanOrEqual(6);
    }
  });

  it('preserves SSA seed determinism and continuous RNG state across continued phases', async () => {
    const runWithSeed1 = async (seed1: number) => {
      const src = buildModel(
        `simulate({method=>"ssa",t_end=>1,n_steps=>2,seed=>${seed1}})\n` +
          `simulate({method=>"ssa",t_end=>2,n_steps=>2,continue=>1})`,
        'A() 100'
      );
      return runAuthored(src, true);
    };

    const r1a = await runWithSeed1(1);
    const r1b = await runWithSeed1(1);
    const r2 = await runWithSeed1(2);
    const r476 = await runWithSeed1(476);

    // Same seed is reproducible across both phases
    expect(r1a.data).toEqual(r1b.data);

    // Distinct seeds diverge across trajectories
    const finals = new Set([r1a.data.at(-1)!.nA, r2.data.at(-1)!.nA, r476.data.at(-1)!.nA]);
    expect(finals.size).toBeGreaterThan(1);
  });

  it('preserves and enforces parsed stop_if in ODE', async () => {
    const odeStop = buildModel('simulate({method=>"ode",t_end=>2,n_steps=>8,stop_if=>"nB>3"})');
    const resOde = await runAuthored(odeStop, false);
    expect(resOde.data.at(-1)!.time).toBeCloseTo(0.5, 12);
    expect(resOde.data.at(-1)!.nB).toBeGreaterThan(3);
  });
});
