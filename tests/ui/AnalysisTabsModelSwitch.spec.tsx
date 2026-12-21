// @vitest-environment jsdom
import React from 'react';
import { render, fireEvent, screen, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BNGLModel } from '../../types';

const simulateMock = vi.fn();
const analyzeMock = vi.fn();
const runActionsMock = vi.fn();

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    analyze: (...args: any[]) => analyzeMock(...args),
    runActions: (...args: unknown[]) => runActionsMock(...args),
    getParameterOverridesForSource: () => ({ fixed: 2 }),
    prepareModel: vi.fn(),
    simulateCached: vi.fn(),
    releaseModel: vi.fn(),
    simulate: (...args: unknown[]) => simulateMock(...args),
    getModelSource: vi.fn(),
  },
}));

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ['light', vi.fn()] as const,
}));

// Recharts ResponsiveContainer needs ResizeObserver in jsdom
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

import { SobolSensitivityTab } from '../../components/tabs/SobolSensitivityTab';
import { ParameterEstimationTab } from '../../components/tabs/ParameterEstimationTab';
import { FIMTab } from '../../components/tabs/FIMTab';
import { ProfileLikelihoodTab } from '../../components/tabs/ProfileLikelihoodTab';
import { ABCSMCTab } from '../../components/tabs/ABCSMCTab';

function makeModel(
  name: string,
  parameters: Record<string, number>,
  observables: string[],
): BNGLModel {
  return {
    name,
    parameters,
    moleculeTypes: [{ name: 'A', components: [] }],
    species: [{ name: 'A()', initialConcentration: 100 }],
    observables: observables.map((obs) => ({ type: 'Molecules', name: obs, pattern: 'A()' })),
    reactions: [],
    reactionRules: [],
  };
}

