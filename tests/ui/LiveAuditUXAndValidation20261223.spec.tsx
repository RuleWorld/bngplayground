// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { BNGLModel, SimulationOptions, SimulationResults } from '../../types';
import {
  VerificationTab,
  operatorUsesTolerance,
  validateVerificationConstraint,
} from '../../components/tabs/VerificationTab';
import {
  SteadyStateTab,
  assessSteadyStateConvergence,
} from '../../components/tabs/SteadyStateTab';
import {
  ExampleGalleryModal,
  formatExampleVariantLabel,
} from '../../components/ExampleGalleryModal';
import { BioModelsSearch } from '../../components/BioModelsSearch';
import {
  FileNavigator,
  validateWorkspaceEntryName,
} from '../../components/workspace/FileNavigator';
import type { WorkspaceSnapshot } from '../../services/workspace/workspaceManager';

vi.mock('../../services/modelCatalog', () => ({
  loadModelCatalog: vi.fn(),
}));

vi.mock('../../services/modelLoader', () => ({
  getManifestDebugInfo: vi.fn(() => ({ candidates: [], resolved: null })),
  loadModelCode: vi.fn(async (id: string) => `begin model\n# ${id}\nend model`),
}));

vi.mock('../../components/SemanticSearchInput', () => ({
  SemanticSearchInput: () => <div data-testid="mock-semantic-search" />,
}));

import { loadModelCatalog } from '../../services/modelCatalog';

const BASE_MODEL: BNGLModel = {
  name: 'AB',
  parameters: { ka: 0.01, kd: 1 },
  moleculeTypes: [],
  species: [],
  observables: [
    { type: 'Molecules', name: 'A', pattern: 'A(b)' },
    { type: 'Molecules', name: 'B', pattern: 'B(a)' },
    { type: 'Molecules', name: 'C', pattern: 'A(b!1).B(a!1)' },
  ],
  reactions: [],
  reactionRules: [],
};

