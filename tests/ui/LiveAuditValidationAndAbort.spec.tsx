// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { BNGLModel, SimulationResults } from '../../types';

const runEnsembleMock = vi.fn();

vi.mock('../../services/BnglWorkerPool', () => ({
  bnglWorkerPool: {
    runEnsemble: (...args: unknown[]) => runEnsembleMock(...args),
  },
  isSharedEnsembleResultsHandle: () => false,
  materializeSharedSimulationResult: () => ({ headers: ['time'], data: [] }),
}));

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  LineChart: ({ children }: { children: React.ReactNode }) => <div data-testid="line-chart">{children}</div>,
  BarChart: ({ children }: { children: React.ReactNode }) => <div data-testid="bar-chart">{children}</div>,
  ScatterChart: ({ children }: { children: React.ReactNode }) => <div data-testid="scatter-chart">{children}</div>,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  Legend: () => null,
  Line: () => null,
  Bar: () => null,
  Cell: () => null,
  Scatter: () => null,
  ReferenceLine: () => null,
  ReferenceArea: ({ y1, y2 }: { y1?: number; y2?: number }) => (
    <div data-testid="reference-area" data-y1={y1} data-y2={y2} />
  ),
}));

import { bnglService } from '../../services/bnglService';
import { SobolSensitivityTab } from '../../components/tabs/SobolSensitivityTab';
import {
  TrajectoryExplorerTab,
  validateTrajectoryExplorerConfig,
} from '../../components/tabs/TrajectoryExplorerTab';
import { PKPDTab, validatePKPDConfig } from '../../components/tabs/PKPDTab';
import { BifurcationTab, validateBifurcationConfig } from '../../components/tabs/BifurcationTab';
import ResultsExportDialogBody from '../../components/ResultsExportDialogBody';
import { createTrajectoryResultsExportDescriptor } from '../../services/resultsExport';

const SAMPLE_MODEL: BNGLModel = {
  name: 'AB',
  parameters: { A0: 100, B0: 100, ka: 0.01, kd: 1 },
  moleculeTypes: [{ name: 'A', components: ['b'] }, { name: 'B', components: ['a'] }],
  species: [
    { name: 'A(b)', initialConcentration: 100 },
    { name: 'B(a)', initialConcentration: 100 },
  ],
  observables: [{ type: 'Molecules', name: 'A', pattern: 'A(b)' }],
  reactions: [],
  reactionRules: [],
  simulationOptions: { method: 'ode', t_end: 10, n_steps: 100 },
};

const SAMPLE_SOURCE = 'begin model\nbegin parameters\n  A0 100\nend parameters\nend model';

const originalWorker = (globalThis as Record<string, unknown>).Worker;

