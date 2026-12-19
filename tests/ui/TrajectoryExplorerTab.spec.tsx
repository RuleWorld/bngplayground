// @vitest-environment jsdom
import React from 'react';
import { render, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { BNGLModel, SimulationResults } from '../../types';

const runEnsembleMock = vi.fn();

vi.mock('../../services/BnglWorkerPool', () => ({
  bnglWorkerPool: {
    runEnsemble: (...args: unknown[]) => runEnsembleMock(...args),
  },
  isSharedEnsembleResultsHandle: () => false,
  materializeSharedSimulationResult: () => ({ headers: ['time'], data: [] }),
}));

import { TrajectoryExplorerTab } from '../../components/tabs/TrajectoryExplorerTab';

const ligonLikeModel: BNGLModel = {
  name: 'Ligon_2014',
  parameters: { k: 0.01 },
  moleculeTypes: [{ name: 'GFP', components: [] }],
  species: [{ name: 'GFP()', initialConcentration: 10 }],
  observables: [{ type: 'molecules', name: 'GFP', pattern: 'GFP()' }],
  reactions: [],
  reactionRules: [],
  simulationPhases: [{ method: 'nf', t_end: 108000, n_steps: 300, suffix: 'nf' }],
};

describe('TrajectoryExplorerTab horizon controls', () => {
  beforeEach(() => {
    runEnsembleMock.mockReset();
    const fakeRuns: SimulationResults[] = [
      { headers: ['time', 'GFP'], data: [{ time: 0, GFP: 10 }, { time: 108000, GFP: 25 }] },
    ];
    runEnsembleMock.mockResolvedValue(fakeRuns);
  });

  it('inherits active experiment horizon and NFsim method and allows user editing', async () => {
    render(
      <TrajectoryExplorerTab
        model={ligonLikeModel}
        bnglText="begin model\nend model\nsimulate_nf({t_end=>30*3600,n_steps=>300});"
        simulationOptions={{ method: 'nf', t_end: 108000, n_steps: 300 }}
        simulationMethod="nf"
      />,
    );

    const methodSelect = screen.getByLabelText('Simulation Method') as HTMLSelectElement;
    const tEndInput = screen.getByLabelText('T End') as HTMLInputElement;
    const stepsInput = screen.getByLabelText('Steps') as HTMLInputElement;

    expect(methodSelect.value).toBe('nf');
    expect(tEndInput.value).toBe('108000');
    expect(stepsInput.value).toBe('300');

    // Run ensemble with inherited 30-hour window
    fireEvent.click(screen.getByRole('button', { name: /Run Ensemble/i }));
    await waitFor(() => expect(runEnsembleMock).toHaveBeenCalledTimes(1));
    expect(runEnsembleMock.mock.calls[0][1]).toMatchObject({
      method: 'nf',
      t_end: 108000,
      n_steps: 300,
    });

    // User edits horizon directly in panel
    fireEvent.change(tEndInput, { target: { value: '7200' } });
    fireEvent.change(stepsInput, { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Ensemble/i }));

    await waitFor(() => expect(runEnsembleMock).toHaveBeenCalledTimes(2));
    expect(runEnsembleMock.mock.calls[1][1]).toMatchObject({
      method: 'nf',
      t_end: 7200,
      n_steps: 120,
    });
  });
});
