import { AutoSaveController } from './autoSaveController';
import {
  type ConflictInfo,
  type FileSystemProvider,
  type OpenTab,
  type RecentWorkspaceEntry,
  type RecoveryDraft,
  type SavedSimulationControls,
  type WorkspaceNode,
  MAX_EDITOR_FILE_BYTES,
  createStarterBnglTemplate,
  getBaseName,
  getParentPath,
  hashContent,
  inferLanguageFromPath,
  isReadOnlyByDefault,
  joinPath,
  normalizePath,
} from './types';
import {
  deleteRecoveryDraft,
  listRecentWorkspaces,
  listRecoveryDrafts,
  loadWorkspaceUiState,
  removeRecentWorkspace,
  saveRecentWorkspace,
  saveRecoveryDraft,
  saveWorkspaceUiState,
} from './workspaceDb';
import { WorkspaceWatcher } from './workspaceWatcher';
import {
  LocalDirectoryProvider,
  pickLocalDirectory,
  queryDirectoryPermission,
  requestDirectoryPermission,
} from './providers/localDirectoryProvider';
import {
  OPFSWorkspaceProvider,
  createOPFSProject,
  deleteOPFSProject,
  extractZipEntries,
  openOPFSProject,
} from './providers/opfsWorkspaceProvider';

export interface WorkspaceNotice {
  type: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

export interface WorkspaceSettings {
  autoSaveEnabled: boolean;
  notifyOnSave: boolean;
}

export interface WorkspaceSnapshot {
  workspace: {
    id: string;
    name: string;
    kind: FileSystemProvider['kind'];
    readOnly: boolean;
  } | null;
  pendingReconnect: RecentWorkspaceEntry | null;
  recentWorkspaces: RecentWorkspaceEntry[];
  tree: WorkspaceNode[];
  expandedDirs: string[];
  openTabs: OpenTab[];
  activeTabId: string | null;
  recoveryDrafts: RecoveryDraft[];
  isLoadingTree: boolean;
  settings: WorkspaceSettings;
  simulationControlsByPath: Record<string, SavedSimulationControls>;
}

type Listener = (snapshot: WorkspaceSnapshot) => void;
type NoticeListener = (notice: WorkspaceNotice) => void;

let scratchSeq = 1;

function makeTabId(workspaceId: string, path: string): string {
  return `ws:${workspaceId}:${normalizePath(path)}`;
}

export class WorkspaceManager {
  private provider: FileSystemProvider | null = null;
  private pendingReconnect: RecentWorkspaceEntry | null = null;
  private recentWorkspaces: RecentWorkspaceEntry[] = [];
  private tree: WorkspaceNode[] = [];
  private expandedDirs = new Set<string>();
  private openTabs: OpenTab[] = [];
  private activeTabId: string | null = null;
  private recoveryDrafts: RecoveryDraft[] = [];
  private isLoadingTree = false;
  private simulationControlsByPath: Record<string, SavedSimulationControls> = {};
  private settings: WorkspaceSettings = {
    autoSaveEnabled: true,
    notifyOnSave: false,
  };

  private listeners = new Set<Listener>();
  private noticeListeners = new Set<NoticeListener>();
  private autoSave: AutoSaveController;
  private watcher: WorkspaceWatcher;
  private snapshotCache: WorkspaceSnapshot | null = null;

