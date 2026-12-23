// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, fireEvent, screen, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { HelpSection } from '../../components/HelpSection';
import { Modal } from '../../components/ui/Modal';
import { SimulationModal } from '../../components/SimulationModal';
import { SimulationControls } from '../../components/SimulationControls';
import { Button } from '../../components/ui/Button';
import { ContactMapTab } from '../../components/tabs/ContactMapTab';
import { DesignerPanel } from '../../components/DesignerPanel';
import { AboutModal } from '../../components/AboutModal';
import { ShareButton } from '../../components/ShareButton';
import { ParameterEstimationTab } from '../../components/tabs/ParameterEstimationTab';
import { JupyterExportTab } from '../../components/tabs/JupyterExportTab';
import { ProfileLikelihoodTab } from '../../components/tabs/ProfileLikelihoodTab';
import { VisualizationPanel } from '../../components/VisualizationPanel';
import { EditorPanel } from '../../components/EditorPanel';
import { Dropdown, DropdownItem } from '../../components/ui/Dropdown';
import { ResultsExportControl } from '../../components/ResultsExportDialog';
import { CheatsheetModal } from '../../components/CheatsheetModal';
import { ParameterPanel } from '../../components/ParameterPanel';
import { RuleChangeBadges } from '../../components/RuleChangeBadges';
import { BifurcationTab } from '../../components/tabs/BifurcationTab';
import { TemporalAnalysisTab } from '../../components/tabs/TemporalAnalysisTab';
import { SobolSensitivityTab } from '../../components/tabs/SobolSensitivityTab';
import { ABCSMCTab } from '../../components/tabs/ABCSMCTab';
import { PKPDTab } from '../../components/tabs/PKPDTab';
import type { BNGLModel } from '../../types';

vi.mock('../../components/ContactMapViewer', () => ({
  ContactMapViewer: () => <div data-testid="contact-map-viewer-stub" />,
}));

