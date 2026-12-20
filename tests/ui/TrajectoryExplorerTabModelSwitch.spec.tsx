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
  materializeSharedSimulationResult: vi.fn(),
}));

vi.mock('umap-js', () => ({
  UMAP: class {
    fit(matrix: number[][]) {
      return matrix.map((_, idx) => [idx * 0.1, idx * 0.2]);
    }
  },
}));

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ScatterChart: ({ children }: { children: React.ReactNode }) => <div data-testid="umap-scatter">{children}</div>,
  Scatter: () => <div />,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  CartesianGrid: () => null,
}));

vi.mock('../../components/charts/TimeSeriesChart', () => ({
  TimeSeriesChart: () => <div data-testid="mock-traj-chart" />,
}));

import { TrajectoryExplorerTab } from '../../components/tabs/TrajectoryExplorerTab';

const MODEL_A: BNGLModel = {
  name: 'ModelA',
  parameters: { kf: 0.1 },
  moleculeTypes: [],
  species: [],
  observables: [
    { type: 'Molecules', name: 'FreeA', pattern: 'A(b)' },
    { type: 'Molecules', name: 'PhosA', pattern: 'A(p~p)' },
  ],
  reactions: [],
  reactionRules: [],
};

const MODEL_B: BNGLModel = {
  name: 'ModelB',
  parameters: { k_on: 0.02 },
  moleculeTypes: [],
  species: [],
  observables: [{ type: 'Molecules', name: 'ObsX', pattern: 'X(y)' }],
  reactions: [],
  reactionRules: [],
};

const ENSEMBLE_A: SimulationResults[] = Array.from({ length: 5 }, (_, idx) => ({
  headers: ['time', 'FreeA', 'PhosA'],
  data: [
    { time: 0, FreeA: 100, PhosA: 0 },
    { time: 10, FreeA: 40 + idx, PhosA: 60 - idx },
  ],
}));

beforeEach(() => {
  runEnsembleMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('TrajectoryExplorerTab model-switch cleanup and abort', () => {
  it('clears completed ensemble UMAP, observable controls, and export when switching models', async () => {
    runEnsembleMock.mockResolvedValue(ENSEMBLE_A);

    const { rerender } = render(<TrajectoryExplorerTab model={MODEL_A} bnglText="model A" />);

    fireEvent.click(screen.getByRole('button', { name: /Run Ensemble/i }));

    await waitFor(() => {
      expect(screen.getByTestId('umap-scatter')).toBeTruthy();
    });
    expect(screen.getByText('FreeA')).toBeTruthy();
    expect(screen.getByText('PhosA')).toBeTruthy();

    // Switch to Model B -> stale Model A UMAP and observable chips must disappear
    rerender(<TrajectoryExplorerTab model={MODEL_B} bnglText="model B" />);

    expect(screen.queryByTestId('umap-scatter')).toBeNull();
    expect(screen.queryByText('FreeA')).toBeNull();
    expect(screen.queryByText('PhosA')).toBeNull();
  });

  it('aborts an in-flight ensemble run when switching models mid-run', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolvePending: ((value: SimulationResults[]) => void) | undefined;

    runEnsembleMock.mockImplementation((_model, _opts, _size, _onProgress, signal: AbortSignal) => {
      capturedSignal = signal;
      return new Promise<SimulationResults[]>((resolve) => {
        resolvePending = resolve;
      });
    });

    const { rerender } = render(<TrajectoryExplorerTab model={MODEL_A} bnglText="model A" />);
    fireEvent.click(screen.getByRole('button', { name: /Run Ensemble/i }));

    await waitFor(() => {
      expect(capturedSignal).toBeDefined();
    });
    expect(capturedSignal?.aborted).toBe(false);

    // Switch to Model B while Model A's ensemble is still running
    rerender(<TrajectoryExplorerTab model={MODEL_B} bnglText="model B" />);
    expect(capturedSignal?.aborted).toBe(true);

    // Even if the stale promise resolves afterwards, it must not render Model A's UMAP
    resolvePending?.(ENSEMBLE_A);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('umap-scatter')).toBeNull();
    expect(screen.queryByText('FreeA')).toBeNull();
  });
});
