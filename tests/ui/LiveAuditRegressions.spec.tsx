// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { BNGLModel } from '../../types';

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    analyze: vi.fn(),
    simulate: vi.fn(),
    prepareModel: vi.fn(),
    simulateCached: vi.fn(),
    releaseModel: vi.fn(),
    getModelSource: vi.fn(),
  },
}));

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ['light', vi.fn()] as const,
}));

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value?: string; onChange?: (v: string) => void }) => (
    <textarea
      aria-label="Mock Designer Editor"
      value={value ?? ''}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
}));

import { DesignerPanelContent } from '../../components/DesignerPanelContent';
import {
  ProfileLikelihoodTab,
  validateProfileLikelihoodConfig,
} from '../../components/tabs/ProfileLikelihoodTab';
import {
  ABCSMCTab,
  buildInitialAbcPriors,
  validateAbcSmcConfig,
} from '../../components/tabs/ABCSMCTab';

const AB_MODEL: BNGLModel = {
  name: 'AB',
  parameters: { A0: 100, B0: 100, ka: 0.01, kd: 1 },
  moleculeTypes: [{ name: 'A', components: ['b'] }, { name: 'B', components: ['a'] }],
  species: [{ name: 'A(b)', initialConcentration: 100 }, { name: 'B(a)', initialConcentration: 100 }],
  observables: [
    { type: 'Molecules', name: 'A', pattern: 'A(b)' },
    { type: 'Molecules', name: 'B', pattern: 'B(a)' },
  ],
  reactions: [],
  reactionRules: [],
};

const LR_MODEL: BNGLModel = {
  name: 'LR',
  parameters: { L_tot: 100, R_tot: 100, kp1: 0.01, km1: 0.1 },
  moleculeTypes: [{ name: 'L', components: ['r'] }, { name: 'R', components: ['l'] }],
  species: [{ name: 'L(r)', initialConcentration: 100 }, { name: 'R(l)', initialConcentration: 100 }],
  observables: [
    { type: 'Molecules', name: 'Bound', pattern: 'L(r!1).R(l!1)' },
  ],
  reactions: [],
  reactionRules: [],
};

beforeEach(() => {
  vi.stubGlobal('Worker', class {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DesignerPanelContent non-destructive mount', () => {
  it('does not overwrite existing Code Mode BNGL on mount, and only calls onCodeChange when Sync and Visualize is clicked', async () => {
    const onCodeChange = vi.fn();
    const onParse = vi.fn(async () => AB_MODEL);
    const onSimulate = vi.fn();

    render(
      <DesignerPanelContent
        text="Define A\nDefine B\nA binds B\nStart with 100 of A\nStart with 100 of B"
        onTextChange={vi.fn()}
        onCodeChange={onCodeChange}
        onParse={onParse}
        onSimulate={onSimulate}
      />,
    );

    expect(onCodeChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Sync and Visualize/i }));

    await waitFor(() => {
      expect(onCodeChange).toHaveBeenCalledTimes(1);
      expect(onParse).toHaveBeenCalledTimes(1);
      expect(onSimulate).toHaveBeenCalledWith(AB_MODEL);
    });
  });
});

describe('ProfileLikelihoodTab validation and beginner copy', () => {
  it('validates grid resolution and range factor strictly', () => {
    expect(validateProfileLikelihoodConfig({ nGrid: '15', rangeFactor: '10' }).isValid).toBe(true);

    const invalid = validateProfileLikelihoodConfig({ nGrid: '0', rangeFactor: '-5' });
    expect(invalid.isValid).toBe(false);
    expect(invalid.nGridError).toMatch(/whole number between 5 and 200/i);
    expect(invalid.rangeFactorError).toMatch(/greater than 1/i);

    expect(validateProfileLikelihoodConfig({ nGrid: '10.5', rangeFactor: '1' }).isValid).toBe(false);
    expect(validateProfileLikelihoodConfig({ nGrid: '', rangeFactor: '' }).isValid).toBe(false);
  });

  it('blocks Start Analysis and hides nonsensical range preview when inputs are invalid', () => {
    render(<ProfileLikelihoodTab model={AB_MODEL} bnglText="begin model\nend model" />);

    const gridInput = screen.getByLabelText(/Grid Resolution/i);
    const rangeInput = screen.getByLabelText(/Range Factor/i);

    fireEvent.change(gridInput, { target: { value: '0' } });
    fireEvent.change(rangeInput, { target: { value: '-5' } });

    expect(gridInput.getAttribute('aria-invalid')).toBe('true');
    expect(rangeInput.getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByText(/val\/-5/i)).toBeNull();

    const alerts = screen.getAllByRole('alert');
    expect(alerts.length).toBeGreaterThanOrEqual(2);

    for (const btn of screen.getAllByRole('button', { name: /Start Analysis/i })) {
      expect((btn as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('directs users to Auto-Generate (not Generate Synthetic Data) when data is empty', async () => {
    render(<ProfileLikelihoodTab model={AB_MODEL} bnglText="begin model\nend model" />);

    fireEvent.click(screen.getByRole('button', { name: /^Clear$/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /Start Analysis/i })[0]);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Auto-Generate/i);
    expect(alert.textContent).not.toMatch(/Generate Synthetic Data/i);
  });
});

describe('ABCSMCTab default priors and config validation', () => {
  it('activates fallback priors for models without ka/kd/*0 parameter names', () => {
    const priors = buildInitialAbcPriors(LR_MODEL.parameters);
    const active = Object.entries(priors).filter(([, spec]) => spec.active).map(([name]) => name);
    expect(active).toEqual(['L_tot', 'R_tot']);
  });

  it('rejects invalid particle count, populations, and inverted prior bounds', () => {
    const priors = buildInitialAbcPriors(AB_MODEL.parameters);
    priors.ka = { min: '5', max: '1', active: true };

    const validation = validateAbcSmcConfig({
      nParticles: '0',
      nPopulations: '-2',
      priors,
    });
    expect(validation.isValid).toBe(false);
    expect(validation.nParticlesError).toMatch(/between 10 and 5000/i);
    expect(validation.nPopulationsError).toMatch(/between 1 and 50/i);
    expect(validation.priorErrors.ka).toMatch(/min < max/i);
  });

  it('shows inline validation alerts and disables Start Inference when settings or prior bounds are invalid', () => {
    render(<ABCSMCTab model={AB_MODEL} bnglText="begin model\nend model" />);

    const particlesInput = screen.getByLabelText(/Particle Count/i);
    fireEvent.change(particlesInput, { target: { value: '0' } });

    expect(particlesInput.getAttribute('aria-invalid')).toBe('true');
    const startBtn = screen.getByRole('button', { name: /Start Inference/i }) as HTMLButtonElement;
    expect(startBtn.disabled).toBe(true);
    expect(screen.getAllByRole('alert')[0].textContent).toMatch(/between 10 and 5000/i);

    // Fix particles, then invert ka prior bounds
    fireEvent.change(particlesInput, { target: { value: '100' } });
    const kaMin = screen.getByLabelText('ka min');
    fireEvent.change(kaMin, { target: { value: '10' } });
    expect(startBtn.disabled).toBe(true);
    expect(screen.getAllByRole('alert')[0].textContent).toMatch(/min < max/i);
  });
});
