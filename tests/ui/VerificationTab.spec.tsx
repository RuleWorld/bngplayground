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

describe('VerificationTab constraint evaluation correctness', () => {
  it('resolves Initial(X) against the referenced observable X rather than the row observable', () => {
    render(<VerificationTab model={MODEL_A} results={RESULTS_A} />);

    // Add constraint on PhosA (0 -> 80) <= Initial(FreeA) (= 100): must PASS
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Constraint/i }));
    fireEvent.change(screen.getByLabelText(/Constraint observable/i), { target: { value: 'PhosA' } });
    fireEvent.change(screen.getByLabelText(/Constraint operator/i), { target: { value: '<=' } });
    fireEvent.change(screen.getByLabelText(/Constraint value/i), { target: { value: 'Initial(FreeA)' } });

    expect(screen.getByText(/1 passed/i)).toBeTruthy();
    expect(screen.getByText(/0 failed/i)).toBeTruthy();

    // Unknown observable inside Initial(...) must fail with a clear diagnostic
    fireEvent.change(screen.getByLabelText(/Constraint value/i), { target: { value: 'Initial(NoSuchObs)' } });
    expect(screen.getByText(/1 failed/i)).toBeTruthy();
    expect(screen.getByText(/Observable "NoSuchObs" referenced by Initial\(NoSuchObs\) not found/i)).toBeTruthy();
  });

  it('handles cleared tolerance input without turning tolerance into NaN and ignores value when operator is constant', () => {
    const constantResults: SimulationResults = {
      headers: ['time', 'FreeA', 'PhosA'],
      data: [
        { time: 0, FreeA: 100, PhosA: 0 },
        { time: 10, FreeA: 100.2, PhosA: 0 },
      ],
    };
    render(<VerificationTab model={MODEL_A} results={constantResults} />);

    fireEvent.click(screen.getByRole('button', { name: /\+ Add Constraint/i }));
    // Enter invalid value text first, then switch operator to 'constant' (which disables Value input)
    fireEvent.change(screen.getByLabelText(/Constraint value/i), { target: { value: 'not-a-number' } });
    fireEvent.change(screen.getByLabelText(/Constraint operator/i), { target: { value: 'constant' } });
    // Clear tolerance input: must fall back cleanly to default 0.01 (1% of 100 = 1.0 >= 0.2)
    fireEvent.change(screen.getByLabelText(/Constraint tolerance/i), { target: { value: '' } });

    expect(screen.getByText(/1 passed/i)).toBeTruthy();
    expect(screen.getByText(/0 failed/i)).toBeTruthy();
  });

  it('rejects trailing garbage in numeric values and assigns unique IDs to rapid constraints', () => {
    render(<VerificationTab model={MODEL_A} results={RESULTS_A} />);

    fireEvent.click(screen.getByRole('button', { name: /\+ Add Constraint/i }));
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Constraint/i }));

    const valueInputs = screen.getAllByLabelText(/Constraint value/i);
    expect(valueInputs).toHaveLength(2);

    // Edit only the first constraint to invalid trailing garbage ("200abc")
    fireEvent.change(valueInputs[0], { target: { value: '200abc' } });
    expect((valueInputs[1] as HTMLInputElement).value).toBe('100');
    expect(screen.getByText(/Invalid value: "200abc"/i)).toBeTruthy();

    // Removing the first constraint must leave the second intact (proves unique IDs)
    const removeButtons = screen.getAllByRole('button', { name: /Remove constraint/i });
    fireEvent.click(removeButtons[0]);
    expect(screen.getAllByLabelText(/Constraint value/i)).toHaveLength(1);
  });
});
