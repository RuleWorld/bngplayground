// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { BNGLModel } from '../../types';
import * as resultsExport from '../../services/resultsExport';
import { BifurcationTab } from '../../components/tabs/BifurcationTab';
import { bnglService } from '../../services/bnglService';

// Capture ScatterChart props cleanly without relying on jsdom SVG layout sizing
const capturedScatterProps: Array<{ name?: string; data?: Array<Record<string, unknown>> }> = [];
const capturedYAxisLabels: string[] = [];

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ScatterChart: ({ children }: { children: React.ReactNode }) => <div data-testid="scatter-chart">{children}</div>,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: ({ label }: { label?: { value?: string } }) => {
    if (label?.value) capturedYAxisLabels.push(label.value);
    return <div data-testid="y-axis-label">{label?.value}</div>;
  },
  Tooltip: () => null,
  Scatter: (props: { name?: string; data?: Array<Record<string, unknown>> }) => {
    capturedScatterProps.push({ name: props.name, data: props.data });
    return null;
  },
}));

const MODEL_A: BNGLModel = {
  name: 'ModelA',
  parameters: { kf: 0.5 },
  moleculeTypes: [{ name: 'A', components: ['b'] }, { name: 'B', components: ['a'] }],
  species: [
    { name: 'A(b)', initialConcentration: 100, isConstant: false },
    { name: 'B(a)', initialConcentration: 50, isConstant: false },
  ],
  observables: [
    { type: 'Molecules', name: 'FreeA', pattern: 'A(b)' },
    { type: 'Molecules', name: 'ComplexAB', pattern: 'A(b!1).B(a!1)' },
  ],
  reactions: [],
  reactionRules: [],
};

const MODEL_B: BNGLModel = {
  name: 'ModelB',
  parameters: { k_deg: 0.2 },
  moleculeTypes: [{ name: 'X', components: [] }],
  species: [{ name: 'X()', initialConcentration: 25, isConstant: false }],
  observables: [{ type: 'Molecules', name: 'TotalX', pattern: 'X()' }],
  reactions: [],
  reactionRules: [],
};

const SOURCE_A = 'begin model\nbegin parameters\n  kf 0.5\nend parameters\nend model';
const SOURCE_B = 'begin model\nbegin parameters\n  k_deg 0.2\nend parameters\nend model';

const originalWorker = (globalThis as Record<string, unknown>).Worker;

beforeEach(() => {
  capturedScatterProps.length = 0;
  capturedYAxisLabels.length = 0;
  (globalThis as Record<string, unknown>).Worker = class MockWorker {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalWorker === undefined) {
    delete (globalThis as Record<string, unknown>).Worker;
  } else {
    (globalThis as Record<string, unknown>).Worker = originalWorker;
  }
});

