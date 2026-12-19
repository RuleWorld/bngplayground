// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { BNGLModel, SimulationResults } from '../../types';
import type { CustomExpression } from '../../components/ExpressionInputPanel';

let capturedVisibleSpecies = new Set<string>();
let capturedExpressions: CustomExpression[] = [];

vi.mock('../../components/ResultsChart', () => ({
  ResultsChart: ({
    visibleSpecies,
    expressions,
  }: {
    visibleSpecies: Set<string>;
    expressions: CustomExpression[];
  }) => {
    capturedVisibleSpecies = new Set(visibleSpecies);
    capturedExpressions = [...expressions];
    return (
      <div data-testid="mock-results-chart">
        visible:{Array.from(visibleSpecies).sort().join(',')}
      </div>
    );
  },
}));

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    exportText: vi.fn(),
  },
}));

import { VisualizationPanel } from '../../components/VisualizationPanel';

function makeModel(name: string, observables: string[]): BNGLModel {
  return {
    name,
    parameters: { kf: 0.1 },
    moleculeTypes: [{ name: 'A', components: [] }],
    species: [{ name: 'A()', initialConcentration: 100 }],
    observables: observables.map((o) => ({ type: 'Molecules', name: o, pattern: 'A()' })),
    reactions: [],
    reactionRules: [],
  };
}

const MOCK_RESULTS: SimulationResults = {
  headers: ['time', 'FreeA', 'PhosA'],
  data: [
    { time: 0, FreeA: 100, PhosA: 0 },
    { time: 10, FreeA: 40, PhosA: 60 },
  ],
};

afterEach(() => {
  cleanup();
  capturedVisibleSpecies = new Set();
  capturedExpressions = [];
});

describe('VisualizationPanel custom expression lifecycle across model updates and switches', () => {
  it('preserves custom expression visibility on same-model re-parse and clears stale expressions on model switch', () => {
    const modelA = makeModel('ModelA', ['FreeA', 'PhosA']);

    const { rerender } = render(
      <VisualizationPanel
        model={modelA}
        results={MOCK_RESULTS}
        onSimulate={vi.fn()}
        isSimulating={false}
        onCancelSimulation={vi.fn()}
        modelName="ModelA"
        modelId="model-a"
      />
    );

    // Expand Custom Expressions panel and add RatioA = PhosA / (FreeA + 1)
    fireEvent.click(screen.getByRole('button', { name: /Custom Expressions/i }));
    const inputs = screen.getAllByRole('textbox');
    fireEvent.change(inputs[0], { target: { value: 'RatioA' } });
    fireEvent.change(inputs[1], { target: { value: 'PhosA / (FreeA + 1)' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add$/i }));

    expect(capturedExpressions.map((e) => e.name)).toEqual(['RatioA']);
    expect(capturedVisibleSpecies.has('RatioA')).toBe(true);

    // Same model re-parsed with new object reference (e.g. parameter edit):
    // RatioA must remain in expressions AND stay visible on the chart.
    const modelAParamEdited = makeModel('ModelA', ['FreeA', 'PhosA']);
    rerender(
      <VisualizationPanel
        model={modelAParamEdited}
        results={MOCK_RESULTS}
        onSimulate={vi.fn()}
        isSimulating={false}
        onCancelSimulation={vi.fn()}
        modelName="ModelA"
        modelId="model-a"
      />
    );

    expect(capturedExpressions.map((e) => e.name)).toEqual(['RatioA']);
    expect(capturedVisibleSpecies.has('RatioA')).toBe(true);

    // Switch to a different model (briefly null during load, then ModelB):
    // Stale RatioA expression from ModelA must be cleared.
    rerender(
      <VisualizationPanel
        model={null}
        results={null}
        onSimulate={vi.fn()}
        isSimulating={false}
        onCancelSimulation={vi.fn()}
        modelName="ModelB"
        modelId="model-b"
      />
    );
    const modelB = makeModel('ModelB', ['ObsX', 'ObsY']);
    rerender(
      <VisualizationPanel
        model={modelB}
        results={null}
        onSimulate={vi.fn()}
        isSimulating={false}
        onCancelSimulation={vi.fn()}
        modelName="ModelB"
        modelId="model-b"
      />
    );

    expect(capturedExpressions).toEqual([]);
    expect(capturedVisibleSpecies.has('RatioA')).toBe(false);
    expect(Array.from(capturedVisibleSpecies).sort()).toEqual(['ObsX', 'ObsY']);
  });

  it('prunes math custom expressions when their referenced observable is removed from the same model', () => {
    const modelA = makeModel('ModelA', ['FreeA', 'PhosA']);

    const { rerender } = render(
      <VisualizationPanel
        model={modelA}
        results={MOCK_RESULTS}
        onSimulate={vi.fn()}
        isSimulating={false}
        onCancelSimulation={vi.fn()}
        modelName="ModelA"
        modelId={null}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Custom Expressions/i }));
    const inputs = screen.getAllByRole('textbox');
    fireEvent.change(inputs[0], { target: { value: 'RatioA' } });
    fireEvent.change(inputs[1], { target: { value: 'PhosA / (FreeA + 1)' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add$/i }));
    expect(capturedExpressions.map((e) => e.name)).toEqual(['RatioA']);

    // Re-parse same model after deleting PhosA observable
    const modelAWithoutPhos = makeModel('ModelA', ['FreeA']);
    rerender(
      <VisualizationPanel
        model={modelAWithoutPhos}
        results={MOCK_RESULTS}
        onSimulate={vi.fn()}
        isSimulating={false}
        onCancelSimulation={vi.fn()}
        modelName="ModelA"
        modelId={null}
      />
    );

    expect(capturedExpressions).toEqual([]);
    expect(capturedVisibleSpecies.has('RatioA')).toBe(false);
  });
});
