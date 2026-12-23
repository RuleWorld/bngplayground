import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import type {
  WorkspaceManager,
  WorkspaceNotice,
  WorkspaceSettings,
  WorkspaceSnapshot,
} from '../../services/workspace/workspaceManager';
import {
  isLocalDirectorySupported,
  isOPFSSupported,
} from '../../services/workspace/capabilities';
import type {
  OpenTab,
  RecentWorkspaceEntry,
  RecoveryDraft,
  SavedSimulationControls,
} from '../../services/workspace/types';

export interface UseWorkspaceOptions {
  onNotice?: (notice: WorkspaceNotice) => void;
}

const EMPTY_WORKSPACE_SNAPSHOT: WorkspaceSnapshot = {
  workspace: null,
  pendingReconnect: null,
  recentWorkspaces: [],
  tree: [],
  expandedDirs: [],
  openTabs: [],
  activeTabId: null,
  recoveryDrafts: [],
  isLoadingTree: false,
  settings: {
    autoSaveEnabled: true,
    notifyOnSave: false,
  },
  simulationControlsByPath: {},
};

let loadedWorkspaceManager: WorkspaceManager | null = null;
let workspaceManagerPromise: Promise<WorkspaceManager> | null = null;

function loadWorkspaceManager(): Promise<WorkspaceManager> {
  if (loadedWorkspaceManager) {
    return Promise.resolve(loadedWorkspaceManager);
  }
  if (!workspaceManagerPromise) {
    workspaceManagerPromise = import('../../services/workspace/workspaceManager').then(
      ({ workspaceManager }) => {
        loadedWorkspaceManager = workspaceManager;
        return workspaceManager;
      },
    );
  }
  return workspaceManagerPromise;
}

const lazyWorkspaceManager = {
  getActiveTab(): OpenTab | null {
    return loadedWorkspaceManager ? loadedWorkspaceManager.getActiveTab() : null;
  },
  updateActiveContent(newContent: string): void {
    loadedWorkspaceManager?.updateActiveContent(newContent);
  },
  updateTabContent(tabId: string, newContent: string): void {
    loadedWorkspaceManager?.updateTabContent(tabId, newContent);
  },
  openScratchTab(params: {
    title?: string | null;
    content: string;
    modelId?: string | null;
    reuseActiveScratch?: boolean;
  }): void {
    if (loadedWorkspaceManager) {
      loadedWorkspaceManager.openScratchTab(params);
      return;
    }
    void loadWorkspaceManager().then((mgr) => mgr.openScratchTab(params));
  },
  unlockTabForEditing(tabId: string): void {
    loadedWorkspaceManager?.unlockTabForEditing(tabId);
  },
  setFileSimulationControls(filePath: string, controls: SavedSimulationControls | null): void {
    if (loadedWorkspaceManager) {
      loadedWorkspaceManager.setFileSimulationControls(filePath, controls);
      return;
    }
    void loadWorkspaceManager().then((mgr) => mgr.setFileSimulationControls(filePath, controls));
  },
  updateSettings(partial: Partial<WorkspaceSettings>): void {
    if (loadedWorkspaceManager) {
      loadedWorkspaceManager.updateSettings(partial);
      return;
    }
    void loadWorkspaceManager().then((mgr) => mgr.updateSettings(partial));
  },
  async openLocalFolder(): Promise<boolean> {
    const mgr = await loadWorkspaceManager();
    return mgr.openLocalFolder();
  },
  async createBrowserProject(name: string, initialFiles?: Record<string, string>): Promise<boolean> {
    const mgr = await loadWorkspaceManager();
    return mgr.createBrowserProject(name, initialFiles);
  },
  async reconnectWorkspace(entry: RecentWorkspaceEntry): Promise<boolean> {
    const mgr = await loadWorkspaceManager();
    return mgr.reconnectWorkspace(entry);
  },
  async removeRecent(entry: RecentWorkspaceEntry, deleteStorage = false): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.removeRecent(entry, deleteStorage);
  },
  async closeWorkspace(): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.closeWorkspace();
  },
  async refreshTree(): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.refreshTree();
  },
  async toggleDirectory(dirPath: string): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.toggleDirectory(dirPath);
  },
  async openFile(
    filePath: string,
    options?: { activate?: boolean; allowLarge?: boolean },
  ): Promise<OpenTab | null> {
    const mgr = await loadWorkspaceManager();
    return mgr.openFile(filePath, options);
  },
  async switchToTab(tabId: string): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.switchToTab(tabId);
  },
  async closeTab(tabId: string): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.closeTab(tabId);
  },
  async saveNow(tabId?: string): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.saveNow(tabId);
  },
  async saveScratchToWorkspace(tabId: string, targetPath: string): Promise<OpenTab | null> {
    const mgr = await loadWorkspaceManager();
    return mgr.saveScratchToWorkspace(tabId, targetPath);
  },
  async createFile(
    parentDir: string,
    fileName: string,
    initialContent?: string,
  ): Promise<OpenTab | null> {
    const mgr = await loadWorkspaceManager();
    return mgr.createFile(parentDir, fileName, initialContent);
  },
  async createFolder(parentDir: string, folderName: string): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.createFolder(parentDir, folderName);
  },
  async renameEntry(oldPath: string, newNameOrPath: string): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.renameEntry(oldPath, newNameOrPath);
  },
  async deleteEntry(entryPath: string): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.deleteEntry(entryPath);
  },
  async exportProjectZip(): Promise<Blob | null> {
    const mgr = await loadWorkspaceManager();
    return mgr.exportProjectZip();
  },
  async importZipIntoOPFS(zipFile: File): Promise<number> {
    const mgr = await loadWorkspaceManager();
    return mgr.importZipIntoOPFS(zipFile);
  },
  async resolveConflictKeepMine(tabId: string): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.resolveConflictKeepMine(tabId);
  },
  async resolveConflictReloadFromDisk(tabId: string): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.resolveConflictReloadFromDisk(tabId);
  },
  async applyRecoveryDraft(draft: RecoveryDraft): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.applyRecoveryDraft(draft);
  },
  async dismissRecoveryDraft(draft: RecoveryDraft): Promise<void> {
    const mgr = await loadWorkspaceManager();
    return mgr.dismissRecoveryDraft(draft);
  },
};