const REGULAR_RESULTS: SimulationResults = {
  headers: ['time', 'A', 'B', 'C'],
  data: [
    { time: 0, A: 100, B: 100, C: 0 },
    { time: 5, A: 40, B: 40, C: 60 },
    { time: 10, A: 20, B: 20, C: 80 },
  ],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('VerificationTab inline validation & beginner guidance', () => {
  it('validates target values and tolerance strictly per operator', () => {
    expect(operatorUsesTolerance('<')).toBe(false);
    expect(operatorUsesTolerance('<=')).toBe(false);
    expect(operatorUsesTolerance('>')).toBe(false);
    expect(operatorUsesTolerance('>=')).toBe(false);
    expect(operatorUsesTolerance('==')).toBe(true);
    expect(operatorUsesTolerance('constant')).toBe(true);

    expect(
      validateVerificationConstraint({ operator: '<', value: '   ', tolerance: -50 }, ['A']),
    ).toEqual({
      valueError: 'Enter a target number (e.g. 100) or Initial(ObservableName).',
      toleranceError: null,
    });

    expect(
      validateVerificationConstraint({ operator: '==', value: '10', tolerance: -0.5 }, ['A']),
    ).toEqual({
      valueError: null,
      toleranceError: 'Tolerance must be a non-negative number (e.g. 0.01).',
    });

    expect(
      validateVerificationConstraint({ operator: 'constant', value: 'ignored', tolerance: 0.01 }, ['A']),
    ).toEqual({
      valueError: null,
      toleranceError: null,
    });
  });

  it('disables tolerance for strict inequalities, flags invalid inputs with role="alert", and guides beginners before simulation', () => {
    const { rerender } = render(<VerificationTab model={BASE_MODEL} results={null} />);

    fireEvent.click(screen.getByRole('button', { name: /\+ Add Constraint/i }));
    expect(screen.getByText(/Run a simulation first to verify constraints\./i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Run Verification/i })).toBeDisabled();

    // Tolerance is disabled for default '<' operator
    const tolInput = screen.getByLabelText(/Constraint tolerance/i) as HTMLInputElement;
    expect(tolInput).toBeDisabled();

    // Switch to results present and test invalid value & negative tolerance on '=='
    rerender(<VerificationTab model={BASE_MODEL} results={REGULAR_RESULTS} />);
    const valInput = screen.getByLabelText(/Constraint value/i) as HTMLInputElement;
    fireEvent.change(valInput, { target: { value: '   ' } });
    expect(valInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(/Fix invalid constraint inputs/i);
    expect(screen.getByRole('button', { name: /Run Verification/i })).toBeDisabled();

    // Fix value, switch to '==', enter negative tolerance -> tolerance flagged & Run Verification disabled
    fireEvent.change(valInput, { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText(/Constraint operator/i), { target: { value: '==' } });
    expect(tolInput).not.toBeDisabled();
    fireEvent.change(tolInput, { target: { value: '-5' } });
    expect(tolInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(/Tolerance must be a non-negative number/i);
    expect(screen.getByRole('button', { name: /Run Verification/i })).toBeDisabled();
  });
});

describe('SteadyStateTab convergence status & clarity', () => {
  it('distinguishes regular simulation endpoints from settled and unsettled steady-state runs', () => {
    const regularAssessment = assessSteadyStateConvergence(REGULAR_RESULTS, {
      method: 'ode',
      t_end: 10,
      n_steps: 2,
    });
    expect(regularAssessment?.fromSteadyStateRun).toBe(false);
    expect(regularAssessment?.settled).toBe(false);
    expect(regularAssessment?.summary).toMatch(/regular simulation/i);

    const settledOptions: SimulationOptions = {
      method: 'ode',
      t_end: 2000,
      n_steps: 800,
      steadyState: true,
      steadyStateTolerance: 1e-6,
    };
    const settledResults: SimulationResults = {
      headers: ['time', 'A', 'C'],
      data: [
        { time: 0, A: 100, C: 0 },
        { time: 50, A: 20, C: 80 },
        { time: 52, A: 20, C: 80 },
      ],
    };
    const settledAssessment = assessSteadyStateConvergence(settledResults, settledOptions);
    expect(settledAssessment?.fromSteadyStateRun).toBe(true);
    expect(settledAssessment?.settled).toBe(true);
    expect(settledAssessment?.summary).toMatch(/Numerical steady state reached/i);

    const oscillatingResults: SimulationResults = {
      headers: ['time', 'A', 'C'],
      data: [
        { time: 1995, A: 10, C: 90 },
        { time: 1997.5, A: 90, C: 10 },
        { time: 2000, A: 15, C: 85 },
      ],
    };
    const oscAssessment = assessSteadyStateConvergence(oscillatingResults, settledOptions);
    expect(oscAssessment?.fromSteadyStateRun).toBe(true);
    expect(oscAssessment?.settled).toBe(false);
    expect(oscAssessment?.summary).toMatch(/Did not reach steady state/i);
  });

  it('shows non-steady-state banner, observable count wording, and NFsim caveat', () => {
    const nfModel: BNGLModel = {
      ...BASE_MODEL,
      simulationPhases: [{ method: 'nf', t_end: 100, n_steps: 100 }],
    };

    render(
      <SteadyStateTab
        model={nfModel}
        results={REGULAR_RESULTS}
        onSimulate={vi.fn()}
        onCancelSimulation={vi.fn()}
        isSimulating={false}
        simulationOptions={{ method: 'ode', t_end: 10, n_steps: 2 }}
      />,
    );

    expect(screen.getByText(/network-free \(NFsim\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Latest Simulation Endpoint/i)).toBeInTheDocument();
    expect(screen.getByText(/Showing the final point from your regular simulation/i)).toBeInTheDocument();
    expect(screen.getByText(/Showing 3 observables, sorted by abundance\./i)).toBeInTheDocument();
  });
});

describe('ExampleGalleryModal & BioModelsSearch UX fixes', () => {
  it('formats distinguishing variant labels for duplicate Author Year titles and supports card-click loading + keyword clear', async () => {
    expect(
      formatExampleVariantLabel({ id: 'RAFi_ground', name: 'Mitra 2019', path: 'Published/Mitra2019/RAFi_ground.bngl' }),
    ).toBe('RAFi ground');

    const onSelect = vi.fn();
    vi.mocked(loadModelCatalog).mockResolvedValue({
      examples: [
        {
          id: 'RAFi',
          name: 'Mitra 2019',
          description: 'RAF inhibitor model',
          path: 'Published/Mitra2019/RAFi.bngl',
          tags: ['cancer'],
          category: 'published-models',
          visible: true,
          bng2Compatible: true,
        },
        {
          id: 'receptor_nf',
          name: 'Mitra 2019',
          description: 'Receptor NFsim model',
          path: 'Published/Mitra2019/receptor_nf.bngl',
          tags: ['nfsim'],
          category: 'published-models',
          visible: true,
          bng2Compatible: true,
        },
      ],
      visibleExamples: [],
      categories: [
        {
          id: 'published-models',
          name: 'Published Models',
          description: 'Published models',
          models: [
            {
              id: 'RAFi',
              name: 'Mitra 2019',
              description: 'RAF inhibitor model',
              path: 'Published/Mitra2019/RAFi.bngl',
              tags: ['cancer'],
              category: 'published-models',
              visible: true,
              bng2Compatible: true,
            },
            {
              id: 'receptor_nf',
              name: 'Mitra 2019',
              description: 'Receptor NFsim model',
              path: 'Published/Mitra2019/receptor_nf.bngl',
              tags: ['nfsim'],
              category: 'published-models',
              visible: true,
              bng2Compatible: true,
            },
          ],
        },
      ],
      defaultModelId: 'RAFi',
    });

    render(<ExampleGalleryModal isOpen={true} onClose={vi.fn()} onSelect={onSelect} />);

    // Variant badges appear for duplicate "Mitra 2019" titles
    expect(await screen.findByText('RAFi')).toBeInTheDocument();
    expect(screen.getByText('receptor nf')).toBeInTheDocument();

    // Keyword filter with 0 matches shows Clear filter button that restores cards
    const kwInput = screen.getByLabelText(/Filter by keyword/i);
    fireEvent.change(kwInput, { target: { value: 'zzzzz_no_match' } });
    expect(screen.getByText(/No models match "zzzzz_no_match"\./i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear filter & browse categories/i }));
    expect(await screen.findByText('RAFi')).toBeInTheDocument();

    // Clicking card title directly loads the model (no dead click)
    fireEvent.click(screen.getByText('RAF inhibitor model'));
    await waitFor(() => {
      expect(onSelect).toHaveBeenCalledWith('begin model\n# RAFi\nend model', 'Mitra 2019', 'RAFi');
    });
  });

  it('disables BioModels Search when query is empty and shows an empty-results message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ models: [] }),
      })),
    );

    render(<BioModelsSearch onImportById={vi.fn()} />);

    const searchBtn = screen.getByRole('button', { name: /^Search$/i });
    expect(searchBtn).toBeDisabled();

    const input = screen.getByLabelText(/Search BioModels repository/i);
    fireEvent.change(input, { target: { value: 'zzzzznotfound' } });
    expect(searchBtn).not.toBeDisabled();

    fireEvent.click(searchBtn);
    expect(await screen.findByText(/No SBML models found for/i)).toBeInTheDocument();
  });
});