beforeEach(() => {
  runEnsembleMock.mockReset();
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

describe('SobolSensitivityTab cancellation, unmount abort, and inline bounds validation', () => {
  it('exposes Cancel while running and aborts in-flight worker request on Cancel or unmount', async () => {
    const signals: AbortSignal[] = [];
    vi.spyOn(bnglService, 'analyze').mockImplementation((_kind, _opts, reqOpts) => {
      if (reqOpts?.signal) signals.push(reqOpts.signal);
      return new Promise((_resolve, reject) => {
        reqOpts?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const { unmount } = render(<SobolSensitivityTab model={SAMPLE_MODEL} bnglText={SAMPLE_SOURCE} />);

    // Start analysis and cancel explicitly
    fireEvent.click(screen.getAllByRole('button', { name: /Start Analysis/i })[0]);
    const cancelBtn = await screen.findByRole('button', { name: /^Cancel$/i });
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    fireEvent.click(cancelBtn);
    expect(signals[0].aborted).toBe(true);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /^Cancel$/i })).toBeNull();
    });

    // Start again and unmount (tab switch) -> must abort the new worker request
    fireEvent.click(screen.getAllByRole('button', { name: /Start Analysis/i })[0]);
    await screen.findByRole('button', { name: /^Cancel$/i });
    expect(signals).toHaveLength(2);
    expect(signals[1].aborted).toBe(false);

    unmount();
    expect(signals[1].aborted).toBe(true);
  });

  it('validates inverted Sobol parameter bounds inline and disables both Start Analysis buttons', () => {
    render(<SobolSensitivityTab model={SAMPLE_MODEL} bnglText={SAMPLE_SOURCE} />);

    const minInput = screen.getByLabelText('A0 min') as HTMLInputElement;
    const maxInput = screen.getByLabelText('A0 max') as HTMLInputElement;
    fireEvent.change(minInput, { target: { value: '500' } });
    fireEvent.change(maxInput, { target: { value: '10' } });

    expect(screen.getByRole('alert').textContent).toMatch(/Min bound must be less than max bound for A0/i);
    expect(minInput.getAttribute('aria-invalid')).toBe('true');
    for (const btn of screen.getAllByRole('button', { name: /Start Analysis/i })) {
      expect((btn as HTMLButtonElement).disabled).toBe(true);
    }
  });
});

describe('ResultsExportDialogBody default scope fallback & TrajectoryExplorerTab validation', () => {
  it('defaults to Full result scope when Current view has 0 artifacts (e.g., 3-run ensemble before selection)', () => {
    const runs: SimulationResults[] = [
      { headers: ['time', 'A'], data: [{ time: 0, A: 100 }, { time: 10, A: 20 }] },
      { headers: ['time', 'A'], data: [{ time: 0, A: 100 }, { time: 10, A: 22 }] },
      { headers: ['time', 'A'], data: [{ time: 0, A: 100 }, { time: 10, A: 18 }] },
    ];
    const descriptor = createTrajectoryResultsExportDescriptor({
      runCount: runs.length,
      getRun: (index) => runs[index],
      modelSource: SAMPLE_SOURCE,
      settings: { method: 'ssa', ensembleSize: 3 },
      selectedRunIndex: null,
      embedding: {
        coordinates: [],
        observableNames: ['A'],
        observableWeights: { A: 1 },
        normalization: 'robust',
        selectionMode: 'custom',
      },
    });

    render(<ResultsExportDialogBody isOpen={true} onClose={vi.fn()} descriptor={descriptor} />);

    const fullRadio = screen.getByDisplayValue('full') as HTMLInputElement;
    expect(fullRadio.checked).toBe(true);

    const exportBtn = screen.getByRole('button', { name: /Export full result/i }) as HTMLButtonElement;
    expect(exportBtn.disabled).toBe(false);
    expect(screen.getByText(/Complete trajectory ensemble/i)).toBeTruthy();

    // Switching manually to Current view gives actionable guidance pointing back to Full result
    fireEvent.click(screen.getByDisplayValue('current'));
    expect(screen.getByText(/Choose "Full result" above/i)).toBeTruthy();
  });

  it('validates TrajectoryExplorerTab ensemble size, T End, and Steps inline and blocks invalid runs', () => {
    expect(validateTrajectoryExplorerConfig({
      ensembleSize: '0',
      tEnd: '-5',
      nSteps: '0',
      method: 'ssa',
      seed: '-1',
      utl: '',
      poplevel: '100',
    })).toMatchObject({
      ensembleSize: expect.stringMatching(/1 and 1000/i),
      tEnd: expect.stringMatching(/greater than 0/i),
      nSteps: expect.stringMatching(/1 and 100000/i),
      seed: expect.stringMatching(/non-negative/i),
    });

    render(<TrajectoryExplorerTab model={SAMPLE_MODEL} bnglText={SAMPLE_SOURCE} />);

    const sizeInput = screen.getByLabelText('Ensemble Size') as HTMLInputElement;
    const tEndInput = screen.getByLabelText('T End') as HTMLInputElement;
    const stepsInput = screen.getByLabelText('Steps') as HTMLInputElement;
    const runBtn = screen.getByRole('button', { name: /Run Ensemble/i }) as HTMLButtonElement;

    fireEvent.change(sizeInput, { target: { value: '0' } });
    fireEvent.change(tEndInput, { target: { value: '-5' } });
    fireEvent.change(stepsInput, { target: { value: '0' } });

    expect(sizeInput.value).toBe('0');
    expect(runBtn.disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch(/between 1 and 1000/i);
    expect(runEnsembleMock).not.toHaveBeenCalled();

    // Restoring valid inputs re-enables Run Ensemble
    fireEvent.change(sizeInput, { target: { value: '5' } });
    fireEvent.change(tEndInput, { target: { value: '10' } });
    fireEvent.change(stepsInput, { target: { value: '50' } });
    expect(runBtn.disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('PKPDTab input validation and dosing sync', () => {
  it('rejects negative/zero dose, invalid drug name, and inverted therapeutic window', () => {
    expect(validatePKPDConfig({
      drugName: '123 bad!',
      dose: '-100',
      route: 'iv_infusion',
      infusionDuration: '0',
      therapeuticMin: '50',
      therapeuticMax: '10',
    })).toMatchObject({
      drugName: expect.stringMatching(/start with a letter/i),
      dose: expect.stringMatching(/positive Dose/i),
      infusionDuration: expect.stringMatching(/greater than 0/i),
      therapeuticWindow: expect.stringMatching(/less than Max/i),
    });

    vi.spyOn(bnglService, 'analyze').mockResolvedValue({
      analysis: 'nca',
      result: { cmax: 33, tmax: 0, auc0Last: 225, auc0Inf: 250, tHalf: 4.1, clF: 0.4, vss: 3, mrt: 6 },
    } as never);
    const onCodeChange = vi.fn();
    const onSimulate = vi.fn();
    render(
      <PKPDTab
        model={SAMPLE_MODEL}
        results={{ headers: ['time', 'C_plasma'], data: [{ time: 0, C_plasma: 33 }, { time: 10, C_plasma: 12 }] }}
        onSimulate={onSimulate}
        onCodeChange={onCodeChange}
        isSimulating={false}
        modelSource={SAMPLE_SOURCE}
      />,
    );

    const doseInput = screen.getByLabelText(/Dose \(mg\)/i) as HTMLInputElement;
    const generateBtn = screen.getByRole('button', { name: /Generate Model/i }) as HTMLButtonElement;

    fireEvent.change(doseInput, { target: { value: '-100' } });
    expect(generateBtn.disabled).toBe(true);
    expect(doseInput.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toMatch(/positive Dose/i);

    fireEvent.click(generateBtn);
    expect(onCodeChange).not.toHaveBeenCalled();
    expect(onSimulate).not.toHaveBeenCalled();

    // Valid dose updates dosing schedule preview and re-enables Generate Model
    fireEvent.change(doseInput, { target: { value: '250' } });
    expect(generateBtn.disabled).toBe(false);
    expect(screen.getByText('250mg')).toBeTruthy();

    // Inverted therapeutic window does not render a broken ReferenceArea
    fireEvent.change(screen.getByLabelText(/Min:/i), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText(/Max:/i), { target: { value: '10' } });
    expect(screen.getByRole('alert').textContent).toMatch(/Min must be less than Max/i);
    expect(screen.queryByTestId('reference-area')).toBeNull();
  });
});

describe('BifurcationTab input validation', () => {
  it('blocks inverted Start/End bounds and invalid Max Steps with inline alerts', () => {
    expect(validateBifurcationConfig({
      startValue: '50',
      endValue: '5',
      maxSteps: '0',
    })).toMatchObject({
      endValue: expect.stringMatching(/Start Value must be less than End Value/i),
      maxSteps: expect.stringMatching(/between 2 and 5000/i),
    });

    const analyzeSpy = vi.spyOn(bnglService, 'analyze');
    render(
      <BifurcationTab
        model={SAMPLE_MODEL}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        bnglText={SAMPLE_SOURCE}
      />,
    );

    const startInput = screen.getByLabelText(/Start Value/i) as HTMLInputElement;
    const endInput = screen.getByLabelText(/End Value/i) as HTMLInputElement;
    const stepsInput = screen.getByLabelText(/Max Steps/i) as HTMLInputElement;
    const runBtn = screen.getByRole('button', { name: /Run Continuation/i }) as HTMLButtonElement;

    fireEvent.change(startInput, { target: { value: '50' } });
    fireEvent.change(endInput, { target: { value: '5' } });
    fireEvent.change(stepsInput, { target: { value: '0' } });

    expect(runBtn.disabled).toBe(true);
    expect(endInput.getAttribute('aria-invalid')).toBe('true');
    expect(stepsInput.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toMatch(/Start Value must be less than End Value/i);
    expect(analyzeSpy).not.toHaveBeenCalled();

    // Restoring valid bounds and steps clears alert and re-enables button
    fireEvent.change(startInput, { target: { value: '0.01' } });
    fireEvent.change(endInput, { target: { value: '10' } });
    fireEvent.change(stepsInput, { target: { value: '200' } });
    expect(runBtn.disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
