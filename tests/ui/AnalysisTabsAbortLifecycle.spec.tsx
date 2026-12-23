// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { BNGLModel, SimulationResults } from '../../types';

const analyzeMock = vi.fn();
const runActionsMock = vi.fn();
const getParameterOverridesForSourceMock = vi.fn(() => ({}));

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    analyze: (...args: unknown[]) => analyzeMock(...args),
    runActions: (...args: unknown[]) => runActionsMock(...args),
    getParameterOverridesForSource: (...args: unknown[]) => getParameterOverridesForSourceMock(...args),
    simulate: vi.fn(),
  },
}));

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ['light', vi.fn()],
}));

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    ResponsiveContainer: passthrough,
    BarChart: passthrough,
    Bar: passthrough,
    LineChart: passthrough,
    Line: passthrough,
    ReferenceLine: passthrough,
    XAxis: passthrough,
    YAxis: passthrough,
    CartesianGrid: passthrough,
    Tooltip: passthrough,
    Cell: passthrough,
  };
});

import { ABCSMCTab } from '../../components/tabs/ABCSMCTab';
import { ProfileLikelihoodTab } from '../../components/tabs/ProfileLikelihoodTab';
import { TemporalAnalysisTab } from '../../components/tabs/TemporalAnalysisTab';

function makeModel(name: string, parameters: Record<string, number>): BNGLModel {
  return {
    name,
    parameters,
    moleculeTypes: [],
    species: [],
    observables: [
      { type: 'Molecules', name: 'A', pattern: 'A()' },
      { type: 'Molecules', name: 'B', pattern: 'B()' },
    ],
    reactions: [],
    reactionRules: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Analysis tabs abort lifecycle and stale-run guards', () => {
  const originalWorker = globalThis.Worker;

  beforeEach(() => {
    analyzeMock.mockReset();
    runActionsMock.mockReset();
    getParameterOverridesForSourceMock.mockReturnValue({});
    (globalThis as unknown as { Worker: unknown }).Worker = class MockWorker {};
  });

  afterEach(() => {
    (globalThis as unknown as { Worker: unknown }).Worker = originalWorker;
  });

  it('ABCSMCTab aborts in-flight worker analysis on model switch and ignores stale resolution', async () => {
    let capturedSignal: AbortSignal | undefined;
    const pending = deferred<{ result: { numParticles: number; totalEvaluations: number; posteriorMean: number[] } }>();

    analyzeMock.mockImplementationOnce((_kind: string, _payload: unknown, opts?: { signal?: AbortSignal }) => {
      capturedSignal = opts?.signal;
      return pending.promise;
    });

    const modelA = makeModel('ModelA', { ka: 1 });
    const modelB = makeModel('ModelB', { kb: 2 });

    const { rerender } = render(<ABCSMCTab model={modelA} bnglText="begin model\n# A\nend model" />);

    fireEvent.click(screen.getByRole('button', { name: /Start Inference/i }));
    await waitFor(() => expect(analyzeMock).toHaveBeenCalledTimes(1));
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    // Switch to Model B while Model A's inference is still running
    rerender(<ABCSMCTab model={modelB} bnglText="begin model\n# B\nend model" />);

    expect(capturedSignal?.aborted).toBe(true);

    // Even if the stale promise resolves late, it must not render Model A's posterior under Model B
    await act(async () => {
      pending.resolve({
        result: { numParticles: 200, totalEvaluations: 800, posteriorMean: [1.234] },
      });
      await Promise.resolve();
    });

    expect(screen.queryByText(/Posterior Summary/i)).toBeNull();
  });

  it('ABCSMCTab exposes a Cancel button while running that aborts the active request', async () => {
    let capturedSignal: AbortSignal | undefined;
    analyzeMock.mockImplementationOnce((_kind: string, _payload: unknown, opts?: { signal?: AbortSignal }) => {
      capturedSignal = opts?.signal;
      return new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });

    const modelA = makeModel('ModelA', { ka: 1 });
    render(<ABCSMCTab model={modelA} bnglText="begin model\n# A\nend model" />);

    fireEvent.click(screen.getByRole('button', { name: /Start Inference/i }));
    const cancelBtn = await screen.findByRole('button', { name: /Cancel/i });
    fireEvent.click(cancelBtn);

    expect(capturedSignal?.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Cancel/i })).toBeNull());
  });

  it('ProfileLikelihoodTab aborts in-flight worker analysis on model switch and exposes Cancel', async () => {
    let capturedSignal: AbortSignal | undefined;
    const pending = deferred<{ result: { bestParams: number[]; bestCost: number; converged: boolean } }>();

    analyzeMock.mockImplementationOnce((_kind: string, _payload: unknown, opts?: { signal?: AbortSignal }) => {
      capturedSignal = opts?.signal;
      return pending.promise;
    });

    const modelA = makeModel('ModelA', { ka: 1 });
    const modelB = makeModel('ModelB', { kb: 2 });

    const { rerender } = render(<ProfileLikelihoodTab model={modelA} bnglText="begin model\n# A\nend model" />);

    const startButtons = screen.getAllByRole('button', { name: /Start Analysis/i });
    fireEvent.click(startButtons[0]);

    await waitFor(() => expect(analyzeMock).toHaveBeenCalledTimes(1));
    expect(capturedSignal?.aborted).toBe(false);
    expect(screen.getByRole('button', { name: /Cancel/i })).toBeTruthy();

    rerender(<ProfileLikelihoodTab model={modelB} bnglText="begin model\n# B\nend model" />);
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('TemporalAnalysisTab aborts in-flight temporal_it analysis on results change and ignores stale resolution', async () => {
    let capturedSignal: AbortSignal | undefined;
    const pending = deferred<{ result: { numChannels: number; numBins: number } }>();

    analyzeMock.mockImplementationOnce((_kind: string, _payload: unknown, opts?: { signal?: AbortSignal }) => {
      capturedSignal = opts?.signal;
      return pending.promise;
    });

    const modelA = makeModel('ModelA', { ka: 1 });
    const results1: SimulationResults = {
      headers: ['time', 'A'],
      data: [{ time: 0, A: 10 }, { time: 1, A: 5 }],
      firingLog: [
        { time: 0.1, reactionIndex: 0, propensity: 1 },
        { time: 0.5, reactionIndex: 0, propensity: 1 },
      ],
    };
    const results2: SimulationResults = {
      headers: ['time', 'A'],
      data: [{ time: 0, A: 20 }, { time: 1, A: 15 }],
      firingLog: [{ time: 0.2, reactionIndex: 1, propensity: 2 }],
    };

    const { rerender } = render(
      <TemporalAnalysisTab
        model={modelA}
        results={results1}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        modelSource="begin model\n# A\nend model"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Analyze Information Flow/i }));
    await waitFor(() => expect(analyzeMock).toHaveBeenCalledTimes(1));
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    // Switch results while analysis is in flight
    rerender(
      <TemporalAnalysisTab
        model={modelA}
        results={results2}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        modelSource="begin model\n# A\nend model"
      />,
    );

    expect(capturedSignal?.aborted).toBe(true);

    // Resolving stale analysis must not render stale BNG3 Channels summary
    await act(async () => {
      pending.resolve({ result: { numChannels: 99, numBins: 20 } });
      await Promise.resolve();
    });

    expect(screen.queryByText('99')).toBeNull();
  });
});
