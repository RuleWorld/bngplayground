// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_CHART_POINTS,
  decimateChartData,
  sliceDataByXDomain,
} from '../../src/utils/chartDecimation';
import { compileChartMathExpression } from '../../src/utils/chartMathCompiler';
import { evaluateExpression } from '../../components/ExpressionInputPanel';

describe('chartDecimation and compiled chart expressions', () => {
  it('returns the original array reference untouched when rows <= maxPoints', () => {
    const data = Array.from({ length: 500 }, (_, i) => ({ time: i, A: i * 2 }));
    const result = decimateChartData(data, 'time', ['A'], DEFAULT_MAX_CHART_POINTS);
    expect(result).toBe(data);
  });

  it('preserves exact endpoints, chronological order, and narrow spikes on low-amplitude series', () => {
    const n = 10000;
    const data = Array.from({ length: n }, (_, i) => ({
      time: i * 0.01,
      BigSeries: 1000 + 200 * Math.sin(i * 0.01),
      TinySeries: 1.0,
    }));
    // Inject narrow sharp spikes in TinySeries that a naive uniform decimation would drop
    data[3333].TinySeries = 9.5;
    data[6666].TinySeries = 0.05;

    const decimated = decimateChartData(data, 'time', ['BigSeries', 'TinySeries'], 800);

    expect(decimated.length).toBeLessThanOrEqual(800);
    expect(decimated[0]).toBe(data[0]);
    expect(decimated[decimated.length - 1]).toBe(data[n - 1]);

    // Chronological order preserved
    for (let i = 1; i < decimated.length; i++) {
      expect(decimated[i].time).toBeGreaterThan(decimated[i - 1].time);
    }

    // Both spikes on the low-amplitude series must survive decimation
    expect(decimated.some((row) => row.TinySeries === 9.5)).toBe(true);
    expect(decimated.some((row) => row.TinySeries === 0.05)).toBe(true);
  });

  it('recovers full un-decimated resolution when zoomed into a small window of a large trajectory', () => {
    const data = Array.from({ length: 10000 }, (_, i) => ({ time: i, A: Math.sin(i * 0.1) }));
    const sliced = sliceDataByXDomain(data, 'time', 2000, 2050);
    // 51 in-range points + 1 boundary point on each edge = 53 points
    expect(sliced.length).toBe(53);
    expect(sliced[0].time).toBe(1999);
    expect(sliced[sliced.length - 1].time).toBe(2051);

    const zoomed = decimateChartData(data, 'time', ['A'], 1200, [2000, 2050]);
    expect(zoomed.length).toBe(53);
    expect(zoomed[0]).toBe(data[1999]);
    expect(zoomed[zoomed.length - 1]).toBe(data[2051]);
  });

  it('compiles custom math expressions with exact parity to evaluateExpression (including BNGL species names)', () => {
    const variables: Record<string, number> = {
      time: 2.5,
      k_on: 0.25,
      ObsA: 42,
      ObsB: 18,
      'A(b!1).B(a!1)': 15,
    };
    const varNames = Object.keys(variables);

    const exprs = [
      '(ObsA + ObsB) / (ObsA + ObsB + k_on)',
      'log10(ObsA + 1) + sin(time) * 2',
      'A(b!1).B(a!1) / (ObsA + A(b!1).B(a!1))',
    ];

    for (const expr of exprs) {
      const compiled = compileChartMathExpression(expr, varNames);
      expect(compiled).not.toBeNull();
      const fastVal = compiled!(variables);
      const refVal = evaluateExpression(expr, variables);
      expect(fastVal).toBeCloseTo(refVal!, 12);
    }

    // Uncompilable expression returns null cleanly so caller falls back safely
    expect(compileChartMathExpression('ObsA + ???', varNames)).toBeNull();
  });
});