describe('BifurcationTab observable selection, cancellation, and model-switch hygiene', () => {
  it('populates Y-axis selector with model observables and plots the selected observable values', async () => {
    const analyzeSpy = vi.spyOn(bnglService, 'analyze').mockResolvedValue({
      analysis: 'bifurcation_stability',
      result: {
        parameterName: 'kf',
        hasBistability: false,
        hasHopf: false,
        hasSaddleNode: false,
        bifurcations: [],
      },
    } as never);

    const scanSpy = vi.spyOn(bnglService, 'parameterScan').mockResolvedValue({
      mode: '1d',
      observableNames: ['FreeA', 'ComplexAB'],
      oneD: {
        parameterName: 'kf',
        values: [
          { parameterValue: 0.001, observables: { FreeA: 99, ComplexAB: 1 } },
          { parameterValue: 10, observables: { FreeA: 10, ComplexAB: 90 } },
        ],
      },
    } as never);

    render(
      <BifurcationTab
        model={MODEL_A}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        bnglText={SOURCE_A}
      />,
    );

    const ySelect = screen.getByLabelText(/Observable \(y-axis\)/i) as HTMLSelectElement;
    expect(Array.from(ySelect.options).map((o) => o.value)).toEqual(['', 'FreeA', 'ComplexAB']);

    // Select the second observable (ComplexAB) and run continuation
    fireEvent.change(ySelect, { target: { value: 'ComplexAB' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Continuation/i }));

    await waitFor(() => {
      expect(screen.getByTestId('scatter-chart')).toBeTruthy();
    });

    expect(analyzeSpy).toHaveBeenCalledTimes(2);
    expect(scanSpy).toHaveBeenCalledTimes(1);

    const stableScatter = capturedScatterProps.find((p) => p.name === 'Forward Branch');
    expect(stableScatter?.data).toEqual([
      { parameterValue: 0.001, steadyState: 1, stable: true, branchId: 0 },
      { parameterValue: 10, steadyState: 90, stable: true, branchId: 0 },
    ]);
    expect(screen.getByTestId('y-axis-label').textContent).toBe('ComplexAB');
  });

  it('exports the completed continuation even after editing the next run', async () => {
    const descriptor = vi.spyOn(resultsExport, 'createStructuredAnalysisResultsExportDescriptor');
    vi.spyOn(bnglService, 'analyze').mockResolvedValue({
      analysis: 'bifurcation_stability',
      result: { bifurcations: [] },
    } as never);
    vi.spyOn(bnglService, 'parameterScan').mockResolvedValue({
      observableNames: ['FreeA', 'ComplexAB'],
      oneD: {
        parameterName: 'kf',
        values: [{ parameterValue: 1, observables: { FreeA: 90, ComplexAB: 10 } }],
      },
    } as never);

    render(
      <BifurcationTab
        model={{ ...MODEL_A, parameters: { kf: 0.5, kr: 0.1 } }}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        bnglText={SOURCE_A}
      />,
    );
    const change = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change('Max Steps', '16');
    fireEvent.click(screen.getByRole('button', { name: /Run Continuation/i }));
    await screen.findByTestId('scatter-chart');
    change('Continuation Parameter', 'kr');
    change('Observable (y-axis)', 'ComplexAB');
    change('Start Value', '1');
    change('End Value', '3');
    change('Max Steps', '57');
    expect(descriptor.mock.calls.at(-1)?.[0].settings).toEqual({
      continuationParameter: 'kf', observable: 'FreeA', startValue: 0.001, endValue: 10, maxSteps: 16,
    });
  });

  it('aborts in-flight worker requests when Cancel is clicked', async () => {
    const observedSignals: AbortSignal[] = [];

    vi.spyOn(bnglService, 'analyze').mockImplementation((_kind, _opts, reqOpts) => {
      if (reqOpts?.signal) observedSignals.push(reqOpts.signal);
      return new Promise((_resolve, reject) => {
        reqOpts?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    vi.spyOn(bnglService, 'parameterScan').mockImplementation((_opts, reqOpts) => {
      if (reqOpts?.signal) observedSignals.push(reqOpts.signal);
      return new Promise((_resolve, reject) => {
        reqOpts?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    render(
      <BifurcationTab
        model={MODEL_A}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        bnglText={SOURCE_A}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Run Continuation/i }));
    const cancelBtn = await screen.findByRole('button', { name: /^Cancel$/i });
    expect(observedSignals).toHaveLength(3);
    expect(observedSignals.every((s) => !s.aborted)).toBe(true);

    fireEvent.click(cancelBtn);

    expect(observedSignals.every((s) => s.aborted)).toBe(true);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /^Cancel$/i })).toBeNull();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores stale continuation responses after switching models mid-run', async () => {
    let resolveAnalyze!: (value: unknown) => void;
    let resolveScan!: (value: unknown) => void;

    vi.spyOn(bnglService, 'analyze').mockImplementation(
      () => new Promise((resolve) => { resolveAnalyze = resolve; }) as never,
    );
    vi.spyOn(bnglService, 'parameterScan').mockImplementation(
      () => new Promise((resolve) => { resolveScan = resolve; }) as never,
    );

    const { rerender } = render(
      <BifurcationTab
        model={MODEL_A}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        bnglText={SOURCE_A}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Run Continuation/i }));
    await screen.findByRole('button', { name: /^Cancel$/i });

    // Switch to Model B while Model A's continuation is still pending
    rerender(
      <BifurcationTab
        model={MODEL_B}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        bnglText={SOURCE_B}
      />,
    );

    // Now resolve the stale Model A promises
    resolveAnalyze({
      analysis: 'bifurcation_stability',
      result: { parameterName: 'kf', hasBistability: false, hasHopf: false, hasSaddleNode: false, bifurcations: [] },
    });
    resolveScan({
      mode: '1d',
      observableNames: ['FreeA'],
      oneD: { parameterName: 'kf', values: [{ parameterValue: 1, observables: { FreeA: 42 } }] },
    });

    await new Promise((r) => setTimeout(r, 20));

    // Stale diagram from Model A must NOT appear on Model B
    expect(screen.queryByTestId('scatter-chart')).toBeNull();
    expect((screen.getByLabelText(/Continuation Parameter/i) as HTMLSelectElement).value).toBe('k_deg');
    expect((screen.getByLabelText(/Observable \(y-axis\)/i) as HTMLSelectElement).value).toBe('TotalX');
  });

  it('normalizes uppercase BNG3 bifurcation types (HOPF, SADDLE_NODE, HYSTERESIS), runs reverse hysteresis scan, and forwards parameterOverrides', async () => {
    vi.spyOn(bnglService, 'getParameterOverridesForSource').mockReturnValue({ kr: 0.42 });
    const analyzeSpy = vi.spyOn(bnglService, 'analyze').mockResolvedValue({
      analysis: 'bifurcation_stability',
      result: {
        parameterName: 'kf',
        hasBistability: true,
        hasHopf: true,
        hasSaddleNode: true,
        bifurcations: [
          { type: 'HOPF', branch: 'forward', paramValue: 2.0, frequency: 1.0 },
          { type: 'SADDLE_NODE', branch: 'forward', paramValue: 3.0 },
          { type: 'HYSTERESIS', branch: 'bidirectional', paramValue: 3.5 },
        ],
      },
    } as never);
    const scanSpy = vi.spyOn(bnglService, 'parameterScan')
      .mockResolvedValueOnce({
        mode: '1d',
        observableNames: ['FreeA'],
        oneD: {
          parameterName: 'kf',
          values: [
            { parameterValue: 1, observables: { FreeA: 10 } },
            { parameterValue: 5, observables: { FreeA: 50 } },
          ],
        },
      } as never)
      .mockResolvedValueOnce({
        mode: '1d',
        observableNames: ['FreeA'],
        oneD: {
          parameterName: 'kf',
          values: [
            { parameterValue: 5, observables: { FreeA: 55 } },
            { parameterValue: 1, observables: { FreeA: 15 } },
          ],
        },
      } as never);

    render(
      <BifurcationTab
        model={MODEL_A}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        bnglText={SOURCE_A}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Run Continuation/i }));

    await waitFor(() => {
      expect(scanSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('scatter-chart')).toBeTruthy();
    });
    expect(analyzeSpy.mock.calls[0][1]).toMatchObject({ parameterOverrides: { kr: 0.42 } });
    expect(scanSpy.mock.calls[0][0]).toMatchObject({ parameterOverrides: { kr: 0.42 } });
    expect(scanSpy.mock.calls[1][0]).toMatchObject({ parameterOverrides: { kr: 0.42 } });
    // Uppercase HOPF / SADDLE_NODE / HYSTERESIS must NOT be mislabeled as transcritical
    expect(screen.queryByText(/transcritical/i)).toBeNull();
    expect(screen.getAllByText(/hopf/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/saddle-node/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/hysteresis/i).length).toBeGreaterThanOrEqual(1);
  });

  it('deduplicates coincident forward/backward bifurcations and warns on conserved-moiety saddle-node artifacts', async () => {
    vi.spyOn(bnglService, 'analyze').mockImplementation(async (kind: string) => {
      if (kind === 'conservation_laws') {
        return { analysis: 'conservation_laws', result: { numLaws: 2 } } as never;
      }
      return {
        analysis: 'bifurcation_stability',
        result: {
          parameterName: 'kf',
          hasBistability: false,
          hasHopf: false,
          hasSaddleNode: true,
          bifurcations: [
            { type: 'SADDLE_NODE', branch: 'forward', paramValue: 0.0227 },
            { type: 'SADDLE_NODE', branch: 'backward', paramValue: 0.0227 },
          ],
        },
      } as never;
    });
    vi.spyOn(bnglService, 'parameterScan').mockResolvedValue({
      mode: '1d',
      observableNames: ['FreeA'],
      oneD: {
        parameterName: 'kf',
        values: [
          { parameterValue: 0.01, observables: { FreeA: 10 } },
          { parameterValue: 1.0, observables: { FreeA: 5 } },
        ],
      },
    } as never);

    render(
      <BifurcationTab
        model={MODEL_A}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        bnglText={SOURCE_A}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Run Continuation/i }));

    await waitFor(() => {
      expect(screen.getByText(/1 bifurcation\(s\) detected/i)).toBeTruthy();
    });
    expect(screen.getByText(/2 conservation law\(s\)/i)).toBeTruthy();
    expect(screen.queryByLabelText(/Phase Portrait Species 2/i)).toBeNull();
  });
});
