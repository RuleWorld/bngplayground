import { describe, expect, it } from 'vitest';
import { parsePEtabCombined } from '../../services/bngl/petabImport';
import { parseExperimentalData } from '../../src/services/data/experimentalData';
import { parseExperimentalCSV } from '../../src/utils/experimentalData';
import { chi2Quantile, jacobiEigenDecomposition } from '../../services/math/fimUtils';
import { analyzeResiduals } from '../../services/analysis/AnalyzeResiduals';

const pe = (measurements: string) => parsePEtabCombined(`[parameters]
parameterId parameterScale lowerBound upperBound nominalValue estimate
k lin -1 0 0 1
[measurements]
observableId simulationConditionId time measurement
${measurements}`);

describe('scientific input integrity', () => {
  it.each(['time,A,A\n0,1,2', 'time,A,B\n0,1', 'time,A\n0,2mg', 'time,A\n0,Infinity', 'time,A\n1,3\n0,2'])(
    'rejects ambiguous data %s', csv => expect(() => parseExperimentalData(csv)).toThrow(),
  );
  it('keeps errors with their row even when missing cells cancel in the column lengths', () => {
    expect(parseExperimentalCSV('time,A,A_sd\n0,1,\n1,,2\n2,3,4').datasets[0].points)
      .toEqual([{ time: 0, value: 1 }, { time: 2, value: 3, error: 4 }]);
  });
  it('preserves zero bounds and initial values', () => {
    expect(pe('A c 0 1').paramBounds).toEqual([{ name: 'k', min: -1, max: 0, initial: 0 }]);
  });
  it.each(['A c 0 1\nA d 0 2', 'A c 0 1\nA c 0 2', 'A c 0 2mg', 'A c 0 Infinity'])(
    'rejects lossy PEtab measurements %s', rows => expect(() => pe(rows)).toThrow(),
  );
  it('uses actual times, including sparse observations first measured later', () => {
    const sim = { headers: ['time', 'A', 'B'], data: [
      { time: 2, A: 2, B: 4 }, { time: 3, A: 3, B: 6 }, { time: 6, A: 6, B: 12 },
    ] };
    const res = analyzeResiduals(sim, [
      { time: 2, observables: { A: 2 } }, { time: 4, observables: { A: 4, B: 8 } },
    ], 6);
    expect(res.overall).toEqual({ n_points: 3, sse: 0, rmse: 0 });
    expect(res.by_observable.B.times).toEqual([4]);
    expect(() => analyzeResiduals(sim, [{ time: 1, observables: { A: 0 } }], 6)).toThrow();
    expect(() => analyzeResiduals(sim, [{ time: 2, observables: { C: 0 } }], 6)).toThrow();
  });
  it('matches the exact exponential quantile for two degrees of freedom', () => {
    expect(chi2Quantile(0.95, 2)).toBeCloseTo(-2 * Math.log(0.05), 10);
    expect(chi2Quantile(0.00001, 3)).toBeGreaterThan(0);
    expect(() => chi2Quantile(0.5, 1.5)).toThrow();
  });
  it('preserves rank under a change of scale and detects incomplete diagonalization', () => {
    const a = [[1e-18, 1e-18], [1e-18, 1e-18]];
    expect(Math.max(...jacobiEigenDecomposition(a).eigenvalues) / 1e-18).toBeCloseTo(2, 10);
    expect(() => jacobiEigenDecomposition([[1, 1], [1, 1]], 0)).toThrow();
  });
});