vi.mock('@monaco-editor/react', () => ({
  default: ({ theme }: { theme?: string }) => (
    <div data-testid="monaco-editor-stub" data-theme={theme ?? ''} />
  ),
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

  it('gives ShareButton dialog an h2 heading and closes on Escape', async () => {
    render(<ShareButton code="begin model\nend model" />);
    fireEvent.click(screen.getByRole('button', { name: /Share/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Share Model' });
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

  it('keeps VisualizationPanel role="tablist" strictly containing role="tab" children with AA active contrast', () => {
    render(
      <VisualizationPanel
        model={sampleModel}
        results={null}
        onSimulate={vi.fn()}
        isSimulating={false}
        onCancelSimulation={vi.fn()}
      />,
    );
    const tablist = screen.getByRole('tablist', { name: 'Tabs' });
    expect(tablist.querySelector('button[aria-haspopup]')).toBeNull();
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs.length).toBeGreaterThanOrEqual(2);
    expect(tabs[0].className).toContain('text-teal-700');
    expect(tabs[0].className).not.toContain('text-teal-600');
    expect(screen.getByRole('button', { name: 'Analysis options' })).toBeTruthy();
  });

  it('aligns EditorPanel Hide button accessible name with visible text and uses AA badge contrast', () => {
    render(
      <EditorPanel
        code="begin model\nend model"
        onCodeChange={vi.fn()}
        onParse={vi.fn(async () => sampleModel)}
        onSimulate={vi.fn()}
        isSimulating={false}
        modelExists={true}
        model={sampleModel}
        validationWarnings={[]}
        editorMarkers={[]}
        loadedModelName="AB"
        onCollapse={vi.fn()}
      />,
    );
    const hideBtn = screen.getByRole('button', { name: 'Hide editor panel' });
    const visibleText = (hideBtn.textContent || '').replace(/⟨/g, '').trim().toLowerCase();
    expect(visibleText).toBe('hide');
    expect((hideBtn.getAttribute('aria-label') || '').toLowerCase()).toContain(visibleText);
    const readyBadge = screen.getByText('Ready');
    expect(readyBadge.className).toContain('text-emerald-700');
    const modelBadge = screen.getByText('AB');
    expect(modelBadge.className).toContain('text-slate-700');
  });

  it('wraps portaled Dropdown menu in a region landmark to avoid axe region violations', () => {
    render(
      <Dropdown trigger={<button type="button">Open Menu</button>}>
        <DropdownItem>Item 1</DropdownItem>
      </Dropdown>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open Menu' }));
    const region = screen.getByRole('region', { name: 'Dropdown menu' });
    expect(within(region).getByRole('menu')).toBeTruthy();
  });

  it('uses WCAG AA contrast for SimulationControls method buttons and Reset link', () => {
    render(
      <SimulationControls
        onRun={vi.fn()}
        isSimulating={false}
        modelExists={true}
        model={sampleModel}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Configure simulation options' }));
    const odeBtn = screen.getByRole('button', { name: 'Select ODE method' });
    expect(odeBtn.className).toContain('text-slate-600');
    expect(odeBtn.className).not.toContain('text-slate-500');
    const resetBtn = screen.getByRole('button', { name: 'Reset' });
    expect(resetBtn.className).toContain('text-teal-700');
    expect(resetBtn.className).not.toContain('text-teal-600');
  });

  it('defers ResultsExportControl descriptor creation until Export is clicked', async () => {
    const getDescriptor = vi.fn(async () => ({
      analysisType: 'Time Courses',
      currentView: { description: 'Filtered observables', artifacts: [] },
      fullResult: { description: 'Full simulation', artifacts: [] },
    }));
    render(<ResultsExportControl getDescriptor={getDescriptor} analysisType="Time Courses" />);
    expect(getDescriptor).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Export Time Courses' }));
    expect(getDescriptor).toHaveBeenCalledTimes(1);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Export Time Courses');
  });

  it('closes CheatsheetModal on Escape, makes body keyboard-scrollable, and uses AA heading contrast', () => {
    const onClose = vi.fn();
    render(<CheatsheetModal isOpen={true} onClose={onClose} />);
    const scrollRegion = screen.getByRole('region', { name: 'Rule syntax cheatsheet' });
    expect(scrollRegion.getAttribute('tabindex')).toBe('0');
    const bindingHeading = screen.getByRole('heading', { name: /Binding/i });
    expect(bindingHeading.className).toContain('text-green-700');
    expect(bindingHeading.className).not.toContain('text-green-600');
    const activationHeading = screen.getByRole('heading', { name: /Activation & Inhibition/i });
    expect(activationHeading.className).toContain('text-amber-800');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('uses WCAG AA contrast on ParameterPanel slider tick labels and dark-mode RuleChangeBadges', () => {
    const { container } = render(
      <ParameterPanel
        code={`begin model\nbegin parameters\n  k1 100\nend parameters\nend model`}
        onCodeChange={vi.fn()}
      />,
    );
    const initialTick = screen.getByText('100 (Initial)');
    expect(initialTick.parentElement?.className).toContain('text-slate-600');
    expect(initialTick.parentElement?.className).not.toContain('text-slate-400');

    const { container: badgeContainer } = render(
      <RuleChangeBadges
        summary={{
          ruleId: 'r1',
          ruleName: 'r1',
          kind: 'pure_binding',
          reversibility: 'reversible',
          complexChange: 'assoc_rev',
          bondChanges: [],
          stateChanges: [],
          synthDegChanges: [],
        }}
      />,
    );
    const revBadge = within(badgeContainer).getByText('↔ reversible');
    expect(revBadge.className).toContain('dark:bg-slate-800');
    expect(container).toBeTruthy();
  });

  it('uses WCAG AA contrast in light and dark modes across Bifurcation, Temporal, Sobol, ABC-SMC, and PKPD tabs', () => {
    const bif = render(
      <BifurcationTab
        model={sampleModel}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
      />,
    );
    const bifEmpty = within(bif.container).getByText(/Select a continuation parameter/i);
    expect(bifEmpty.className).toContain('text-slate-600');
    expect(bifEmpty.className).not.toContain('text-slate-400');

    const temp = render(
      <TemporalAnalysisTab
        model={sampleModel}
        results={null}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
      />,
    );
    const tempEmpty = within(temp.container).getByText(/Run an SSA simulation with firing log/i);
    expect(tempEmpty.className).toContain('text-slate-600');
    expect(tempEmpty.className).not.toContain('text-slate-400');

    const sobol = render(<SobolSensitivityTab model={sampleModel} />);
    const sobolVal = within(sobol.container).getByText('0.1');
    expect(sobolVal.className).toContain('dark:text-slate-300');
    expect(sobol.container.innerHTML).toContain('dark:bg-amber-950/30');

    const abc = render(<ABCSMCTab model={sampleModel} />);
    const abcCur = within(abc.container).getByText('cur: 0.1');
    expect(abcCur.className).toContain('dark:text-slate-300');
    expect(abc.container.innerHTML).toContain('dark:bg-indigo-950/30');

    const pkpd = render(
      <PKPDTab
        model={sampleModel}
        results={null}
        onSimulate={vi.fn()}
        onCodeChange={vi.fn()}
        isSimulating={false}
      />,
    );
    const minLabel = within(pkpd.container).getByText('Min:');
    expect(minLabel.className).toContain('text-slate-600');
    expect(minLabel.className).toContain('dark:text-slate-300');
  });

  it('captures trigger focus before moving focus into Modal, traps Tab, and restores trigger focus on Escape', () => {
    const Harness: React.FC = () => {
      const [open, setOpen] = React.useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Open Test Modal
          </button>
          <Modal isOpen={open} onClose={() => setOpen(false)} title="Test Dialog">
            <button type="button">Action One</button>
            <button type="button">Action Two</button>
          </Modal>
        </div>
      );
    };

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open Test Modal' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Tabbing from last focusable wraps back to first focusable inside dialog
    const actionTwo = within(dialog).getByRole('button', { name: 'Action Two' });
    const closeBtn = within(dialog).getByRole('button', { name: 'Close modal' });
    actionTwo.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Pressing Escape closes modal and restores focus to trigger
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('moves focus into ShareModal, traps Tab, and restores trigger focus on Escape', async () => {
    const { container } = render(<ShareButton code="begin model\nend model" modelName="Demo" />);
    const trigger = within(container).getByRole('button', { name: /Share/i });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);

    const textarea = within(dialog).getByLabelText('Embed Code');
    const closeBtn = within(dialog).getByRole('button', { name: 'Close share modal' });
    textarea.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('moves focus into CheatsheetModal, traps Tab, and restores trigger focus on Escape', () => {
    const Harness: React.FC = () => {
      const [open, setOpen] = React.useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Open Cheatsheet
          </button>
          <CheatsheetModal isOpen={open} onClose={() => setOpen(false)} />
        </div>
      );
    };

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open Cheatsheet' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);

    const doneBtn = within(dialog).getByRole('button', { name: 'Close' });
    const closeBtn = within(dialog).getByRole('button', { name: 'Close cheatsheet' });
    doneBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('uses AA contrast theme/labels in DesignerPanel and traps focus in INDRA Guide modal', async () => {
    const { container } = render(
      <DesignerPanel
        text="Define A"
        onTextChange={vi.fn()}
        onCodeChange={vi.fn()}
        onParse={vi.fn().mockResolvedValue(null)}
        onSimulate={vi.fn()}
      />,
    );

    const monacoStub = await within(container).findByTestId('monaco-editor-stub');
    expect(monacoStub.getAttribute('data-theme')).toBe('bngl-designer-dark');

    // Switch to INDRA NLP tab and verify Generated BNGL line count contrast + INDRA Guide focus trap
    const indraTab = within(container).getByRole('tab', { name: 'INDRA NLP' });
    fireEvent.click(indraTab);

    const lineCount = within(container).getByText('No code generated');
    expect(lineCount.className).toContain('text-slate-600');
    expect(lineCount.className).not.toContain('text-slate-400');

    const guideTrigger = within(container).getByRole('button', { name: 'INDRA Guide' });
    guideTrigger.focus();
    fireEvent.click(guideTrigger);

    const guideDialog = screen.getByRole('dialog', { name: 'INDRA Guide' });
    expect(guideDialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'INDRA Guide' })).toBeNull();
    expect(document.activeElement).toBe(guideTrigger);
  });

  it('moves focus into SimulationControls options dialog, traps Tab, and restores trigger focus on Escape', () => {
    render(
      <SimulationControls
        onRun={vi.fn()}
        isSimulating={false}
        modelExists={true}
        model={sampleModel}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Configure simulation options' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Simulation options' });
    expect(dialog.contains(document.activeElement)).toBe(true);

    const resetBtn = within(dialog).getByRole('button', { name: 'Reset' });
    const firstMethodBtn = within(dialog).getByRole('button', { name: 'Select Auto method' });
    resetBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(firstMethodBtn);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Simulation options' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('supports ARIA menu keyboard navigation and Escape focus restoration in Dropdown', () => {
    render(
      <Dropdown trigger={<button type="button">Actions</button>}>
        <DropdownItem>First item</DropdownItem>
        <DropdownItem disabled>Disabled item</DropdownItem>
        <DropdownItem>Last item</DropdownItem>
      </Dropdown>,
    );

    const trigger = screen.getByRole('button', { name: 'Actions' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });

    const firstItem = screen.getByRole('menuitem', { name: 'First item' });
    const lastItem = screen.getByRole('menuitem', { name: 'Last item' });
    expect(document.activeElement).toBe(firstItem);

    // ArrowDown skips disabled item and moves to Last item
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(lastItem);

    // ArrowDown wraps back to First item
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(firstItem);

    // End jumps to Last item, Home jumps to First item
    fireEvent.keyDown(document, { key: 'End' });
    expect(document.activeElement).toBe(lastItem);
    fireEvent.keyDown(document, { key: 'Home' });
    expect(document.activeElement).toBe(firstItem);

    // Escape closes menu and restores focus to trigger
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('safely transitions SimulationModal from closed to open, traps focus, uses h2, and cancels on Escape', () => {
    const onCancel = vi.fn();
    const { rerender } = render(
      <div>
        <button type="button">Run Trigger</button>
        <SimulationModal
          isGenerating={false}
          progressMessage=""
          onCancel={onCancel}
          model={sampleModel}
        />
      </div>,
    );

    const trigger = screen.getByRole('button', { name: 'Run Trigger' });
    trigger.focus();

    // Toggling false -> true must not violate React Rules of Hooks
    rerender(
      <div>
        <button type="button">Run Trigger</button>
        <SimulationModal
          isGenerating={true}
          progressMessage="Generating..."
          onCancel={onCancel}
          speciesCount={12}
          reactionCount={24}
          iteration={3}
          model={sampleModel}
        />
      </div>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('h2')?.textContent?.trim()).toBe('Generating Network...');
    expect(dialog.querySelector('h3')).toBeNull();

    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel simulation' });
    expect(document.activeElement).toBe(cancelBtn);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('gives Model Explorer umap.html semantic header/main landmarks, h1 heading, ARIA controls, and button Enter guard', () => {
    const html = readFileSync(resolve(process.cwd(), 'public/umap.html'), 'utf8');
    expect(html).toContain('<header class="header">');
    expect(html).toContain('<h1 class="title">');
    expect(html).toContain('<main class="viz">');
    expect(html).toContain('aria-label="Search models"');
    expect(html).toContain('id="btn-2d" type="button" class="btn active" aria-pressed="true"');
    expect(html).toContain('id="btn-3d" type="button" class="btn" aria-pressed="false"');
    expect(html).toContain("tag === 'BUTTON'");
  });
});
