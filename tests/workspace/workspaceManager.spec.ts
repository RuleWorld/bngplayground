import { describe, it, expect } from 'vitest';
import { WorkspaceManager } from '../../services/workspace/workspaceManager';
import { InMemoryProvider } from '../../services/workspace/providers/inMemoryProvider';
import { MAX_EDITOR_FILE_BYTES } from '../../services/workspace/types';

describe('WorkspaceManager', () => {
  it('attaches workspace, filters ignored entries, auto-opens first .bngl, and supports CRUD', async () => {
    const provider = new InMemoryProvider({
      name: 'egfr-project',
      initialFiles: {
        'egfr.bngl': 'begin model\nend model\n',
        'models/sub.bngl': 'begin model\nend model\n',
        '.git/HEAD': 'ref: refs/heads/main',
        'egfr.bngl.crswap': 'swap',
      },
    });

    const mgr = new WorkspaceManager({ autoSaveDebounceMs: 20, pollIntervalMs: 60_000 });
    await mgr.attachProvider(provider);

    const snap = mgr.getSnapshot();
    expect(snap.workspace?.name).toBe('egfr-project');
    // .git and .crswap must be filtered out
    expect(snap.tree.map((n) => n.name)).toEqual(['models', 'egfr.bngl']);
    // First .bngl auto-opened
    expect(mgr.getActiveTab()?.path).toBe('egfr.bngl');

    // Lazy directory expansion
    await mgr.toggleDirectory('models');
    const modelsDir = mgr.getSnapshot().tree.find((n) => n.path === 'models');
    expect(modelsDir?.children?.map((c) => c.path)).toEqual(['models/sub.bngl']);

    // Rename open file keeps tab in sync
    await mgr.renameEntry('egfr.bngl', 'egfr_v2.bngl');
    expect(mgr.getActiveTab()?.path).toBe('egfr_v2.bngl');
    expect(mgr.getActiveTab()?.title).toBe('egfr_v2.bngl');

    // Create new file with starter template
    const created = await mgr.createFile('models', 'cascade.bngl');
    expect(created?.path).toBe('models/cascade.bngl');
    expect(created?.content).toContain('begin model');

    // Delete closes affected tab
    await mgr.deleteEntry('models/cascade.bngl');
    expect(mgr.getSnapshot().openTabs.some((t) => t.path === 'models/cascade.bngl')).toBe(false);

    mgr.dispose();
  });

  it('detaches scratch tabs so loading examples never overwrites bound disk files', async () => {
    const provider = new InMemoryProvider({
      initialFiles: { 'my_model.bngl': '# user precious model\n' },
    });
    const mgr = new WorkspaceManager({ autoSaveDebounceMs: 20, pollIntervalMs: 60_000 });
    await mgr.attachProvider(provider);

    expect(mgr.getActiveTab()?.path).toBe('my_model.bngl');

    // User opens a RuleHub example as a scratch tab
    const scratch = mgr.openScratchTab({
      title: 'ToggleSwitch.bngl',
      content: '# toggle switch example\n',
      modelId: 'toggle_switch',
    });
    expect(scratch.isScratch).toBe(true);
    expect(mgr.getActiveTab()?.id).toBe(scratch.id);

    // Editing scratch tab must NOT touch my_model.bngl on disk
    mgr.updateActiveContent('# modified toggle switch\n');
    await new Promise((r) => setTimeout(r, 50));
    expect((await provider.readFile('my_model.bngl')).content).toBe('# user precious model\n');

    // Promoting scratch tab saves it as a new file in the workspace
    const promoted = await mgr.saveScratchToWorkspace(scratch.id, 'examples/toggle.bngl');
    expect(promoted?.isScratch).toBe(false);
    expect(promoted?.path).toBe('examples/toggle.bngl');
    expect((await provider.readFile('examples/toggle.bngl')).content).toBe('# modified toggle switch\n');
    expect((await provider.readFile('my_model.bngl')).content).toBe('# user precious model\n');

    mgr.dispose();
  });

  it('handles external edits: silent reload when clean, conflict pause when dirty', async () => {
    let now = 50_000;
    const provider = new InMemoryProvider({
      initialFiles: { 'model.bngl': 'v1' },
      clock: () => (now += 100),
    });
    const mgr = new WorkspaceManager({ autoSaveDebounceMs: 500, pollIntervalMs: 60_000 });
    await mgr.attachProvider(provider);

    // Clean buffer + external edit -> silent reload
    provider.simulateExternalEdit('model.bngl', 'v2-from-vscode', now + 1000);
    await mgr.checkActiveFileExternalChange();
    expect(mgr.getActiveTab()?.content).toBe('v2-from-vscode');
    expect(mgr.getActiveTab()?.saveState).toBe('saved');

    // Dirty buffer + external edit -> conflict state
    mgr.updateActiveContent('v3-local-unsaved');
    provider.simulateExternalEdit('model.bngl', 'v3-from-git-pull', now + 2000);
    await mgr.checkActiveFileExternalChange();
    expect(mgr.getActiveTab()?.saveState).toBe('conflict');
    expect(mgr.getActiveTab()?.conflict?.diskContent).toBe('v3-from-git-pull');

    // Resolve via Reload from Disk
    await mgr.resolveConflictReloadFromDisk(mgr.getActiveTab()!.id);
    expect(mgr.getActiveTab()?.content).toBe('v3-from-git-pull');
    expect(mgr.getActiveTab()?.saveState).toBe('saved');
    expect(mgr.getActiveTab()?.conflict).toBeNull();

    mgr.dispose();
  });

  it('guards against opening files larger than MAX_EDITOR_FILE_BYTES', async () => {
    const huge = 'x'.repeat(MAX_EDITOR_FILE_BYTES + 100);
    const provider = new InMemoryProvider({
      initialFiles: { 'huge.net': huge },
    });
    const mgr = new WorkspaceManager({ autoSaveDebounceMs: 20, pollIntervalMs: 60_000 });
    await mgr.attachProvider(provider);

    const tab = await mgr.openFile('huge.net');
    expect(tab?.tooLarge).toBe(true);
    expect(tab?.readOnly).toBe(true);
    expect(tab?.content).toBe('');

    mgr.dispose();
  });

  it('tracks per-file simulation controls across renames and deletes', async () => {
    const provider = new InMemoryProvider({
      name: 'ligon-project',
      initialFiles: { 'Ligon_2014.bngl': 'begin model\nend model\n' },
    });
    const mgr = new WorkspaceManager({ autoSaveDebounceMs: 20, pollIntervalMs: 60_000 });
    await mgr.attachProvider(provider);

    mgr.setFileSimulationControls('Ligon_2014.bngl', {
      method: 'nf',
      tEnd: '108000',
      nSteps: '300',
    });
    expect(mgr.getSnapshot().simulationControlsByPath['Ligon_2014.bngl']).toEqual({
      method: 'nf',
      tEnd: '108000',
      nSteps: '300',
    });

    await mgr.renameEntry('Ligon_2014.bngl', 'Ligon_renamed.bngl');
    expect(mgr.getSnapshot().simulationControlsByPath['Ligon_2014.bngl']).toBeUndefined();
    expect(mgr.getSnapshot().simulationControlsByPath['Ligon_renamed.bngl']).toEqual({
      method: 'nf',
      tEnd: '108000',
      nSteps: '300',
    });

    await mgr.deleteEntry('Ligon_renamed.bngl');
    expect(mgr.getSnapshot().simulationControlsByPath['Ligon_renamed.bngl']).toBeUndefined();

    mgr.dispose();
  });
});
