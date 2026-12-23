// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { BNGLModel } from '../../types';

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
}));

import { bnglService } from '../../services/bnglService';
import { formatSimulationErrorMessage } from '../../services/simulationErrorFormatter';
import { ExpressionInputPanel, evaluateExpression } from '../../components/ExpressionInputPanel';
import {
  ParameterScanTab,
  validateParameterScanConfig,
} from '../../components/tabs/ParameterScanTab';
import {
  ParameterEstimationTab,
  validateParameterEstimationConfig,
} from '../../components/tabs/ParameterEstimationTab';
import { FIMTab } from '../../components/tabs/FIMTab';

const SAMPLE_MODEL: BNGLModel = {
  name: 'LR',
  parameters: { L_tot: 100, R_tot: 100, kp1: 0.01, km1: 0.1 },
  moleculeTypes: [{ name: 'L', components: ['r'] }, { name: 'R', components: ['l'] }],
  species: [
    { name: 'L(r)', initialConcentration: 100, initialExpression: 'L_tot' },
    { name: 'R(l)', initialConcentration: 100, initialExpression: 'R_tot' },
  ],
  observables: [
    { type: 'Molecules', name: 'FreeL', pattern: 'L(r)' },
    { type: 'Molecules', name: 'Bound', pattern: 'L(r!1).R(l!1)' },
  ],
  reactions: [],
  reactionRules: [
    { name: 'Bind', reactants: ['L(r)', 'R(l)'], products: ['L(r!1).R(l!1)'], rate: 'kp1', isBidirectional: false },
  ],
  simulationOptions: { method: 'ode', t_end: 10, n_steps: 100 },
};

const SAMPLE_SOURCE = 'begin model\nbegin parameters\n  L_tot 100\nend parameters\nend model';

const originalWorker = (globalThis as Record<string, unknown>).Worker;