  constructor(options?: { autoSaveDebounceMs?: number; pollIntervalMs?: number }) {
    this.autoSave = new AutoSaveController(
      {
        getProvider: () => this.provider,
        getBaseline: (path) => {
          const tab = this.findTabByPath(path);
          if (!tab) return null;
          return {
            lastKnownMtime: tab.lastKnownMtime,
            lastKnownHash: tab.lastKnownHash,
          };
        },
        onSaving: (path) => {
          this.updateTabByPath(path, (tab) => ({
            ...tab,
            saveState: 'saving',
            saveError: null,
          }));
        },
        onSaved: (path, content, stat, hash) => {
          const wsId = this.provider?.id;
          if (wsId) {
            void deleteRecoveryDraft(wsId, path);
          }
          this.updateTabByPath(path, (tab) => ({
            ...tab,
            savedContent: content,
            lastKnownMtime: stat.lastModified,
            lastKnownHash: hash,
            sizeBytes: stat.size,
            saveState: tab.content === content ? 'saved' : 'dirty',
            saveError: null,
            conflict: null,
          }));
          if (this.settings.notifyOnSave) {
            this.emitNotice({ type: 'info', message: `Auto-saved ${getBaseName(path)}` });
          }
        },
        onConflict: (conflict) => {
          this.handleConflictDetected(conflict);
        },
        onError: (path, message) => {
          this.updateTabByPath(path, (tab) => ({
            ...tab,
            saveState: 'error',
            saveError: message,
          }));
          this.emitNotice({ type: 'error', message: `Failed to save ${getBaseName(path)}: ${message}` });
        },
        onDraftPersist: (path, content, baseMtime) => {
          const wsId = this.provider?.id;
          if (!wsId) return;
          void saveRecoveryDraft({
            key: `${wsId}:${path}`,
            workspaceId: wsId,
            path,
            content,
            baseMtime,
            updatedAt: Date.now(),
          });
        },
      },
      { debounceMs: options?.autoSaveDebounceMs ?? 1000 }
    );

    this.watcher = new WorkspaceWatcher({
      pollIntervalMs: options?.pollIntervalMs ?? 2500,
      onActiveFileCheck: () => {
        void this.checkActiveFileExternalChange();
      },
      onTreeChanged: () => {
        void this.refreshTree();
      },
    });
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onNotice(listener: NoticeListener): () => void {
    this.noticeListeners.add(listener);
    return () => {
      this.noticeListeners.delete(listener);
    };
  }

  getSnapshot(): WorkspaceSnapshot {
    if (!this.snapshotCache) {
      this.snapshotCache = {
        workspace: this.provider
          ? {
              id: this.provider.id,
              name: this.provider.name,
              kind: this.provider.kind,
              readOnly: this.provider.readOnly,
            }
          : null,
        pendingReconnect: this.pendingReconnect,
        recentWorkspaces: this.recentWorkspaces,
        tree: this.tree,
        expandedDirs: [...this.expandedDirs],
        openTabs: this.openTabs,
        activeTabId: this.activeTabId,
        recoveryDrafts: this.recoveryDrafts,
        isLoadingTree: this.isLoadingTree,
        settings: this.settings,
        simulationControlsByPath: this.simulationControlsByPath,
      };
    }
    return this.snapshotCache;
  }

  updateSettings(partial: Partial<WorkspaceSettings>): void {
    this.settings = { ...this.settings, ...partial };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('bng-workspace-settings', JSON.stringify(this.settings));
      }
    } catch {
      // ignore storage errors
    }
    this.emit();
  }

  getActiveTab(): OpenTab | null {
    if (!this.activeTabId) return null;
    return this.openTabs.find((t) => t.id === this.activeTabId) ?? null;
  }

  hasUnsavedDiskChanges(): boolean {
    return (
      this.autoSave.hasPendingWrites() ||
      this.openTabs.some(
        (t) => !t.isScratch && !t.readOnly && (t.saveState === 'dirty' || t.saveState === 'saving' || t.saveState === 'conflict')
      )
    );
  }

