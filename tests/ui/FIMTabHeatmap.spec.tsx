// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BNGLModel } from '../../types';
import { FIMTab } from '../../components/tabs/FIMTab';
import { bnglService } from '../../services/bnglService';

const MODEL: BNGLModel = {
  name: 'fim_heatmap_model',
  parameters: { kf: 1.0, kr: 0.2 },
  moleculeTypes: [{ name: 'A', components: [] }],
  species: [{ name: 'A()', initialConcentration: 10 }],
  observables: [{ type: 'Molecules', name: 'A_obs', pattern: 'A()' }],
  reactions: [],
  reactionRules: [
    { name: 'R1', reactants: ['A()'], products: ['0'], rate: 'kf', isBidirectional: false },
  ],
};

describe('FIMTab FIMHeatmap integration', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders Correlation and Fisher Information heatmaps when BNG3 returns FIM matrices', async () => {
    vi.spyOn(bnglService, 'analyze').mockResolvedValue({
      result: {
        parameterNames: ['kf', 'kr'],
        rank: 2,
        conditionNumber: 4.5,
        determinant: 12.0,
        eigenvalues: [10.0, 2.2],
        paramStdErrors: [0.05, 0.1],
        unidentifiableParameters: [],
        nullspaceDim: 0,
        correlationMatrix: [
          [1.0, -0.4],
          [-0.4, 1.0],
        ],
        fisherMatrix: [
          [100.0, -15.0],
          [-15.0, 25.0],
        ],
      },
      warnings: [],
    });

    const originalWorker = globalThis.Worker;
    Object.defineProperty(globalThis, 'Worker', {
      value: class FakeWorker {},
      configurable: true,
    });

    try {
      render(<FIMTab model={MODEL} bnglText="begin model\nend model" />);
      fireEvent.click(screen.getAllByRole('button', { name: /Run Local Sensitivity Analysis/i })[0]);

      await waitFor(() => {
        expect(screen.getByRole('img', { name: 'Parameter correlation matrix heatmap' })).toBeTruthy();
      });

      const fimToggle = screen.getByRole('button', { name: /Fisher Information Matrix \(heatmap\)/i });
      expect(fimToggle.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(fimToggle);

      expect(screen.getByRole('img', { name: 'Fisher Information Matrix heatmap' })).toBeTruthy();
    } finally {
      Object.defineProperty(globalThis, 'Worker', {
        value: originalWorker,
        configurable: true,
      });
    }
  });
});
