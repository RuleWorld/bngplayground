import { useEffect, useState, useCallback, useMemo } from 'react';
import {
  workspaceManager,
  type WorkspaceNotice,
  type WorkspaceSnapshot,
} from '../../services/workspace/workspaceManager';
import { isLocalDirectorySupported } from '../../services/workspace/providers/localDirectoryProvider';
import { isOPFSSupported } from '../../services/workspace/providers/opfsWorkspaceProvider';
import type { OpenTab } from '../../services/workspace/types';

export interface UseWorkspaceOptions {
  onNotice?: (notice: WorkspaceNotice) => void;
}

export function useWorkspace(options?: UseWorkspaceOptions) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot>(() => workspaceManager.getSnapshot());

  useEffect(() => {
    const unsub = workspaceManager.subscribe(setSnapshot);
    void workspaceManager.initialize();
    return unsub;
  }, []);

  useEffect(() => {
    if (!options?.onNotice) return;
    return workspaceManager.onNotice(options.onNotice);
  }, [options?.onNotice]);

  // Warn on tab close ONLY when a bound file has unsaved disk writes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (workspaceManager.hasUnsavedDiskChanges()) {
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
        const active = workspaceManager.getActiveTab();
        if (active && !active.isScratch && !active.readOnly) {
          e.preventDefault();
          void workspaceManager.saveNow(active.id);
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
    []
  );

  const openLocalFolder = useCallback(() => workspaceManager.openLocalFolder(), []);
  const createBrowserProject = useCallback(
    (name: string, initialFiles?: Record<string, string>) =>
      workspaceManager.createBrowserProject(name, initialFiles),
    []
  );

  return {
    snapshot,
    activeTab,
    capabilities,
    manager: workspaceManager,
    openLocalFolder,
    createBrowserProject,
  };
}
