// @vitest-environment jsdom
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BNGLModel, SimulationResults } from '../../types';
import { ResultsChart, getSelectedSimulationSlice, reconcileVisibleSeries } from '../../components/ResultsChart';

describe('ResultsChart helpers', () => {
  it('uses the selected suffix slice instead of the default dataset', () => {
    const results: SimulationResults = {
      headers: ['time', 'ObsA'],
      data: [
        { time: 0, ObsA: 1 },
        { time: 1, ObsA: 2 },
      ],
      dataBySuffix: {
        __default__: [
          { time: 0, ObsA: 1 },
          { time: 1, ObsA: 2 },
        ],
        phase_2: [
          { time: 10, ObsA: 101 },
          { time: 20, ObsA: 202 },
        ],
      },
      speciesHeaders: ['S1'],
      speciesData: [{ S1: 5 }],
      speciesDataBySuffix: {
        phase_2: [{ S1: 50 }],
      },
    };

    const slice = getSelectedSimulationSlice(results, 'phase_2', null);

    expect(slice.sourceData).toEqual(results.dataBySuffix?.phase_2);
    expect(slice.sourceSpeciesData).toEqual(results.speciesDataBySuffix?.phase_2);
    expect(slice.selectedResults?.data).toEqual(results.dataBySuffix?.phase_2);
    expect(slice.selectedResults?.speciesData).toEqual(results.speciesDataBySuffix?.phase_2);
  });

  it('restores available series when current visibility does not match result headers', () => {
    const visible = new Set(['OldObs']);
    const reconciled = reconcileVisibleSeries(visible, ['ObsA', 'ObsB']);

    expect(reconciled).toEqual(new Set(['ObsA', 'ObsB']));
  });

  it('preserves current selection when it still overlaps with available series', () => {
    const visible = new Set(['ObsB']);
    const reconciled = reconcileVisibleSeries(visible, ['ObsA', 'ObsB']);

    expect(reconciled).toBeNull();
  });

  it('keeps individual suffix tabs selectable for branched staged protocols like Harmon_2017', () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    const stagedModel: BNGLModel = {
      name: 'Harmon_2017',
      parameters: {},
      moleculeTypes: [],
      species: [],
      observables: [{ type: 'molecules', name: 'R_bound', pattern: 'R(a!+)' }],
      reactions: [],
      reactionRules: [],
      simulationPhases: [
        { method: 'ode', suffix: 'p1_5', t_end: 5, n_steps: 50 },
        { method: 'ode', suffix: 'p2_5', t_end: 5, n_steps: 50 },
        { method: 'ode', suffix: 'p3_5', t_end: 5, n_steps: 50 },
      ],
      concentrationChanges: [
        { species: '', value: 0, mode: 'save', afterPhaseIndex: 0 },
        { species: '', value: 0, mode: 'reset', afterPhaseIndex: 1 },
      ],
    };
    const stagedResults: SimulationResults = {
      headers: ['time', 'R_bound'],
      data: [{ time: 0, R_bound: 0 }, { time: 5, R_bound: 10 }],
      dataBySuffix: {
        p1_5: [{ time: 0, R_bound: 0 }, { time: 5, R_bound: 10 }],
        p2_5: [{ time: 0, R_bound: 10 }, { time: 5, R_bound: 2 }],
        p3_5: [{ time: 0, R_bound: 2 }, { time: 5, R_bound: 8 }],
      },
    };

    try {
      render(
        <ResultsChart
          results={stagedResults}
          model={stagedModel}
          visibleSpecies={new Set(['R_bound'])}
          onVisibleSpeciesChange={() => {}}
        />,
      );

      expect(screen.getByRole('button', { name: 'p1_5' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'p2_5' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'p3_5' })).toBeTruthy();
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});