describe('FileNavigator stale filter reset, validation & inline delete confirmation', () => {
  const makeSnapshot = (workspaceId: string | null, tree = [{ name: 'notes.txt', path: 'notes.txt', kind: 'file' as const }]): WorkspaceSnapshot => ({
    workspace: workspaceId
      ? { id: workspaceId, name: workspaceId, kind: 'opfs', readOnly: false }
      : null,
    pendingReconnect: null,
    recentWorkspaces: [],
    tree,
    expandedDirs: [],
    openTabs: [],
    activeTabId: null,
    recoveryDrafts: [],
    isLoadingTree: false,
    settings: { autoSaveEnabled: true, notifyOnSave: false },
    simulationControlsByPath: {},
  });

  const makeProps = (snapshot: WorkspaceSnapshot) => ({
    snapshot,
    capabilities: { localDirectory: false, opfs: true },
    onCloseSidebar: vi.fn(),
    onOpenLocalFolder: vi.fn(async () => true),
    onCreateBrowserProject: vi.fn(async () => true),
    onReconnectWorkspace: vi.fn(async () => true),
    onRemoveRecent: vi.fn(async () => {}),
    onCloseWorkspace: vi.fn(async () => {}),
    onRefreshTree: vi.fn(async () => {}),
    onToggleDirectory: vi.fn(async () => {}),
    onOpenFile: vi.fn(async () => {}),
    onCreateFile: vi.fn(async () => {}),
    onCreateFolder: vi.fn(async () => {}),
    onRenameEntry: vi.fn(async () => {}),
    onDeleteEntry: vi.fn(async () => {}),
    onExportZip: vi.fn(async () => {}),
    onImportZip: vi.fn(async () => {}),
    onApplyRecoveryDraft: vi.fn(async () => {}),
    onDismissRecoveryDraft: vi.fn(async () => {}),
    onOpenFromUrl: vi.fn(async () => {}),
    onUpdateSettings: vi.fn(),
  });

  it('validates workspace file and folder names cleanly', () => {
    expect(validateWorkspaceEntryName('   ', 'file')).toMatch(/Enter a file name/i);
    expect(validateWorkspaceEntryName('../escape', 'file')).toMatch(/\.\./);
    expect(validateWorkspaceEntryName('sub/file.bngl', 'file')).toMatch(/\//);
    expect(validateWorkspaceEntryName('model.bngl', 'file')).toBeNull();
  });

  it('resets filters across project switch, reports accurate .bngl filter empty state, validates new file names, and confirms delete inline', async () => {
    const props1 = makeProps(makeSnapshot('proj-1'));
    const { rerender } = render(<FileNavigator {...props1} />);

    // Toggle .bngl filter on a project with only notes.txt -> accurate message + Clear filters
    fireEvent.click(screen.getByTitle(/Show \.bngl files only/i));
    expect(screen.getByText(/No \.bngl files in this view/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear filters/i }));
    expect(screen.getByText('notes.txt')).toBeInTheDocument();

    // Filter to non-matching string, close project, reopen -> filter resets automatically!
    const filterInput = screen.getByLabelText(/Filter files/i) as HTMLInputElement;
    fireEvent.change(filterInput, { target: { value: 'does-not-exist' } });
    expect(screen.getByText(/No matching files/i)).toBeInTheDocument();

    rerender(<FileNavigator {...makeProps(makeSnapshot(null, []))} />);
    rerender(<FileNavigator {...makeProps(makeSnapshot('proj-1'))} />);
    expect((screen.getByLabelText(/Filter files/i) as HTMLInputElement).value).toBe('');
    expect(screen.getByText('notes.txt')).toBeInTheDocument();

    // Inline create rejects invalid path with role="alert" instead of calling onCreateFile
    fireEvent.click(screen.getByRole('button', { name: /New file/i }));
    const newFileInput = screen.getByLabelText(/New file name/i);
    fireEvent.change(newFileInput, { target: { value: '../bad.bngl' } });
    fireEvent.submit(newFileInput.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent(/\.\./);
    expect(props1.onCreateFile).not.toHaveBeenCalled();

    // Delete uses inline confirmation without window.confirm
    const onDeleteEntry = vi.fn(async () => {});
    const confirmSpy = vi.spyOn(window, 'confirm');
    rerender(<FileNavigator {...{ ...makeProps(makeSnapshot('proj-1')), onDeleteEntry }} />);
    fireEvent.click(screen.getByRole('button', { name: /Delete notes\.txt/i }));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Delete “notes\.txt”\?|Delete "notes\.txt"\?/i);
    fireEvent.click(screen.getByRole('button', { name: /^Delete$/i }));
    expect(onDeleteEntry).toHaveBeenCalledWith('notes.txt');
  });
});