describe('Interactive analysis tabs reset state on model switch', () => {
  beforeEach(() => {
    analyzeMock.mockReset();
    simulateMock.mockReset();
    vi.stubGlobal('Worker', class {});
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fits the edited PEtab text after generation and disables fitting when erased', async () => {
    simulateMock.mockResolvedValueOnce({ data: [{ time: 0, A: 1 }, { time: 1, A: 2 }] });
    render(<ParameterEstimationTab model={makeModel('Fit', { k: 1 }, ['A'])} bnglText="fit" />);
    fireEvent.click(screen.getByLabelText('Set import mode to PEtab'));
    fireEvent.click(screen.getByText('Auto-Generate'));
    const input = screen.getByLabelText<HTMLTextAreaElement>('PEtab combined input');
    await waitFor(() => expect(input.value).toContain('[measurements]'));
    const edited = input.value.replace(/^A\tdefault\t0\t.+$/m, 'A\tdefault\t0\t42');
    const run = screen.getByRole<HTMLButtonElement>('button', { name: 'Run Estimation' });
    fireEvent.change(input, { target: { value: '' } });
    expect(run.disabled).toBe(true);
    fireEvent.change(input, { target: { value: edited } });
    analyzeMock.mockRejectedValueOnce(new Error('Test worker unavailable'));
    fireEvent.click(run);
    expect(await screen.findByText(/Test worker unavailable/)).toBeTruthy();
    expect(analyzeMock.mock.calls[0][1].analysisOptions.observed_values[0]).toEqual([42]);
  });

  it.each([
    ['CSV', 'Experimental data CSV', 'time, A'],
    ['PEtab', 'PEtab combined input', '[measurements]'],
  ])('drops generated %s on model change but preserves edits', async (mode, label, marker) => {
    const a = makeModel('First', { k: 1 }, ['A']);
    const b = makeModel('Second', { k: 2 }, ['A']);
    simulateMock.mockResolvedValue({ data: [{ time: 0, A: 1 }, { time: 1, A: 2 }] });
    const { rerender } = render(<ParameterEstimationTab model={a} />);
    fireEvent.click(screen.getByLabelText(mode === 'CSV' ? 'Set import mode to CSV or GDAT' : 'Set import mode to PEtab'));
    const input = screen.getByLabelText<HTMLTextAreaElement>(label);
    const generate = async () => {
      fireEvent.click(screen.getByText('Auto-Generate'));
      await waitFor(() => expect(input.value).toContain(marker));
    };
    await generate();
    rerender(<ParameterEstimationTab model={b} />);
    expect(input.value).not.toContain(marker);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Run Estimation' }).disabled).toBe(true);
    await generate();
    const edited = input.value + '\n# measured in lab';
    fireEvent.change(input, { target: { value: edited } });
    rerender(<ParameterEstimationTab model={a} />);
    expect(input.value).toBe(edited);
  });

  it('cancels pending generation when switching models or entering measurements', () => {
    simulateMock.mockReturnValue(new Promise(() => {}));
    const { rerender } = render(<ParameterEstimationTab model={makeModel('First', { k: 1 }, ['A'])} />);
    const start = () => {
      fireEvent.click(screen.getByText('Auto-Generate'));
      return simulateMock.mock.calls.at(-1)?.[2]?.signal;
    };
    const first = start();
    rerender(<ParameterEstimationTab model={makeModel('Second', { k: 2 }, ['A'])} />);
    expect(first?.aborted).toBe(true);
    const second = start();
    fireEvent.change(screen.getByLabelText('Experimental data CSV'), { target: { value: 'time,A\n0,42' } });
    expect(second?.aborted).toBe(true);
  });

  it('preserves measurements and reports a failed generation', async () => {
    simulateMock.mockRejectedValueOnce(new Error('Solver unavailable'));
    render(<ParameterEstimationTab model={makeModel('First', { k: 1 }, ['A'])} />);
    const input = screen.getByLabelText<HTMLTextAreaElement>('Experimental data CSV');
    const measured = 'time,A\n0,42\n1,21';
    fireEvent.change(input, { target: { value: measured } });
    fireEvent.click(screen.getByText('Auto-Generate'));
    expect(await screen.findByText(/Auto-generation failed: Solver unavailable/)).toBeTruthy();
    expect(input.value).toBe(measured);
  });

  it('replays irregular times with fixed parameters and displays negative R² without fictional intervals', async () => {
    const model = makeModel('Fit', { k: 1 }, ['A']);
    analyzeMock.mockResolvedValue({ result: { bestParams: [2], bestCost: 6, converged: true, evaluations: 40 } });
    runActionsMock.mockResolvedValue({ data: [{ time: 2, A: 1 }, { time: 2.01, A: 1 }, { time: 5, A: 1 }] });
    render(<ParameterEstimationTab model={model} bnglText="fit" />);
    fireEvent.change(screen.getByLabelText('Experimental data CSV'), { target: { value: 'time,A\n2,2\n2.01,3\n5,2' } });
    fireEvent.change(screen.getByLabelText('Algorithm'), { target: { value: 'de' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run Estimation' }));
    expect(await screen.findByText('-8.0000')).toBeTruthy();
    expect(screen.queryByText(/Hessian|95% CI/)).toBeNull();
    expect(analyzeMock.mock.calls[0][1].analysisOptions).toMatchObject({ method: 'differential_evolution', max_generations: 24 });
    const replay = runActionsMock.mock.calls[0][1];
    expect(replay.parameterOverrides).toEqual({ k: 2, fixed: 2 });
    expect(replay.phaseOptions.sample_times).toEqual([2, 2.01, 5]);
    expect(replay.phaseOptions).not.toHaveProperty('n_steps');
  });

  it('withholds individual FIM claims for confounded nonzero columns', async () => {
    analyzeMock.mockResolvedValue({ result: {
      parameterNames: ['a', 'b'], rank: 1, nullspaceDim: 1, unidentifiableParameters: [], paramStdErrors: [123, 123],
    } });
    render(<FIMTab model={makeModel('Confounded', { a: 1, b: 1 }, ['A'])} bnglText="model" />);
    fireEvent.click(screen.getAllByRole('button', { name: /Run Local Sensitivity Analysis/i })[0]);
    expect(await screen.findAllByText('Unresolved')).toHaveLength(2);
    expect(screen.queryByText('1.230e+2')).toBeNull();
  });

  it('rejects incomplete ABC summaries instead of substituting prior midpoints', async () => {
    analyzeMock.mockResolvedValue({ result: { posteriorMean: [null], numParticles: 20, totalEvaluations: 40 } });
    render(<ABCSMCTab model={makeModel('ABC', { ka: 2 }, ['A', 'B'])} bnglText="abc" />);
    fireEvent.click(screen.getByRole('button', { name: /Start Inference/i }));
    expect(await screen.findByText(/invalid posterior/)).toBeTruthy();
    expect(screen.queryByText('BNG3 Posterior Means')).toBeNull();
  });

  it('uses the model horizon and rejects undefined Sobol indices', async () => {
    analyzeMock.mockResolvedValue({ result: { s1: [0], sT: [0], outputVariance: 0, totalEvaluations: 768 } });
    const model = makeModel('Constant', { k: 1 }, ['A']);
    model.simulationOptions = { t_end: 37, n_steps: 100, method: 'ode' };
    render(<SobolSensitivityTab model={model} bnglText="constant" />);
    fireEvent.click(screen.getAllByRole('button', { name: /Start Analysis/i })[0]);
    expect(await screen.findByText(/indices are undefined/)).toBeTruthy();
    expect(analyzeMock.mock.calls[0][1].analysisOptions.t_end).toBe(37);
  });

  it('SobolSensitivityTab resets parameters, bounds (including <=0), and focus observable when switching models', async () => {
    analyzeMock.mockResolvedValue({
      analysis: 'sobol',
      result: { totalEvaluations: 128, outputVariance: 1, s1: [0.6, 0.4], sT: [0.6, 0.4] },
      warnings: [],
      diagnostics: [],
    });

    const modelA = makeModel('ModelA', { alpha: 1, beta: 2 }, ['ObsA']);
    const modelB = makeModel('ModelB', { gamma: 0, delta: -5 }, ['ObsB']);

    const { rerender } = render(<SobolSensitivityTab model={modelA} bnglText="model A" />);
    expect(screen.getByText('alpha')).toBeTruthy();

    rerender(<SobolSensitivityTab model={modelB} bnglText="model B" />);

    await waitFor(() => {
      expect(screen.queryByText('alpha')).toBeNull();
      expect(screen.getByText('gamma')).toBeTruthy();
      expect(screen.getByText('delta')).toBeTruthy();
    });

    const obsSelect = screen.getByLabelText('Focus Observable') as HTMLSelectElement;
    expect(obsSelect.value).toBe('ObsB');

    const startButtons = screen.getAllByRole('button', { name: /Start Analysis/i });
    fireEvent.click(startButtons[0]);

    await waitFor(() => {
      expect(analyzeMock).toHaveBeenCalledTimes(1);
    });

    const [kind, opts] = analyzeMock.mock.calls[0];
    expect(kind).toBe('sobol');
    expect(opts.bnglSource).toBe('model B');
    expect(opts.analysisOptions.parameter_names).toEqual(['gamma', 'delta']);
    expect(opts.analysisOptions.observable).toBe('ObsB');
    // Bounds must be strictly ordered (min < max) even for zero or negative nominal parameters
    const lb = opts.analysisOptions.lower_bounds as number[];
    const ub = opts.analysisOptions.upper_bounds as number[];
    expect(lb[0]).toBeLessThan(ub[0]);
    expect(lb[1]).toBeLessThan(ub[1]);
  });

  it('FIMTab clears stale results and resets selected parameters when switching models', async () => {
    analyzeMock.mockResolvedValue({
      analysis: 'fim',
      result: {
        parameterNames: ['alpha', 'beta'],
        rank: 2,
        conditionNumber: 1.5,
        eigenvalues: [2, 1],
        paramStdErrors: [0.1, 0.2],
        unidentifiableParameters: [],
        nullspaceDim: 0,
      },
      warnings: [],
      diagnostics: [],
    });

    const modelA = makeModel('ModelA', { alpha: 1, beta: 2 }, ['ObsA']);
    const modelB = makeModel('ModelB', { gamma: 3, delta: 4 }, ['ObsB']);

    const { rerender } = render(<FIMTab model={modelA} bnglText="model A" />);
    const runButtonsA = screen.getAllByRole('button', { name: /Run Local Sensitivity Analysis/i });
    fireEvent.click(runButtonsA[0]);

    await waitFor(() => {
      expect(analyzeMock).toHaveBeenCalledTimes(1);
    });

    analyzeMock.mockClear();
    analyzeMock.mockResolvedValue({
      analysis: 'fim',
      result: {
        parameterNames: ['gamma', 'delta'],
        rank: 2,
        conditionNumber: 1.2,
        eigenvalues: [3, 2],
        paramStdErrors: [0.05, 0.05],
        unidentifiableParameters: [],
        nullspaceDim: 0,
      },
      warnings: [],
      diagnostics: [],
    });

    rerender(<FIMTab model={modelB} bnglText="model B" />);

    const runButtonsB = screen.getAllByRole('button', { name: /Run Local Sensitivity Analysis/i });
    fireEvent.click(runButtonsB[0]);

    await waitFor(() => {
      expect(analyzeMock).toHaveBeenCalledTimes(1);
    });

    const [kind, opts] = analyzeMock.mock.calls[0];
    expect(kind).toBe('fim');
    expect(opts.bnglSource).toBe('model B');
    expect(opts.analysisOptions.parameter_names).toEqual(['gamma', 'delta']);
  });

  it('ProfileLikelihoodTab resets selected parameters when switching models', async () => {
    analyzeMock.mockResolvedValueOnce({
      result: { bestParams: [2.5, 3.5], bestCost: 0.1, converged: true },
    });
    runActionsMock.mockImplementation(async (_src: string, req: { parameterOverrides?: Record<string, number> }) => {
      const g = req.parameterOverrides?.gamma ?? 2.5;
      const d = req.parameterOverrides?.delta ?? 3.5;
      const shift = (g - 2.5) * 5 + (d - 3.5) * 5;
      return {
        data: [
          { time: 0, A: 100 + shift, B: 0 },
          { time: 10, A: 60 + shift, B: 40 },
          { time: 20, A: 36 + shift, B: 64 },
          { time: 30, A: 22 + shift, B: 78 },
          { time: 50, A: 8 + shift, B: 92 },
        ],
      };
    });

    const modelA = makeModel('ModelA', { alpha: 1, beta: 2 }, ['A', 'B']);
    const modelB = makeModel('ModelB', { gamma: 3, delta: 4 }, ['A', 'B']);

    const { rerender } = render(<ProfileLikelihoodTab model={modelA} bnglText="model A" />);
    rerender(<ProfileLikelihoodTab model={modelB} bnglText="model B" />);

    const startButtons = screen.getAllByRole('button', { name: /Start Analysis/i });
    fireEvent.click(startButtons[0]);

    await waitFor(() => {
      expect(screen.getByText('Analysis Complete')).toBeTruthy();
    });

    expect(analyzeMock).toHaveBeenCalledTimes(1);
    const [kind, opts] = analyzeMock.mock.calls[0];
    expect(kind).toBe('fit_parameters');
    expect(opts.bnglSource).toBe('model B');
    expect(opts.analysisOptions.parameter_names).toEqual(['gamma', 'delta']);
    expect(runActionsMock).toHaveBeenCalled();
    expect(runActionsMock.mock.calls[0][0]).toBe('model B');
    expect(runActionsMock.mock.calls[0][1].parameterOverrides).toMatchObject({ gamma: 2.5, delta: 3.5 });
  });

  it('ABCSMCTab resets priors (including <=0 bounds) when switching models', async () => {
    analyzeMock.mockResolvedValue({
      analysis: 'abc_smc',
      result: { numParticles: 50, totalEvaluations: 100, posteriorMean: [5] },
      warnings: [],
      diagnostics: [],
    });

    const modelA = makeModel('ModelA', { ka: 1, kd: 2 }, ['A', 'B']);
    const modelB = makeModel('ModelB', { k0: 5, zero0: 0, neg0: -2 }, ['A', 'B']);

    const { rerender } = render(<ABCSMCTab model={modelA} bnglText="model A" />);
    expect(screen.getByText('ka')).toBeTruthy();

    rerender(<ABCSMCTab model={modelB} bnglText="model B" />);

    await waitFor(() => {
      expect(screen.queryByText('ka')).toBeNull();
      expect(screen.getByText('k0')).toBeTruthy();
      expect(screen.getByText('zero0')).toBeTruthy();
      expect(screen.getByText('neg0')).toBeTruthy();
    });

    const startButtons = screen.getAllByRole('button', { name: /Start Analysis/i });
    fireEvent.click(startButtons[0]);

    await waitFor(() => {
      expect(analyzeMock).toHaveBeenCalledTimes(1);
    });

    const [kind, opts] = analyzeMock.mock.calls[0];
    expect(kind).toBe('abc_smc');
    expect(opts.bnglSource).toBe('model B');
    expect(opts.parameterOverrides).toEqual({ fixed: 2 });
    expect(opts.analysisOptions.parameter_names).toEqual(['k0', 'zero0', 'neg0']);
    const lb = opts.analysisOptions.lower_bounds as number[];
    const ub = opts.analysisOptions.upper_bounds as number[];
    for (let i = 0; i < lb.length; i++) {
      expect(lb[i]).toBeLessThan(ub[i]);
    }
  });
});