  /** Load recent workspaces from IndexedDB on startup. Does not call requestPermission(). */
  async initialize(): Promise<void> {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('bng-workspace-settings');
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<WorkspaceSettings>;
          this.settings = {
            autoSaveEnabled: parsed.autoSaveEnabled ?? true,
            notifyOnSave: parsed.notifyOnSave ?? false,
          };
        }
      }
    } catch {
      // ignore malformed settings
    }
    this.recentWorkspaces = await listRecentWorkspaces();
    const mostRecent = this.recentWorkspaces[0];
    if (mostRecent && mostRecent.kind === 'local-directory' && mostRecent.handle) {
      const perm = await queryDirectoryPermission(mostRecent.handle, 'readwrite');
      if (perm === 'granted') {
        await this.attachProvider(new LocalDirectoryProvider(mostRecent.handle, mostRecent.id, false), mostRecent.handle);
        return;
      }
      // Needs a 1-click user gesture to re-grant permission
      this.pendingReconnect = mostRecent;
    }
    this.emit();
  }

  async openLocalFolder(): Promise<boolean> {
    try {
      const { provider, handle } = await pickLocalDirectory();
      await this.attachProvider(provider, handle);
      this.emitNotice({
        type: 'success',
        message: provider.readOnly
          ? `Opened "${provider.name}" (read-only)`
          : `Opened local folder "${provider.name}" — auto-save active`,
      });
      return true;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return false;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.emitNotice({ type: 'error', message });
      return false;
    }
  }

  async createBrowserProject(name: string, initialFiles?: Record<string, string>): Promise<boolean> {
    try {
      const provider = await createOPFSProject(name, initialFiles);
      await this.attachProvider(provider);
      this.emitNotice({
        type: 'success',
        message: `Created browser project "${provider.name}" — auto-saved in this browser`,
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emitNotice({ type: 'error', message });
      return false;
    }
  }

  async reconnectWorkspace(entry: RecentWorkspaceEntry): Promise<boolean> {
    try {
      if (entry.kind === 'local-directory' && entry.handle) {
        const perm = await requestDirectoryPermission(entry.handle);
        if (!perm.granted) {
          this.emitNotice({ type: 'warning', message: `Permission denied for "${entry.name}".` });
          return false;
        }
        const provider = new LocalDirectoryProvider(entry.handle, entry.id, perm.readOnly);
        await this.attachProvider(provider, entry.handle);
        this.emitNotice({
          type: 'success',
          message: `Reconnected "${entry.name}"${perm.readOnly ? ' (read-only)' : ''}`,
        });
        return true;
      }
      if (entry.kind === 'opfs') {
        const provider = await openOPFSProject(entry.id, entry.name);
        await this.attachProvider(provider);
        this.emitNotice({ type: 'success', message: `Opened browser project "${entry.name}"` });
        return true;
      }
      return false;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emitNotice({ type: 'error', message: `Could not open "${entry.name}": ${message}` });
      return false;
    }
  }

  async removeRecent(entry: RecentWorkspaceEntry, deleteStorage = false): Promise<void> {
    if (deleteStorage && entry.kind === 'opfs') {
      try {
        await deleteOPFSProject(entry.id);
      } catch {
        // ignore if already gone
      }
    }
    await removeRecentWorkspace(entry.id);
    if (this.pendingReconnect?.id === entry.id) {
      this.pendingReconnect = null;
    }
    this.recentWorkspaces = await listRecentWorkspaces();
    this.emit();
  }

  /** Attach any FileSystemProvider (also used directly in tests with InMemoryProvider). */
  async attachProvider(
    provider: FileSystemProvider,
    handle?: FileSystemDirectoryHandle
  ): Promise<void> {
    await this.autoSave.flushAll();
    this.autoSave.dispose();
    this.watcher.stop();

    this.provider = provider;
    this.pendingReconnect = null;
    this.expandedDirs.clear();
    this.simulationControlsByPath = {};
    // Preserve any scratch tabs? Close workspace tabs from previous workspace.
    this.openTabs = this.openTabs.filter((t) => t.isScratch);
    this.activeTabId = this.openTabs[0]?.id ?? null;

    if (provider.kind !== 'memory') {
      await saveRecentWorkspace({
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        lastOpenedAt: Date.now(),
        handle,
      });
      this.recentWorkspaces = await listRecentWorkspaces();
    }

    this.recoveryDrafts = await listRecoveryDrafts(provider.id);

    await this.refreshTree();

    // Restore previous UI state (expanded dirs, open tabs, and per-file simulation controls)
    const savedUi = await loadWorkspaceUiState(provider.id);
    if (savedUi) {
      if (savedUi.simulationControlsByPath) {
        this.simulationControlsByPath = { ...savedUi.simulationControlsByPath };
      }
      for (const dir of savedUi.expandedDirs) {
        await this.expandDirectory(dir);
      }
      for (const filePath of savedUi.openPaths) {
        try {
          await this.openFile(filePath, { activate: filePath === savedUi.activePath });
        } catch {
          // File may have been deleted externally
        }
      }
      if (savedUi.activePath) {
        const target = this.findTabByPath(savedUi.activePath);
        if (target) this.activeTabId = target.id;
      }
    }

    // If no workspace file is open yet, auto-open the first .bngl file at root for instant usability
    if (!this.openTabs.some((t) => !t.isScratch)) {
      const firstBngl = this.tree.find((n) => n.kind === 'file' && n.name.toLowerCase().endsWith('.bngl'));
      if (firstBngl) {
        await this.openFile(firstBngl.path, { activate: true });
      }
    }

    this.watcher.start(provider);
    this.emit();
  }

  async closeWorkspace(): Promise<void> {
    await this.autoSave.flushAll();
    this.autoSave.dispose();
    this.watcher.stop();
    this.provider = null;
    this.tree = [];
    this.expandedDirs.clear();
    this.openTabs = this.openTabs.filter((t) => t.isScratch);
    this.activeTabId = this.openTabs[0]?.id ?? null;
    this.recoveryDrafts = [];
    this.simulationControlsByPath = {};
    this.emit();
  }

  setFileSimulationControls(filePath: string, controls: SavedSimulationControls | null): void {
    if (!this.provider) return;
    const norm = normalizePath(filePath);
    if (!norm) return;
    if (controls === null) {
      if (!(norm in this.simulationControlsByPath)) return;
      const next = { ...this.simulationControlsByPath };
      delete next[norm];
      this.simulationControlsByPath = next;
    } else {
      this.simulationControlsByPath = {
        ...this.simulationControlsByPath,
        [norm]: { ...controls },
      };
    }
    this.persistUiState();
    this.emit();
  }

  async refreshTree(): Promise<void> {
    if (!this.provider) return;
    this.isLoadingTree = true;
    this.emit();
    try {
      const rootNodes = await this.provider.listDirectory('');
      this.tree = await this.populateExpandedChildren(rootNodes);
    } finally {
      this.isLoadingTree = false;
      this.emit();
    }
  }

  private async populateExpandedChildren(nodes: WorkspaceNode[]): Promise<WorkspaceNode[]> {
    if (!this.provider) return nodes;
    const result: WorkspaceNode[] = [];
    for (const node of nodes) {
      if (node.kind === 'directory' && this.expandedDirs.has(node.path)) {
        try {
          const children = await this.provider.listDirectory(node.path);
          result.push({
            ...node,
            children: await this.populateExpandedChildren(children),
          });
        } catch {
          this.expandedDirs.delete(node.path);
          result.push(node);
        }
      } else {
        result.push(node);
      }
    }
    return result;
  }

  async toggleDirectory(dirPath: string): Promise<void> {
    const norm = normalizePath(dirPath);
    if (this.expandedDirs.has(norm)) {
      this.expandedDirs.delete(norm);
      this.tree = this.setNodeChildren(this.tree, norm, undefined);
      this.persistUiState();
      this.emit();
    } else {
      await this.expandDirectory(norm);
    }
  }

  async expandDirectory(dirPath: string): Promise<void> {
    if (!this.provider) return;
    const norm = normalizePath(dirPath);
    try {
      const children = await this.provider.listDirectory(norm);
      this.expandedDirs.add(norm);
      this.tree = this.setNodeChildren(this.tree, norm, children);
      this.persistUiState();
      this.emit();
    } catch {
      // Directory may no longer exist
    }
  }

  private setNodeChildren(
    nodes: WorkspaceNode[],
    targetPath: string,
    children: WorkspaceNode[] | undefined
  ): WorkspaceNode[] {
    return nodes.map((node) => {
      if (node.path === targetPath) {
        return { ...node, children };
      }
      if (node.children) {
        return { ...node, children: this.setNodeChildren(node.children, targetPath, children) };
      }
      return node;
    });
  }

  async openFile(
    filePath: string,
    options?: { activate?: boolean; allowLarge?: boolean }
  ): Promise<OpenTab | null> {
    if (!this.provider) return null;
    const norm = normalizePath(filePath);
    const existing = this.findTabByPath(norm);
    if (existing) {
      if (options?.activate !== false) {
        await this.switchToTab(existing.id);
      }
      return existing;
    }

    const maxBytes = options?.allowLarge ? Number.MAX_SAFE_INTEGER : MAX_EDITOR_FILE_BYTES;
    const read = await this.provider.readFile(norm, maxBytes);
    const readOnly = this.provider.readOnly || isReadOnlyByDefault(norm) || Boolean(read.tooLarge);

    const tab: OpenTab = {
      id: makeTabId(this.provider.id, norm),
      path: norm,
      title: getBaseName(norm),
      isScratch: false,
      content: read.content,
      savedContent: read.content,
      lastKnownMtime: read.stat.lastModified,
      lastKnownHash: read.hash,
      saveState: readOnly ? 'readonly' : 'saved',
      saveError: null,
      conflict: null,
      readOnly,
      language: inferLanguageFromPath(norm),
      tooLarge: read.tooLarge,
      sizeBytes: read.stat.size,
    };

    this.openTabs = [...this.openTabs, tab];
    if (options?.activate !== false) {
      await this.flushActiveTabBeforeSwitch();
      this.activeTabId = tab.id;
    }
    this.persistUiState();
    this.emit();
    return tab;
  }

  /**
   * Opens an unbound Scratch tab (used for RuleHub examples, BioModels imports, Share URLs).
   * Preempts overwriting a user's bound disk file when they browse examples!
   */
  openScratchTab(params: {
    title?: string | null;
    content: string;
    modelId?: string | null;
    reuseActiveScratch?: boolean;
  }): OpenTab {
    const active = this.getActiveTab();
    if (params.reuseActiveScratch && active?.isScratch) {
      const updated: OpenTab = {
        ...active,
        title: params.title || 'Untitled.bngl',
        content: params.content,
        savedContent: params.content,
        scratchModelId: params.modelId ?? null,
        saveState: 'scratch',
      };
      this.openTabs = this.openTabs.map((t) => (t.id === active.id ? updated : t));
      this.emit();
      return updated;
    }

    const id = `scratch:${scratchSeq++}`;
    const tab: OpenTab = {
      id,
      path: null,
      title: params.title || 'Untitled.bngl',
      isScratch: true,
      scratchModelId: params.modelId ?? null,
      content: params.content,
      savedContent: params.content,
      lastKnownMtime: null,
      lastKnownHash: null,
      saveState: 'scratch',
      saveError: null,
      conflict: null,
      readOnly: false,
      language: 'bngl',
    };
    this.openTabs = [...this.openTabs, tab];
    this.activeTabId = tab.id;
    this.emit();
    return tab;
  }

  async switchToTab(tabId: string): Promise<void> {
    if (this.activeTabId === tabId) return;
    if (!this.openTabs.some((t) => t.id === tabId)) return;
    await this.flushActiveTabBeforeSwitch();
    this.activeTabId = tabId;
    this.persistUiState();
    this.emit();
    void this.checkActiveFileExternalChange();
  }

  async closeTab(tabId: string): Promise<void> {
    const idx = this.openTabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    const tab = this.openTabs[idx];
    if (!tab.isScratch && tab.path && tab.saveState === 'dirty') {
      await this.autoSave.flush(tab.path);
    }
    this.openTabs = this.openTabs.filter((t) => t.id !== tabId);
    if (this.activeTabId === tabId) {
      const nextTab = this.openTabs[Math.min(idx, this.openTabs.length - 1)] ?? null;
      this.activeTabId = nextTab?.id ?? null;
    }
    this.persistUiState();
    this.emit();
  }

  /** Called on every editor or parameter-slider content change. */
  updateActiveContent(newContent: string): void {
    const active = this.getActiveTab();
    if (!active) return;
    this.updateTabContent(active.id, newContent);
  }

  updateTabContent(tabId: string, newContent: string): void {
    const tab = this.openTabs.find((t) => t.id === tabId);
    if (!tab || tab.readOnly) return;
    if (tab.content === newContent) return;

    if (tab.isScratch || !tab.path) {
      this.openTabs = this.openTabs.map((t) =>
        t.id === tabId ? { ...t, content: newContent, saveState: 'scratch' } : t
      );
      this.emit();
      return;
    }

    const isDirty = newContent !== tab.savedContent;
    this.openTabs = this.openTabs.map((t) =>
      t.id === tabId
        ? {
            ...t,
            content: newContent,
            saveState: t.conflict ? 'conflict' : isDirty ? 'dirty' : 'saved',
          }
        : t
    );
    this.emit();

    if (isDirty && !tab.conflict && this.settings.autoSaveEnabled) {
      this.autoSave.schedule(tab.path, newContent);
    }
  }

  /** Toggle read-only lock on a generated file (.net/.ode) when workspace itself is writable. */
  unlockTabForEditing(tabId: string): void {
    if (!this.provider || this.provider.readOnly) return;
    this.openTabs = this.openTabs.map((t) =>
      t.id === tabId && !t.tooLarge ? { ...t, readOnly: false, saveState: 'saved' } : t
    );
    this.emit();
  }

  async saveNow(tabId?: string): Promise<void> {
    const target = tabId ? this.openTabs.find((t) => t.id === tabId) : this.getActiveTab();
    if (!target || target.isScratch || !target.path || target.readOnly) return;
    await this.autoSave.flush(target.path);
  }

  async saveScratchToWorkspace(tabId: string, targetPath: string): Promise<OpenTab | null> {
    if (!this.provider || this.provider.readOnly) {
      this.emitNotice({ type: 'warning', message: 'Open a writable project folder first.' });
      return null;
    }
    const tab = this.openTabs.find((t) => t.id === tabId);
    if (!tab) return null;

    const norm = normalizePath(targetPath);
    const stat = await this.provider.writeFile(norm, tab.content);
    const hash = hashContent(tab.content);
    const newId = makeTabId(this.provider.id, norm);

    const promoted: OpenTab = {
      ...tab,
      id: newId,
      path: norm,
      title: getBaseName(norm),
      isScratch: false,
      scratchModelId: null,
      savedContent: tab.content,
      lastKnownMtime: stat.lastModified,
      lastKnownHash: hash,
      saveState: 'saved',
      saveError: null,
      conflict: null,
      language: inferLanguageFromPath(norm),
      sizeBytes: stat.size,
    };

    // Replace scratch tab (and remove any duplicate tab with same path)
    this.openTabs = this.openTabs
      .filter((t) => t.id !== newId || t.id === tabId)
      .map((t) => (t.id === tabId ? promoted : t));
    if (this.activeTabId === tabId) {
      this.activeTabId = newId;
    }

    const parent = getParentPath(norm);
    if (parent) this.expandedDirs.add(parent);
    await this.refreshTree();
    this.persistUiState();
    this.emitNotice({ type: 'success', message: `Saved "${norm}" into project.` });
    return promoted;
  }

  /** Save any generated export (NET, SBML, ODE, GDAT, etc.) directly into the open workspace. */
  async writeExportFile(filePath: string, content: string): Promise<boolean> {
    if (!this.provider || this.provider.readOnly) return false;
    const norm = normalizePath(filePath);
    try {
      await this.provider.writeFile(norm, content);
      const parent = getParentPath(norm);
      if (parent) this.expandedDirs.add(parent);
      await this.refreshTree();
      this.emitNotice({ type: 'success', message: `Saved "${norm}" to project folder.` });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emitNotice({ type: 'error', message: `Failed to write "${norm}": ${message}` });
      return false;
    }
  }

  async createFile(parentDir: string, fileName: string, initialContent?: string): Promise<OpenTab | null> {
    if (!this.provider || this.provider.readOnly) return null;
    const clean = fileName.trim();
    if (!clean) return null;
    const fullPath = joinPath(parentDir, clean);
    const content =
      initialContent !== undefined
        ? initialContent
        : clean.toLowerCase().endsWith('.bngl')
          ? createStarterBnglTemplate(clean)
          : '';
    await this.provider.createFile(fullPath, content);
    if (parentDir) this.expandedDirs.add(normalizePath(parentDir));
    await this.refreshTree();
    return this.openFile(fullPath, { activate: true });
  }

  async createFolder(parentDir: string, folderName: string): Promise<void> {
    if (!this.provider || this.provider.readOnly) return;
    const clean = folderName.trim();
    if (!clean) return;
    const fullPath = joinPath(parentDir, clean);
    await this.provider.createDirectory(fullPath);
    if (parentDir) this.expandedDirs.add(normalizePath(parentDir));
    this.expandedDirs.add(fullPath);
    await this.refreshTree();
  }

  async renameEntry(oldPath: string, newNameOrPath: string): Promise<void> {
    if (!this.provider || this.provider.readOnly) return;
    const oldNorm = normalizePath(oldPath);
    const targetNorm = newNameOrPath.includes('/')
      ? normalizePath(newNameOrPath)
      : joinPath(getParentPath(oldNorm), newNameOrPath.trim());
    if (!targetNorm || targetNorm === oldNorm) return;

    // Flush any pending write before rename
    await this.autoSave.flush(oldNorm);
    this.autoSave.cancel(oldNorm);

    await this.provider.renameEntry(oldNorm, targetNorm);

    // Update any open tabs affected by file or directory rename
    const wsId = this.provider.id;
    const oldPrefix = `${oldNorm}/`;
    this.openTabs = this.openTabs.map((tab) => {
      if (tab.isScratch || !tab.path) return tab;
      if (tab.path === oldNorm) {
        const nextId = makeTabId(wsId, targetNorm);
        if (this.activeTabId === tab.id) this.activeTabId = nextId;
        return {
          ...tab,
          id: nextId,
          path: targetNorm,
          title: getBaseName(targetNorm),
          language: inferLanguageFromPath(targetNorm),
        };
      }
      if (tab.path.startsWith(oldPrefix)) {
        const nextPath = `${targetNorm}/${tab.path.slice(oldPrefix.length)}`;
        const nextId = makeTabId(wsId, nextPath);
        if (this.activeTabId === tab.id) this.activeTabId = nextId;
        return {
          ...tab,
          id: nextId,
          path: nextPath,
        };
      }
      return tab;
    });

    const nextControlsByPath: Record<string, SavedSimulationControls> = {};
    for (const [savedPath, savedControls] of Object.entries(this.simulationControlsByPath)) {
      if (savedPath === oldNorm) {
        nextControlsByPath[targetNorm] = savedControls;
      } else if (savedPath.startsWith(oldPrefix)) {
        nextControlsByPath[`${targetNorm}/${savedPath.slice(oldPrefix.length)}`] = savedControls;
      } else {
        nextControlsByPath[savedPath] = savedControls;
      }
    }
    this.simulationControlsByPath = nextControlsByPath;

    await this.refreshTree();
    this.persistUiState();
  }

  async deleteEntry(entryPath: string): Promise<void> {
    if (!this.provider || this.provider.readOnly) return;
    const norm = normalizePath(entryPath);
    const prefix = `${norm}/`;

    for (const tab of this.openTabs) {
      if (tab.path && (tab.path === norm || tab.path.startsWith(prefix))) {
        this.autoSave.cancel(tab.path);
      }
    }

    await this.provider.deleteEntry(norm, true);

    const remaining = this.openTabs.filter(
      (t) => !t.path || (t.path !== norm && !t.path.startsWith(prefix))
    );
    if (remaining.length !== this.openTabs.length) {
      this.openTabs = remaining;
      if (!remaining.some((t) => t.id === this.activeTabId)) {
        this.activeTabId = remaining[0]?.id ?? null;
      }
    }

    const nextControlsByPath: Record<string, SavedSimulationControls> = {};
    for (const [savedPath, savedControls] of Object.entries(this.simulationControlsByPath)) {
      if (savedPath !== norm && !savedPath.startsWith(prefix)) {
        nextControlsByPath[savedPath] = savedControls;
      }
    }
    this.simulationControlsByPath = nextControlsByPath;

    await this.refreshTree();
    this.persistUiState();
  }

  async exportProjectZip(): Promise<Blob | null> {
    if (!this.provider) return null;
    await this.autoSave.flushAll();
    if (this.provider.exportZip) {
      return this.provider.exportZip();
    }
    return null;
  }

  async importZipIntoOPFS(zipFile: File): Promise<number> {
    if (!(this.provider instanceof OPFSWorkspaceProvider)) return 0;
    const entries = await extractZipEntries(zipFile);
    const count = await this.provider.importFiles(entries);
    await this.refreshTree();
    this.emitNotice({ type: 'success', message: `Imported ${count} file(s) from ${zipFile.name}` });
    return count;
  }

  /** External-change check for the active bound file (called by WorkspaceWatcher). */
  async checkActiveFileExternalChange(): Promise<void> {
    const provider = this.provider;
    const active = this.getActiveTab();
    if (!provider || !active || active.isScratch || !active.path || active.tooLarge) return;
    if (active.saveState === 'saving' || active.conflict) return;

    const stat = await provider.statFile(active.path);
    if (!stat) return;
    if (active.lastKnownMtime !== null && stat.lastModified === active.lastKnownMtime) {
      return;
    }

    const diskRead = await provider.readFile(active.path);
    if (diskRead.tooLarge) return;
    if (diskRead.hash === active.lastKnownHash) {
      // Metadata touched, content unchanged — update mtime silently
      this.updateTabByPath(active.path, (t) => ({
        ...t,
        lastKnownMtime: diskRead.stat.lastModified,
      }));
      return;
    }

    const isClean = active.content === active.savedContent;
    if (isClean) {
      // Safe silent reload from disk
      this.updateTabByPath(active.path, (t) => ({
        ...t,
        content: diskRead.content,
        savedContent: diskRead.content,
        lastKnownMtime: diskRead.stat.lastModified,
        lastKnownHash: diskRead.hash,
        sizeBytes: diskRead.stat.size,
        saveState: t.readOnly ? 'readonly' : 'saved',
      }));
      this.emitNotice({
        type: 'info',
        message: `Reloaded "${active.title}" after external change on disk.`,
      });
    } else {
      // Local edits + external edits -> conflict!
      this.handleConflictDetected({
        path: active.path,
        localContent: active.content,
        diskContent: diskRead.content,
        diskMtime: diskRead.stat.lastModified,
        detectedAt: Date.now(),
      });
    }
  }

  async resolveConflictKeepMine(tabId: string): Promise<void> {
    const tab = this.openTabs.find((t) => t.id === tabId);
    if (!tab || !tab.path) return;
    await this.autoSave.forceOverwrite(tab.path, tab.content);
    this.emitNotice({ type: 'success', message: `Kept your version of "${tab.title}" and saved to disk.` });
  }

  async resolveConflictReloadFromDisk(tabId: string): Promise<void> {
    const tab = this.openTabs.find((t) => t.id === tabId);
    if (!tab || !tab.path || !this.provider) return;
    this.autoSave.cancel(tab.path);
    const diskRead = await this.provider.readFile(tab.path);
    this.autoSave.clearConflictPause(tab.path);
    if (this.provider.id) {
      void deleteRecoveryDraft(this.provider.id, tab.path);
    }
    this.updateTabByPath(tab.path, (t) => ({
      ...t,
      content: diskRead.content,
      savedContent: diskRead.content,
      lastKnownMtime: diskRead.stat.lastModified,
      lastKnownHash: diskRead.hash,
      sizeBytes: diskRead.stat.size,
      saveState: t.readOnly ? 'readonly' : 'saved',
      conflict: null,
      saveError: null,
    }));
    this.emitNotice({ type: 'info', message: `Reloaded "${tab.title}" from disk.` });
  }

  async applyRecoveryDraft(draft: RecoveryDraft): Promise<void> {
    const tab = await this.openFile(draft.path, { activate: true });
    if (tab) {
      this.updateTabContent(tab.id, draft.content);
    }
    await this.dismissRecoveryDraft(draft);
  }

  async dismissRecoveryDraft(draft: RecoveryDraft): Promise<void> {
    await deleteRecoveryDraft(draft.workspaceId, draft.path);
    this.recoveryDrafts = this.recoveryDrafts.filter((d) => d.key !== draft.key);
    this.emit();
  }

  dispose(): void {
    this.autoSave.dispose();
    this.watcher.stop();
  }

  private handleConflictDetected(conflict: ConflictInfo): void {
    this.updateTabByPath(conflict.path, (tab) => ({
      ...tab,
      saveState: 'conflict',
      conflict,
    }));
    this.emitNotice({
      type: 'warning',
      message: `Conflict detected on "${getBaseName(conflict.path)}": file changed externally. Auto-save paused.`,
    });
  }

  private async flushActiveTabBeforeSwitch(): Promise<void> {
    const active = this.getActiveTab();
    if (active && !active.isScratch && active.path && active.saveState === 'dirty') {
      await this.autoSave.flush(active.path);
    }
  }

  private findTabByPath(path: string): OpenTab | undefined {
    const norm = normalizePath(path);
    return this.openTabs.find((t) => !t.isScratch && t.path === norm);
  }

  private updateTabByPath(path: string, updater: (tab: OpenTab) => OpenTab): void {
    const norm = normalizePath(path);
    let changed = false;
    this.openTabs = this.openTabs.map((t) => {
      if (!t.isScratch && t.path === norm) {
        changed = true;
        return updater(t);
      }
      return t;
    });
    if (changed) this.emit();
  }

  private persistUiState(): void {
    if (!this.provider || this.provider.kind === 'memory') return;
    const openPaths = this.openTabs
      .filter((t): t is OpenTab & { path: string } => !t.isScratch && Boolean(t.path))
      .map((t) => t.path);
    const active = this.getActiveTab();
    void saveWorkspaceUiState({
      workspaceId: this.provider.id,
      openPaths,
      activePath: active && !active.isScratch ? active.path : null,
      expandedDirs: [...this.expandedDirs],
      simulationControlsByPath: this.simulationControlsByPath,
    });
  }

  private emit(): void {
    this.snapshotCache = null;
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private emitNotice(notice: WorkspaceNotice): void {
    for (const listener of this.noticeListeners) {
      listener(notice);
    }
  }
}

export const workspaceManager = new WorkspaceManager();
