import { describe, expect, it } from 'vitest';
import { parseGdat } from '../../services/historical/gdatParser';

describe('parseGdat edge cases', () => {
  it('does not parse an unprefixed CSV/TSV header row as a bogus all-zero data row', () => {
    const csv = 'time, A, B\n0, 100, 0\n1, 80, 20\n';
    const parsed = parseGdat(csv);

    expect(parsed.headers).toEqual(['time', 'A', 'B']);
    expect(parsed.data).toEqual([
      { time: 0, A: 100, B: 0 },
      { time: 1, A: 80, B: 20 },
    ]);
  });

  it('ignores leading metadata comments containing "time" as a substring (e.g. "runtime")', () => {
    const gdat = [
      '# Generated at runtime by simulator',
      '# time\tA\tB',
      '0\t100\t0',
      '2.5\t40\t60',
    ].join('\n');

    const parsed = parseGdat(gdat);

    expect(parsed.headers).toEqual(['time', 'A', 'B']);
    expect(parsed.data).toEqual([
      { time: 0, A: 100, B: 0 },
      { time: 2.5, A: 40, B: 60 },
    ]);
  });

  it('recognizes headerless numeric tables including explicit positive signs', () => {
    const raw = '+0.0\t+1.5e2\t-3.25\n+1.0\t+1.0e2\t-2.0\n';
    const parsed = parseGdat(raw);

    expect(parsed.headers).toEqual(['time', 'O1', 'O2']);
    expect(parsed.data).toEqual([
      { time: 0, O1: 150, O2: -3.25 },
      { time: 1, O1: 100, O2: -2 },
    ]);
  });

  it('does not misclassify sign-only header tokens as numeric data', () => {
    const raw = '-\tA\n0\t5\n';
    const parsed = parseGdat(raw);

    expect(parsed.headers).toEqual(['-', 'A']);
    expect(parsed.data).toEqual([{ '-': 0, A: 5 }]);
  });
});