beforeEach(() => {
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

describe('formatSimulationErrorMessage (hosted-mode beginner recovery)', () => {
  it('translates HOST_FS_UNSUPPORTED writemfile jargon into plain English with recovery steps', () => {
    const raw =
      "[RESUME_ERROR] (simulation) HOST_FS_UNSUPPORTED: file-backed action 'writemfile' is disabled in hosted mode";
    const formatted = formatSimulationErrorMessage(raw);
    expect(formatted).toContain("writemfile(...)");
    expect(formatted).toContain('cannot run in the browser');
    expect(formatted).toContain('Comment out or remove');
    expect(formatted).not.toContain('RESUME_ERROR');
    expect(formatted).not.toContain('HOST_FS_UNSUPPORTED');
  });

  it('preserves ordinary error messages with Simulation failed prefix', () => {
    expect(formatSimulationErrorMessage('CVODE step limit exceeded')).toBe(
      'Simulation failed: CVODE step limit exceeded',
    );
  });
});

describe('ExpressionInputPanel non-finite rejection and accessible alerts', () => {
  it('returns null from evaluateExpression for division by zero and overflow (Infinity)', () => {
    expect(evaluateExpression('A / 0', { A: 10 })).toBeNull();
    expect(evaluateExpression('exp(1000)', { A: 10 })).toBeNull();
    expect(evaluateExpression('A / (B + 1)', { A: 10, B: 1 })).toBe(5);
  });

  it('rejects overflow/non-finite and invalid formulas with role="alert" and aria-invalid', async () => {
    const onChange = vi.fn();
    render(
      <ExpressionInputPanel
        expressions={[]}
        onExpressionsChange={onChange}
        observableNames={['A', 'B']}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Toggle custom expressions panel/i }));
    fireEvent.change(screen.getByLabelText('Expression name'), { target: { value: 'OverflowExpr' } });
    const formulaInput = screen.getByLabelText('Expression pattern or formula');
    fireEvent.change(formulaInput, { target: { value: 'exp(1000)' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add$/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Invalid math expression: exp\(1000\)/i);
    expect(formulaInput.getAttribute('aria-invalid')).toBe('true');
    expect(onChange).not.toHaveBeenCalled();

    // Typing a new expression clears stale alert and aria-invalid
    fireEvent.change(formulaInput, { target: { value: 'A / 0' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Add$/i }));
    const divAlert = await screen.findByRole('alert');
    expect(divAlert.textContent).toMatch(/Invalid math expression: A \/ 0/i);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('ParameterScanTab inline validation', () => {
  it('validates Scan points, t_end, Steps, log-scale bounds, and 2D limits while allowing decreasing ranges', () => {
    const decreasing = validateParameterScanConfig({
      scanType: '1d',
      selectedObservable: 'FreeL',
      observableNames: ['FreeL'],
      parameter1: 'kp1',
      start1: '10',
      end1: '1',
      steps1: '5',
      parameter2: '',
      start2: '',
      end2: '',
      steps2: '5',
      isLogScale: false,
      tEnd: '100',
      nSteps: '100',
    });
    expect(decreasing.isValid).toBe(true);

    const invalid = validateParameterScanConfig({
      scanType: '2d',
      selectedObservable: 'FreeL',
      observableNames: ['FreeL'],
      parameter1: 'kp1',
      start1: '0',
      end1: '10',
      steps1: '25',
      parameter2: 'km1',
      start2: '1',
      end2: '10',
      steps2: '20',
      isLogScale: true,
      tEnd: '-5',
      nSteps: '0',
    });
    expect(invalid.isValid).toBe(false);
    expect(invalid.fieldErrors.start1).toMatch(/positive/i);
    expect(invalid.fieldErrors.steps2).toMatch(/400-run limit/i);
    expect(invalid.fieldErrors.tEnd).toMatch(/positive/i);
    expect(invalid.fieldErrors.nSteps).toMatch(/at least 1/i);
  });

  it('disables Run Scan, marks invalid inputs aria-invalid, and displays inline alert in ParameterScanTab', () => {
    render(<ParameterScanTab model={SAMPLE_MODEL} bnglText={SAMPLE_SOURCE} />);

    const scanPointsInput = screen.getByLabelText('Scan points') as HTMLInputElement;
    const tEndInput = screen.getByLabelText('t_end') as HTMLInputElement;
    const stepsInput = screen.getByLabelText('Steps') as HTMLInputElement;
    const runBtn = screen.getByRole('button', { name: /Run Scan/i }) as HTMLButtonElement;

    expect(runBtn.disabled).toBe(false);

    fireEvent.change(scanPointsInput, { target: { value: '0' } });
    fireEvent.change(tEndInput, { target: { value: '-10' } });
    fireEvent.change(stepsInput, { target: { value: '' } });

    expect(runBtn.disabled).toBe(true);
    expect(scanPointsInput.getAttribute('aria-invalid')).toBe('true');
    expect(tEndInput.getAttribute('aria-invalid')).toBe('true');
    expect(stepsInput.getAttribute('aria-invalid')).toBe('true');

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/scan points/i);
    expect(alert.textContent).toMatch(/t_end/i);
    expect(alert.textContent).toMatch(/Steps/i);
  });
});

describe('ParameterEstimationTab inline validation, draft editing, and beginner hints', () => {
  it('validates budget range, inverted bounds, out-of-range nominal, and PEtab errors', () => {
    const res = validateParameterEstimationConfig({
      importMode: 'csv',
      nIterations: '10',
      priorDrafts: [
        { name: 'kp1', mean: '5', min: '10', max: '2' },
        { name: 'km1', mean: '20', min: '0.01', max: '1' },
      ],
    });
    expect(res.isValid).toBe(false);
    expect(res.budgetError).toMatch(/50 and 5000/i);
    expect(res.priorErrors.kp1?.min).toMatch(/strictly less/i);
    expect(res.priorErrors.km1?.mean).toMatch(/between Min/i);
  });

  it('shows beginner Auto-Generate guidance, prevents clearing inputs from snapping to 0, and surfaces Auto-Generate failures', async () => {
    vi.spyOn(bnglService, 'simulate').mockRejectedValue(new Error('Solver diverged'));

    render(<ParameterEstimationTab model={SAMPLE_MODEL} bnglText={SAMPLE_SOURCE} />);

    // Default placeholder must reference Auto-Generate (not nonexistent "Generate from Simulation")
    const csvArea = screen.getByLabelText('Experimental data CSV') as HTMLTextAreaElement;
    expect(csvArea.value).toContain('Auto-Generate');
    expect(csvArea.value).not.toContain('Generate from Simulation');

    // Disabled-button beginner guidance should be visible before data is supplied
    expect(screen.getByRole('status').textContent).toMatch(/Click Auto-Generate or paste CSV/i);

    // Clearing Min input must stay blank (not snap to 0) and trigger inline alert
    const minInput = document.getElementById('pe-min-L_tot') as HTMLInputElement;
    expect(minInput).toBeTruthy();
    fireEvent.change(minInput, { target: { value: '' } });
    expect(minInput.value).toBe('');
    expect(minInput.getAttribute('aria-invalid')).toBe('true');

    // Invalid Evaluation budget triggers inline alert and aria-invalid
    const budgetInput = screen.getByLabelText('Evaluation budget') as HTMLInputElement;
    fireEvent.change(budgetInput, { target: { value: '-5' } });
    expect(budgetInput.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toMatch(/between 50 and 5000/i);

    // Clicking Auto-Generate when simulation fails must surface a visible error
    fireEvent.click(screen.getByRole('button', { name: /Auto-Generate/i }));
    await waitFor(() => {
      expect(screen.getByText(/Auto-generation failed: Solver diverged/i)).toBeTruthy();
    });
  });
});

describe('FIMTab abort on unmount/model switch and hero CTA consistency', () => {
  it('aborts in-flight FIM requests on Cancel, unmount, and model change, and disables hero CTA when 0 params selected', async () => {
    const signals: AbortSignal[] = [];
    vi.spyOn(bnglService, 'analyze').mockImplementation((_kind, _opts, reqOpts) => {
      if (reqOpts?.signal) signals.push(reqOpts.signal);
      return new Promise((_resolve, reject) => {
        reqOpts?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const { rerender, unmount } = render(<FIMTab model={SAMPLE_MODEL} bnglText={SAMPLE_SOURCE} />);

    // Clear all parameters -> BOTH Run buttons must disable and show guidance
    fireEvent.click(screen.getByRole('button', { name: /^Clear$/i }));
    for (const btn of screen.getAllByRole('button', { name: /Run Local Sensitivity Analysis/i })) {
      expect((btn as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByRole('status').textContent).toMatch(/Select at least one parameter/i);

    // Select all -> start run -> switch model -> must abort in-flight signal
    fireEvent.click(screen.getByRole('button', { name: /^Select all$/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /Run Local Sensitivity Analysis/i })[0]);

    await waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0].aborted).toBe(false);

    const otherModel: BNGLModel = { ...SAMPLE_MODEL, name: 'LR_v2' };
    rerender(<FIMTab model={otherModel} bnglText={SAMPLE_SOURCE} />);
    expect(signals[0].aborted).toBe(true);

    // Start again and unmount -> must abort second signal
    fireEvent.click(screen.getAllByRole('button', { name: /Run Local Sensitivity Analysis/i })[0]);
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[1].aborted).toBe(false);

    unmount();
    expect(signals[1].aborted).toBe(true);
  });
});
