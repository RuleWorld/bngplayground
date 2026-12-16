import { describe, expect, it, afterEach } from 'vitest';
import {
  parseBNGLStrict,
  generateExpandedNetwork,
  loadEvaluator,
  simulate,
  setFeatureFlags,
  fitParameters,
} from '@bngplayground/engine';

const noopCallbacks = {
  checkCancelled() {},
  postMessage() {},
};

async function expandModel(code: string) {
  await loadEvaluator();
  return generateExpandedNetwork(parseBNGLStrict(code), () => {}, () => {});
}

describe('SSA correctness (audit findings 1-4)', () => {
  afterEach(() => {
    setFeatureFlags({ enableJitFastPath: true });
  });

  it.each([false, true])(
    'uses falling-factorial propensities for homodimer and homotrimer reactions (jit=%s)',
    async (jit) => {
      setFeatureFlags({ enableJitFastPath: jit });

      const dimerCode = [
        'begin model',
        'begin parameters',
        '  k 1',
        'end parameters',
        'begin molecule types',
        '  A(x)',
        'end molecule types',
        'begin seed species',
        '  A(x) 1',
        'end seed species',
        'begin observables',
        '  Molecules nA A(x)',
        '  Species nDimer A(x!1).A(x!1)',
        'end observables',
        'begin reaction rules',
        '  A(x) + A(x) -> A(x!1).A(x!1) k',
        'end reaction rules',
        'end model',
      ].join('\n');

      const dimerRes = await simulate(
        1,
        await expandModel(dimerCode),
        { method: 'ssa', seed: 1, t_end: 2, n_steps: 8, recordFirings: true },
        noopCallbacks
      );
      expect(dimerRes.firingLog ?? []).toHaveLength(0);
      for (const row of dimerRes.data) {
        expect(row.nA).toBe(1);
        expect(row.nDimer).toBe(0);
      }

      const trimerCode = [
        'begin model',
        'begin parameters',
        '  k 100',
        'end parameters',
        'begin molecule types',
        '  A()',
        '  B()',
        'end molecule types',
        'begin seed species',
        '  A() 2',
        'end seed species',
        'begin observables',
        '  Molecules nA A()',
        '  Molecules nB B()',
        'end observables',
        'begin reaction rules',
        '  A() + A() + A() -> B() k',
        'end reaction rules',
        'end model',
      ].join('\n');

      const trimerRes = await simulate(
        1,
        await expandModel(trimerCode),
        { method: 'ssa', seed: 1, t_end: 2, n_steps: 8, recordFirings: true },
        noopCallbacks
      );
      expect(trimerRes.firingLog ?? []).toHaveLength(0);
      for (const row of trimerRes.data) {
        expect(row.nA).toBe(2);
        expect(row.nB).toBe(0);
      }

      // With 2 monomers, dimerization fires with propensity k * 0.5 * 2 * 1 = 1 and stops cleanly at 0 monomers
      const dimer2Code = dimerCode.replace('A(x) 1', 'A(x) 2');
      const dimer2Res = await simulate(
        1,
        await expandModel(dimer2Code),
        { method: 'ssa', seed: 1, t_end: 10, n_steps: 20, recordFirings: true },
        noopCallbacks
      );
      expect(dimer2Res.firingLog?.length).toBe(1);
      expect(dimer2Res.firingLog?.[0].propensity).toBeCloseTo(1, 12);
      const last = dimer2Res.data.at(-1)!;
      expect(last.nA).toBe(0); // Both free A(x) monomers consumed into dimer
      expect(last.nDimer).toBe(1);
    }
  );

  it('flushes output grid rows strictly before jumps so sampling matches firing log and short runs', async () => {
    const code = [
      'begin model',
      'begin parameters',
      '  k 1',
      'end parameters',
      'begin molecule types',
      '  A()',
      '  B()',
      'end molecule types',
      'begin seed species',
      '  A() 1',
      'end seed species',
      'begin observables',
      '  Molecules nA A()',
      '  Molecules nB B()',
      'end observables',
      'begin reaction rules',
      '  A() -> B() k',
      'end reaction rules',
      'end model',
    ].join('\n');

    const model = await expandModel(code);
    for (let seed = 1; seed <= 64; seed++) {
      const longRun = await simulate(
        1,
        model,
        { method: 'ssa', seed, t_end: 2, n_steps: 8, recordFirings: true },
        noopCallbacks
      );
      const shortRun = await simulate(
        1,
        model,
        { method: 'ssa', seed, t_end: 0.25, n_steps: 1, recordFirings: true },
        noopCallbacks
      );
      expect(longRun.data[1].nB).toBe(shortRun.data[1].nB);

      // Replay firing log and verify every grid row matches the exact state at row.time
      const firings = longRun.firingLog ?? [];
      for (const row of longRun.data) {
        const expectedB = firings.filter((f) => f.time <= row.time + 1e-12).length;
        expect(row.nB).toBe(expectedB);
        expect(row.nA).toBe(1 - expectedB);
      }
    }
  });

  it.each([false, true])(
    'holds fixed species ($A) constant during SSA while preserving their propensity contribution (jit=%s)',
    async (jit) => {
      setFeatureFlags({ enableJitFastPath: jit });
      const code = [
        'begin model',
        'begin parameters',
        '  k 1',
        'end parameters',
        'begin molecule types',
        '  A()',
        '  B()',
        'end molecule types',
        'begin seed species',
        '  $A() 10',
        'end seed species',
        'begin observables',
        '  Molecules nA A()',
        '  Molecules nB B()',
        'end observables',
        'begin reaction rules',
        '  A() -> B() k',
        'end reaction rules',
        'end model',
      ].join('\n');

      const res = await simulate(
        1,
        await expandModel(code),
        { method: 'ssa', seed: 1, t_end: 2, n_steps: 8, recordFirings: true },
        noopCallbacks
      );
      for (const row of res.data) {
        expect(row.nA).toBe(10);
      }
      expect(res.data.at(-1)!.nB).toBeGreaterThan(10);
      for (const f of res.firingLog ?? []) {
        expect(f.propensity).toBeCloseTo(10, 12);
      }
    }
  );

  it('marks maxEvents exhaustion as truncated without padding future tail rows, emits warning, and rejects in fitter', async () => {
    const code = [
      'begin model',
      'begin parameters',
      '  k 1',
      'end parameters',
      'begin molecule types',
      '  A()',
      '  B()',
      'end molecule types',
      'begin seed species',
      '  A() 100',
      'end seed species',
      'begin observables',
      '  Molecules nA A()',
      '  Molecules nB B()',
      'end observables',
      'begin reaction rules',
      '  A() -> B() k',
      'end reaction rules',
      'end model',
    ].join('\n');

    const model = await expandModel(code);
    const posted: unknown[] = [];
    const res = await simulate(
      1,
      model,
      { method: 'ssa', seed: 1, t_end: 2, n_steps: 8, maxEvents: 1, recordFirings: true },
      {
        checkCancelled() {},
        postMessage(msg) {
          posted.push(msg);
        },
      }
    );

    expect(res.truncated).toBe(true);
    expect(res.truncationReason).toBe('maxEvents');
    expect(res.lastValidTime).toBeGreaterThan(0);
    expect(res.lastValidTime).toBeLessThan(0.25);
    expect(res.warnings?.length).toBeGreaterThan(0);
    expect(posted.some((m: any) => m?.type === 'warning')).toBe(true);
    // No fabricated rows beyond lastValidTime
    for (const row of res.data) {
      expect(row.time).toBeLessThanOrEqual(res.lastValidTime! + 1e-12);
    }

    // Parameter fitter must not accept truncated trajectories as finite-SSE fits
    const fitRes = await fitParameters({
      model,
      simulate: async () => res,
      paramBounds: [{ name: 'k', min: 0.1, max: 10, initial: 1 }],
      experimentalData: [
        { time: 0, values: { nB: 0 } },
        { time: 2, values: { nB: 80 } },
      ],
      maxEval: 5,
    });
    expect(fitRes.sse).toBe(Infinity);
  });
});
