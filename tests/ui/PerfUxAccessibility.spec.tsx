// @vitest-environment jsdom
import React from 'react';
import { render, fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { HelpSection } from '../../components/HelpSection';
import { SimulationControls } from '../../components/SimulationControls';
import { Button } from '../../components/ui/Button';
import { ContactMapTab } from '../../components/tabs/ContactMapTab';
import { DesignerPanel } from '../../components/DesignerPanel';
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
});
