import { describe, expect, it } from 'vitest';
import { evaluateBPSL, parseBPSL } from '../../services/analysis/bpsl';

describe('BPSL parser and evaluator', () => {
  it('never silently marks missing or non-numeric arguments as satisfied', () => {
    const constraints = parseBPSL(`
      peak_before A
      peak_after A nope
      peak_between A 5
      bounds A 0 foo
      final_value A 50
      ratio A B 0.5
      peak_order A
    `);

    const result = evaluateBPSL(
      constraints,
      [0, 1, 2],
      new Map([
        ['A', [100, 10, 5]],
        ['B', [1, 1, 1]],
      ]),
    );

    expect(result.details).toHaveLength(7);
    for (const detail of result.details) {
      expect(detail.satisfied).toBe(false);
      expect(detail.penalty).toBeGreaterThan(0);
    }
    expect(result.totalPenalty).toBeGreaterThan(0);
  });

  it('strips inline # comments without corrupting numeric arguments', () => {
    const constraints = parseBPSL(`
      steady_state A 0.05 8 # only check final steady window
      peak_before A 3 # early peak
    `);

    const result = evaluateBPSL(
      constraints,
      [0, 1, 2, 8, 9, 10],
      new Map([['A', [0, 50, 100, 10.0, 10.01, 10.01]]]),
    );

    expect(constraints[0].args).toEqual([0.05, 8]);
    expect(constraints[1].args).toEqual([3]);
    expect(result.details.every((d) => d.satisfied)).toBe(true);
    expect(result.totalPenalty).toBe(0);
  });

  it('applies documented defaults when optional arguments are omitted on oscillates and overshoot', () => {
    const constraints = parseBPSL(`
      oscillates A
      overshoot A
    `);

    // Flat/monotone decay has 0 peaks and no overshoot — both must fail under defaults (minPeaks=2, ssFraction=1.2)
    const flatResult = evaluateBPSL(
      constraints,
      [0, 1, 2, 3, 4],
      new Map([['A', [10, 10, 10, 10, 10]]]),
    );
    expect(flatResult.details[0].satisfied).toBe(false);
    expect(flatResult.details[0].message).toContain('need >=2');
    expect(flatResult.details[1].satisfied).toBe(false);

    // Trajectory with 2 peaks and peak/ss = 20/10 = 2.0 > 1.2 — both must pass
    const oscResult = evaluateBPSL(
      constraints,
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      new Map([['A', [0, 20, 5, 18, 8, 10, 10, 10, 10, 10]]]),
    );
    expect(oscResult.details[0].satisfied).toBe(true);
    expect(oscResult.details[1].satisfied).toBe(true);
  });

  it('handles empty trajectories without crashing and reports a finite penalty', () => {
    const constraints = parseBPSL(`
      final_value A 10 20
      overshoot A 1.2
      monotone_increasing A
      ratio A B 0.5 2.0
    `);

    const result = evaluateBPSL(
      constraints,
      [],
      new Map([
        ['A', []],
        ['B', []],
      ]),
    );

    expect(result.details).toHaveLength(4);
    for (const detail of result.details) {
      expect(detail.satisfied).toBe(false);
      expect(Number.isFinite(detail.penalty)).toBe(true);
      expect(detail.penalty).toBeGreaterThan(0);
    }
  });

  it('reports ratio constraint with zero denominator as unsatisfied with finite penalty', () => {
    const constraints = parseBPSL('ratio A B 0 1e9');
    const result = evaluateBPSL(
      constraints,
      [0, 1],
      new Map([
        ['A', [1, 0]],
        ['B', [1, 0]],
      ]),
    );

    expect(result.details[0].satisfied).toBe(false);
    expect(Number.isFinite(result.details[0].penalty)).toBe(true);
    expect(result.details[0].message).toContain('denominator "B" is 0');
  });
});
