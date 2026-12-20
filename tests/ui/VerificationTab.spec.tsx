// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { BNGLModel, SimulationResults } from '../../types';
import { VerificationTab } from '../../components/tabs/VerificationTab';

const MODEL_A: BNGLModel = {
  name: 'ModelA',
  parameters: { kf: 0.1 },
  moleculeTypes: [],
  species: [],
  observables: [
    { type: 'Molecules', name: 'FreeA', pattern: 'A(b,p~u)' },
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
  observables: [
    { type: 'Molecules', name: 'ObsX', pattern: 'X(y)' },
    { type: 'Molecules', name: 'ObsXY', pattern: 'X(y!1).Y(x!1)' },
  ],
  reactions: [],
  reactionRules: [],
};

const RESULTS_A: SimulationResults = {
  headers: ['time', 'FreeA', 'PhosA'],
  data: [
    { time: 0, FreeA: 100, PhosA: 0 },
    { time: 10, FreeA: 20, PhosA: 80 },
  ],
};

afterEach(() => {
  cleanup();
});

describe('VerificationTab model-switch and results-clear hygiene', () => {
  it('clears stale pass/fail summary when results become null on same model while keeping valid constraints', () => {
    const { rerender } = render(<VerificationTab model={MODEL_A} results={RESULTS_A} />);

    // Add default constraint (FreeA < 100) which fails at t=0 (FreeA = 100)
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Constraint/i }));
    expect(screen.getByText(/Verification Summary/i)).toBeTruthy();
    expect(screen.getByText(/1 failed/i)).toBeTruthy();

    // Reparse clears simulation results (results = null), same model observables remain valid
    rerender(<VerificationTab model={{ ...MODEL_A }} results={null} />);
    expect(screen.queryByText(/Verification Summary/i)).toBeNull();
    expect(screen.getByText(/Not verified/i)).toBeTruthy();
    expect((screen.getByLabelText(/Constraint observable/i) as HTMLSelectElement).value).toBe('FreeA');
  });

  it('prunes orphaned constraints and clears stale failure summary when switching to a different model', () => {
    const { rerender } = render(<VerificationTab model={MODEL_A} results={RESULTS_A} />);

    fireEvent.click(screen.getByRole('button', { name: /\+ Add Constraint/i }));
    expect(screen.getByText(/1 failed/i)).toBeTruthy();
    expect(screen.getByText(/Failed at t=0\.0000: FreeA/i)).toBeTruthy();

    // Switch to Model B whose observables are ObsX and ObsXY (no FreeA)
    rerender(<VerificationTab model={MODEL_B} results={null} />);

    expect(screen.queryByText(/Verification Summary/i)).toBeNull();
    expect(screen.queryByText(/Failed at/i)).toBeNull();
    expect(screen.queryByLabelText(/Constraint observable/i)).toBeNull();
    expect(screen.getByText(/No constraints defined/i)).toBeTruthy();
  });
});
