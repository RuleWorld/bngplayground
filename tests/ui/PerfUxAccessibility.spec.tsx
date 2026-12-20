// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, fireEvent, screen, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { HelpSection } from '../../components/HelpSection';
import { SimulationControls } from '../../components/SimulationControls';
import { Button } from '../../components/ui/Button';
import { ContactMapTab } from '../../components/tabs/ContactMapTab';
import { DesignerPanel } from '../../components/DesignerPanel';
import { AboutModal } from '../../components/AboutModal';
import { ShareButton } from '../../components/ShareButton';
import { ParameterEstimationTab } from '../../components/tabs/ParameterEstimationTab';
import { JupyterExportTab } from '../../components/tabs/JupyterExportTab';
import { ProfileLikelihoodTab } from '../../components/tabs/ProfileLikelihoodTab';
import type { BNGLModel } from '../../types';

vi.mock('../../components/ContactMapViewer', () => ({
  ContactMapViewer: () => <div data-testid="contact-map-viewer-stub" />,
}));

vi.mock('@monaco-editor/react', () => ({
  default: () => <div data-testid="monaco-editor-stub" />,
}));

const sampleModel: BNGLModel = {
  name: 'test_a11y_model',
  parameters: { k1: 0.1 },
  moleculeTypes: [{ name: 'A', components: ['b'] }, { name: 'B', components: ['a'] }],
  species: [
    { name: 'A(b)', initialConcentration: 100 },
    { name: 'B(a)', initialConcentration: 100 },
  ],
  observables: [{ type: 'Molecules', name: 'AB', pattern: 'A(b!1).B(a!1)' }],
  reactions: [],
  reactionRules: [
    {
      name: 'Bind',
      reactants: ['A(b)', 'B(a)'],
      products: ['A(b!1).B(a!1)'],
      rate: 'k1',
      isBidirectional: false,
    },
  ],
  simulationPhases: [{ method: 'ode', t_end: 10, n_steps: 20 }],
};

describe('UI accessibility regressions (WCAG 2.1 AA)', () => {
  it('includes visible button text in HelpSection accessible name (WCAG 2.5.3)', () => {
    render(<HelpSection title="Time Courses" description="Plot observable dynamics over time." />);
    const toggle = screen.getByRole('button');
    const ariaLabel = (toggle.getAttribute('aria-label') || '').toLowerCase();
    const visibleText = (toggle.textContent || '').trim().toLowerCase();
    expect(visibleText).toBe('about time courses');
    expect(ariaLabel).toContain(visibleText);
  });

  it('keeps Configure simulation options accessible name aligned with visible text and dialog heading order', () => {
    render(
      <SimulationControls
        onRun={vi.fn()}
        isSimulating={false}
        modelExists={true}
        model={sampleModel}
      />,
    );

    const optionsBtn = screen.getByRole('button', { name: 'Configure simulation options' });
    const visibleText = (optionsBtn.textContent || '').trim().toLowerCase();
    expect(visibleText.length).toBeGreaterThan(0);
    expect('configure simulation options').toContain(visibleText);

    fireEvent.click(optionsBtn);
    const dialog = screen.getByRole('dialog', { name: 'Simulation options' });
    const heading = dialog.querySelector('h2');
    expect(heading?.textContent?.trim()).toBe('Simulation Options');
    expect(dialog.querySelector('h4')).toBeNull();
  });

  it('uses WCAG AA compliant primary button hover shade', () => {
    const { container } = render(<Button variant="primary">Run</Button>);
    const btn = container.querySelector('button');
    expect(btn?.className).toContain('hover:bg-primary-700');
    expect(btn?.className).not.toContain('hover:bg-primary-600');
  });

  it('associates an accessible label with the Contact Map rule overlay select', () => {
    render(<ContactMapTab model={sampleModel} />);
    const select = screen.getByLabelText('Rule Overlay');
    expect(select.tagName).toBe('SELECT');
    expect(select.getAttribute('id')).toBe('contact-map-rule-overlay');
  });

  it('makes the DesignerPanel scrollable Logic Parser region keyboard focusable', async () => {
    render(
      <DesignerPanel
        text="A binds B at rate 0.1"
        onTextChange={vi.fn()}
        onCodeChange={vi.fn()}
        onParse={vi.fn(async () => null)}
        onSimulate={vi.fn()}
      />,
    );
    const region = await screen.findByRole('region', { name: 'Logic parser output' });
    expect(region.getAttribute('tabindex')).toBe('0');
  });

  it('aligns AboutModal link accessible name with visible text and uses AA teal contrast', () => {
    render(<AboutModal isOpen={true} onClose={vi.fn()} />);
    const link = screen.getByRole('link', { name: /BioNetGen software/i });
    const visibleText = (link.textContent || '').trim().toLowerCase();
    const ariaLabel = (link.getAttribute('aria-label') || '').toLowerCase();
    expect(ariaLabel).toContain(visibleText);
    expect(link.className).toContain('text-teal-700');
  });

  it('gives ShareButton dialog an h2 heading and closes on Escape', () => {
    render(<ShareButton code="begin model\nend model" />);
    fireEvent.click(screen.getByRole('button', { name: /Share/i }));
    const dialog = screen.getByRole('dialog', { name: 'Share Model' });
    expect(dialog.querySelector('h2')?.textContent?.trim()).toBe('Share Model');
    expect(dialog.querySelector('h3')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('labels the ParameterEstimationTab algorithm select and only offers supported optimizers', () => {
    render(<ParameterEstimationTab model={sampleModel} />);
    const algorithms = screen.getByRole('combobox', { name: 'Algorithm' });
    expect(algorithms.tagName).toBe('SELECT');
    expect(within(algorithms).getAllByRole('option').map(option => option.getAttribute('value')))
      .toEqual(['nelder-mead', 'de']);
    expect(screen.queryByLabelText(/Regularization/i)).toBeNull();
  });

  it('maintains heading order and AA primary button contrast in JupyterExportTab', () => {
    const { container } = render(<JupyterExportTab model={sampleModel} />);
    expect(container.querySelector('h2')).not.toBeNull();
    expect(container.querySelectorAll('h3').length).toBe(4);
    expect(container.querySelector('h4')).toBeNull();
    const exportBtn = within(container).getByRole('button', { name: /Download Analysis Notebook/i });
    expect(exportBtn.className).toContain('bg-orange-700');
  });

  it('uses WCAG AA teal-700 contrast for ProfileLikelihoodTab Start Analysis button', () => {
    const { container } = render(<ProfileLikelihoodTab model={sampleModel} />);
    const startButtons = within(container).getAllByRole('button', { name: /Start Analysis/i });
    expect(startButtons.some((btn) => btn.className.includes('bg-teal-700'))).toBe(true);
    for (const btn of startButtons) {
      expect(btn.className).not.toContain('bg-teal-600');
    }
  });

  it('keeps Model Explorer umap.html legend keyboard focusable and muted text WCAG AA', () => {
    const html = readFileSync(resolve(process.cwd(), 'public/umap.html'), 'utf8');
    expect(html).toContain('id="legend" class="legend" style="display: none;" tabindex="0" role="region"');
    expect(html).toContain('--text-muted: #94a3b8;');
  });
});
