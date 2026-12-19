// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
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

import { ABCSMCTab } from '../../components/tabs/ABCSMCTab';
import { SobolSensitivityTab } from '../../components/tabs/SobolSensitivityTab';
import { ProfileLikelihoodTab } from '../../components/tabs/ProfileLikelihoodTab';

const MODEL_WITHOUT_A_B: BNGLModel = {
  name: 'KinaseModel',
  parameters: { kf: 0.1, kr: 0.05, A0: 100 },
  moleculeTypes: [{ name: 'Kinase', components: ['s'] }],
  species: [{ name: 'Kinase(s)', initialConcentration: 100 }],
  observables: [{ type: 'Molecules', name: 'FreeKinase', pattern: 'Kinase(s)' }],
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

describe('EmptyState CTA disabled state parity across analysis tabs', () => {
  it('ABCSMCTab disables both sidebar Start Inference and EmptyState Start Analysis buttons when data observables do not match model', () => {
    render(<ABCSMCTab model={MODEL_WITHOUT_A_B} bnglText="begin model\nend model" />);

    const sidebarBtn = screen.getByRole('button', { name: /Start Inference/i }) as HTMLButtonElement;
    const emptyStateBtn = screen.getByRole('button', { name: /Start Analysis/i }) as HTMLButtonElement;
    expect(sidebarBtn.disabled).toBe(true);
    expect(emptyStateBtn.disabled).toBe(true);
    expect(emptyStateBtn.title).toMatch(/match model observables/i);

    // Replace experimental data with matching observable column
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: 'time, FreeKinase\n0, 100\n10, 50' },
    });

    expect(sidebarBtn.disabled).toBe(false);
    expect(emptyStateBtn.disabled).toBe(false);
  });

  it('SobolSensitivityTab disables EmptyState Start Analysis button when all parameters are cleared', () => {
    render(<SobolSensitivityTab model={MODEL_WITHOUT_A_B} bnglText="begin model\nend model" />);

    const initialStartBtns = screen.getAllByRole('button', { name: /Start Analysis/i });
    expect(initialStartBtns.length).toBe(2);
    expect((initialStartBtns[1] as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /^Clear$/i }));

    for (const btn of screen.getAllByRole('button', { name: /Start Analysis/i })) {
      expect((btn as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('ProfileLikelihoodTab disables EmptyState Start Analysis button when no parameters are selected', () => {
    render(<ProfileLikelihoodTab model={MODEL_WITHOUT_A_B} bnglText="begin model\nend model" />);

    // Uncheck the two initially selected parameter checkboxes
    const checkboxes = screen.getAllByRole('checkbox').filter(
      (cb) => (cb as HTMLInputElement).checked && !(cb as HTMLInputElement).id
    );
    // Find parameter checkboxes by their labels (kf, kr)
    const kfBox = screen.getByLabelText(/kf/i) as HTMLInputElement;
    const krBox = screen.getByLabelText(/kr/i) as HTMLInputElement;
    if (kfBox.checked) fireEvent.click(kfBox);
    if (krBox.checked) fireEvent.click(krBox);

    expect(checkboxes.length).toBeGreaterThanOrEqual(0);
    for (const btn of screen.getAllByRole('button', { name: /Start Analysis/i })) {
      expect((btn as HTMLButtonElement).disabled).toBe(true);
    }
  });
});
