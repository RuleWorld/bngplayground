// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { BNGLModel, SimulationOptions, SimulationResults } from '../../types';

const simulateWithSourceOverridesMock = vi.fn();

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    getModelSource: vi.fn(() => 'begin model\nend model'),
    simulateWithSourceOverrides: (...args: unknown[]) => simulateWithSourceOverridesMock(...args),
    simulatePreparedWithOverrides: vi.fn(),
  },
}));

vi.mock('../../components/charts/TimeSeriesChart', () => ({
  TimeSeriesChart: ({ series }: { series: Array<{ name: string }> }) => (
    <div data-testid="mock-comparison-chart">{series.map((s) => s.name).join(' | ')}</div>
  ),
}));

import { ComparisonPanel } from '../../components/ComparisonPanel';

const MODEL_A: BNGLModel = {
  name: 'ModelA',
  parameters: { kf: 0.1, kr: 0.05 },
  moleculeTypes: [],
  species: [],
  observables: [{ type: 'Molecules', name: 'PhosA', pattern: 'A(p~p)' }],
  reactions: [],
  reactionRules: [],
};

const MODEL_B: BNGLModel = {
  name: 'ModelB',
  parameters: { k_on: 0.02, k_off: 0.01 },
  moleculeTypes: [],
  species: [],
  observables: [{ type: 'Molecules', name: 'ObsX', pattern: 'X(y)' }],
  reactions: [],
  reactionRules: [],
};

const BASE_RESULTS_A: SimulationResults = {
  headers: ['time', 'PhosA'],
  data: [
    { time: 0, PhosA: 0 },
    { time: 10, PhosA: 25 },
  ],
};

const COMP_RESULTS_A: SimulationResults = {
  headers: ['time', 'PhosA'],
  data: [
    { time: 0, PhosA: 0 },
    { time: 10, PhosA: 45 },
  ],
};

const BASE_RESULTS_B: SimulationResults = {
  headers: ['time', 'ObsX'],
  data: [
    { time: 0, ObsX: 120 },
    { time: 10, ObsX: 80 },
  ],
};

beforeEach(() => {
  simulateWithSourceOverridesMock.mockReset();
  simulateWithSourceOverridesMock.mockResolvedValue(COMP_RESULTS_A);
});

afterEach(() => {
  cleanup();
});

describe('ComparisonPanel (What-If Comparison)', () => {
  it('keeps plotted series labeled with the applied multiplier when controls change before re-running', async () => {
    const activeSimOptions: SimulationOptions = { method: 'ode', t_end: 250, n_steps: 500 };

    render(
      <ComparisonPanel
        model={MODEL_A}
        baseResults={BASE_RESULTS_A}
        bnglText={'begin model\nend model'}
        simulationOptions={activeSimOptions}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Parameter to modify/i), { target: { value: 'kf' } });
    fireEvent.change(screen.getByLabelText(/Multiply by/i), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /^Compare$/i }));

    await waitFor(() => {
      expect(screen.getByTestId('mock-comparison-chart').textContent).toContain('PhosA (2×)');
    });
    expect(screen.getByText(/Modified \(kf × 2×\)/i)).toBeTruthy();

    // Verify active simulationOptions were forwarded so base & modified share the same horizon
    expect(simulateWithSourceOverridesMock).toHaveBeenCalledWith(
      'begin model\nend model',
      { kf: 0.2 },
      activeSimOptions,
      expect.any(Object),
    );

    // Change multiplier to 10x without clicking Compare: chart must NOT relabel 2x curves as 10x
    fireEvent.change(screen.getByLabelText(/Multiply by/i), { target: { value: '10' } });
    expect(screen.getByTestId('mock-comparison-chart').textContent).toContain('PhosA (2×)');
    expect(screen.getByTestId('mock-comparison-chart').textContent).not.toContain('PhosA (10×)');
    expect(screen.getByText(/Modified \(kf × 2×\)/i)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/click Compare to update/i);
  });

  it('resets orphaned selectedParam and disables Compare when switching to a different model', async () => {
    const { rerender } = render(
      <ComparisonPanel model={MODEL_A} baseResults={BASE_RESULTS_A} bnglText="model A" />,
    );

    fireEvent.change(screen.getByLabelText(/Parameter to modify/i), { target: { value: 'kf' } });
    const compareBtn = screen.getByRole('button', { name: /^Compare$/i }) as HTMLButtonElement;
    expect(compareBtn.disabled).toBe(false);

    // Switch to Model B which has k_on/k_off instead of kf
    rerender(<ComparisonPanel model={MODEL_B} baseResults={BASE_RESULTS_B} bnglText="model B" />);

    const select = screen.getByLabelText(/Parameter to modify/i) as HTMLSelectElement;
    expect(select.value).toBe('');
    expect((screen.getByRole('button', { name: /^Compare$/i }) as HTMLButtonElement).disabled).toBe(true);
  });
});
