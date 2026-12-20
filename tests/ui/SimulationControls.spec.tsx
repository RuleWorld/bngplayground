/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import {
  SimulationControls,
  resolveSimulationControlDefaults,
  sanitizeSimulationControlOptions,
  validateSimulationControlOptions,
} from '../../components/SimulationControls';

describe('SimulationControls helpers', () => {
  it('falls back to sane defaults when model phase settings are missing or invalid', () => {
    const model = {
      simulationOptions: { t_end: 100, n_steps: 100 },
      simulationPhases: [{ method: 'ode', t_start: 0, t_end: 0, n_steps: 0 }],
    };

    expect(resolveSimulationControlDefaults(model, 'ode')).toEqual({
      tStart: '0',
      tEnd: '100',
      nSteps: '100',
    });
  });

  it('sanitizes empty or invalid user input before simulation', () => {
    expect(
      sanitizeSimulationControlOptions(
        { tEnd: '', nSteps: '0' },
        { t_end: 100, n_steps: 100 }
      )
    ).toEqual({ t_end: 100, n_steps: 100 });
  });

  it('preserves valid positive user input', () => {
    expect(
      sanitizeSimulationControlOptions(
        { tEnd: '250', nSteps: '400' },
        { t_end: 100, n_steps: 100 }
      )
    ).toEqual({ t_end: 250, n_steps: 400 });
  });

  it('validates T End > 0 and integer Steps >= 1', () => {
    expect(validateSimulationControlOptions({ tEnd: '10.5', nSteps: '100' })).toEqual({
      tEndError: null,
      nStepsError: null,
      isValid: true,
    });
    expect(validateSimulationControlOptions({ tEnd: '-10', nSteps: '50' }).isValid).toBe(false);
    expect(validateSimulationControlOptions({ tEnd: '0', nSteps: '50' }).tEndError).toMatch(/greater than 0/i);
    expect(validateSimulationControlOptions({ tEnd: '10', nSteps: '0' }).nStepsError).toMatch(/at least 1/i);
    expect(validateSimulationControlOptions({ tEnd: '10', nSteps: '2.5' }).nStepsError).toMatch(/whole number/i);
    expect(validateSimulationControlOptions({ tEnd: '', nSteps: '' }).isValid).toBe(false);
  });

  it('blocks Run and reveals inline validation errors instead of silently succeeding on invalid options', () => {
    const onRun = vi.fn();
    render(
      <SimulationControls
        onRun={onRun}
        isSimulating={false}
        modelExists={true}
        simulationMethod="default"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Configure simulation options' }));
    const tEndInput = screen.getByLabelText('T End');
    const stepsInput = screen.getByLabelText('Steps');

    fireEvent.change(tEndInput, { target: { value: '-10' } });
    fireEvent.change(stepsInput, { target: { value: '0' } });

    expect(screen.getByText(/end time greater than 0/i)).toBeInTheDocument();
    expect(screen.getByText(/whole number of steps/i)).toBeInTheDocument();

    // Close popover, then click Run: should reopen popover and NOT invoke onRun
    fireEvent.click(screen.getByRole('button', { name: 'Configure simulation options' }));
    expect(screen.queryByRole('dialog', { name: 'Simulation options' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Run simulation' }));
    expect(onRun).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Simulation options' })).toBeInTheDocument();
    expect(screen.getByText(/end time greater than 0/i)).toBeInTheDocument();
  });

  it('hydrates and retains saved project controls across model reparse without resetting to 100/100', () => {
    const onRun = vi.fn();
    const onControlsChange = vi.fn();
    const ligonModel = {
      simulationPhases: [{ method: 'nf', t_end: 108000, n_steps: 300, suffix: 'nf' }],
    };

    const { rerender } = render(
      <SimulationControls
        onRun={onRun}
        isSimulating={false}
        modelExists={true}
        model={null}
        savedControls={{ method: 'nf', tEnd: '108000', nSteps: '300' }}
        controlsScopeKey="ws1:Ligon_2014.bngl"
        onControlsChange={onControlsChange}
        hasProjectPersistence={true}
      />,
    );

    // Re-render when reopened file finishes parsing asynchronously
    rerender(
      <SimulationControls
        onRun={onRun}
        isSimulating={false}
        modelExists={true}
        model={ligonModel}
        savedControls={{ method: 'nf', tEnd: '108000', nSteps: '300' }}
        controlsScopeKey="ws1:Ligon_2014.bngl"
        onControlsChange={onControlsChange}
        hasProjectPersistence={true}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Run simulation' }));
    expect(onRun).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'nf',
        t_end: 108000,
        n_steps: 300,
      }),
    );

    // Switching to another file with no saved controls resets cleanly to Auto + model defaults
    rerender(
      <SimulationControls
        onRun={onRun}
        isSimulating={false}
        modelExists={true}
        model={{ simulationPhases: [{ method: 'ode', t_end: 50, n_steps: 25 }] }}
        savedControls={null}
        controlsScopeKey="ws1:other.bngl"
        onControlsChange={onControlsChange}
        hasProjectPersistence={true}
      />,
    );

    onRun.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Run simulation' }));
    expect(onRun).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'default',
        t_end: 50,
        n_steps: 25,
      }),
    );
  });
});