export function useWorkspace(options?: UseWorkspaceOptions) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot>(() =>
    loadedWorkspaceManager ? loadedWorkspaceManager.getSnapshot() : EMPTY_WORKSPACE_SNAPSHOT,
  );
  const onNoticeRef = useRef(options?.onNotice);

  useEffect(() => {
    onNoticeRef.current = options?.onNotice;
  }, [options?.onNotice]);

  useEffect(() => {
    let disposed = false;
    let unsubSnapshot: (() => void) | undefined;
    let unsubNotice: (() => void) | undefined;

    const hydrateWorkspace = () => {
      void loadWorkspaceManager().then((mgr) => {
        if (disposed) return;
        unsubSnapshot = mgr.subscribe(setSnapshot);
        unsubNotice = mgr.onNotice((notice) => {
          onNoticeRef.current?.(notice);
        });
        setSnapshot(mgr.getSnapshot());
        void mgr.initialize();
      });
    };

    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    let idleId: number | null = null;
    let timerId: number | null = null;
    if (loadedWorkspaceManager) {
      hydrateWorkspace();
    } else if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(hydrateWorkspace, { timeout: 500 });
    } else {
      timerId = window.setTimeout(hydrateWorkspace, 150);
    }

    return () => {
      disposed = true;
      if (idleId !== null) win.cancelIdleCallback?.(idleId);
      if (timerId !== null) window.clearTimeout(timerId);
      unsubSnapshot?.();
      unsubNotice?.();
    };
  }, []);

  // Warn on tab close ONLY when a bound file has unsaved disk writes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (loadedWorkspaceManager?.hasUnsavedDiskChanges()) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // Global Cmd/Ctrl+S shortcut to flush active file immediately
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        const active = loadedWorkspaceManager?.getActiveTab();
        if (active && !active.isScratch && !active.readOnly) {
          e.preventDefault();
          void loadedWorkspaceManager?.saveNow(active.id);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const activeTab: OpenTab | null = useMemo(() => {
    if (!snapshot.activeTabId) return null;
    return snapshot.openTabs.find((t) => t.id === snapshot.activeTabId) ?? null;
  }, [snapshot.openTabs, snapshot.activeTabId]);

  const capabilities = useMemo(
    () => ({
      localDirectory: isLocalDirectorySupported(),
      opfs: isOPFSSupported(),
    }),
    [],
  );

  const openLocalFolder = useCallback(() => lazyWorkspaceManager.openLocalFolder(), []);
  const createBrowserProject = useCallback(
    (name: string, initialFiles?: Record<string, string>) =>
      lazyWorkspaceManager.createBrowserProject(name, initialFiles),
    [],
  );

  return {
    snapshot,
    activeTab,
    capabilities,
    manager: lazyWorkspaceManager,
    openLocalFolder,
    createBrowserProject,
  };
}
