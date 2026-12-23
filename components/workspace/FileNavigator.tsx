import React, { useMemo, useRef, useState } from 'react';
import type {
  OpenTab,
  RecentWorkspaceEntry,
  RecoveryDraft,
  WorkspaceNode,
} from '../../services/workspace/types';
import type {
  WorkspaceSettings,
  WorkspaceSnapshot,
} from '../../services/workspace/workspaceManager';
import { Button } from '../ui/Button';
import { Dropdown, DropdownItem } from '../ui/Dropdown';
import { XIcon } from '../icons/XIcon';
import { SettingsIcon } from '../icons/SettingsIcon';
import { SearchIcon } from '../icons/SearchIcon';

const FilePlusIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <path d="M14 2v6h6" />
    <path d="M12 18v-6" />
    <path d="M9 15h6" />
  </svg>
);

const FolderPlusIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
    <path d="M12 11v6" />
    <path d="M9 14h6" />
  </svg>
);

const RefreshIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </svg>
);

const PencilIcon: React.FC<{ className?: string }> = ({ className = 'w-3 h-3' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);

const TrashIcon: React.FC<{ className?: string }> = ({ className = 'w-3 h-3' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 6h18" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
  </svg>
);

const MoreHorizontalIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="5" cy="12" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
  </svg>
);

interface FileNavigatorProps {
  snapshot: WorkspaceSnapshot;
  capabilities: { localDirectory: boolean; opfs: boolean };
  currentEditorCode?: string;
  currentModelName?: string | null;
  onCloseSidebar: () => void;
  onOpenLocalFolder: () => Promise<boolean>;
  onCreateBrowserProject: (name: string, initialFiles?: Record<string, string>) => Promise<boolean>;
  onReconnectWorkspace: (entry: RecentWorkspaceEntry) => Promise<boolean>;
  onRemoveRecent: (entry: RecentWorkspaceEntry, deleteStorage?: boolean) => Promise<void>;
  onCloseWorkspace: () => Promise<void>;
  onRefreshTree: () => Promise<void>;
  onToggleDirectory: (dirPath: string) => Promise<void>;
  onOpenFile: (filePath: string) => Promise<void>;
  onCreateFile: (parentDir: string, fileName: string) => Promise<void>;
  onCreateFolder: (parentDir: string, folderName: string) => Promise<void>;
  onRenameEntry: (oldPath: string, newName: string) => Promise<void>;
  onDeleteEntry: (entryPath: string) => Promise<void>;
  onExportZip: () => Promise<void>;
  onImportZip: (file: File) => Promise<void>;
  onApplyRecoveryDraft: (draft: RecoveryDraft) => Promise<void>;
  onDismissRecoveryDraft: (draft: RecoveryDraft) => Promise<void>;
  onOpenFromUrl: (url: string) => Promise<void>;
  onUpdateSettings: (partial: Partial<WorkspaceSettings>) => void;
}

function getFileBadge(name: string): { label: string; colorClass: string } {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'bngl':
      return { label: 'BNG', colorClass: 'text-teal-600 dark:text-teal-400 bg-teal-50 dark:bg-teal-900/30' };
    case 'net':
    case 'ode':
      return { label: ext.toUpperCase(), colorClass: 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800' };
    case 'csv':
    case 'gdat':
    case 'cdat':
    case 'tsv':
      return { label: 'DAT', colorClass: 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/30' };
    case 'sbml':
    case 'xml':
      return { label: 'XML', colorClass: 'text-purple-600 dark:text-purple-400 bg-purple-50 dark:bg-purple-900/30' };
    case 'md':
      return { label: 'MD', colorClass: 'text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-900/30' };
    default:
      return { label: 'TXT', colorClass: 'text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800' };
  }
}

export function validateWorkspaceEntryName(rawName: string, kind: 'file' | 'folder'): string | null {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return kind === 'file' ? 'Enter a file name (e.g. model.bngl).' : 'Enter a folder name.';
  }
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('..')) {
    return 'Name cannot contain "..".';
  }
  if (/[\\/]/.test(trimmed)) {
    return 'Name cannot include "/" or "\\".';
  }
  return null;
}

function filterTree(nodes: WorkspaceNode[], query: string, bnglOnly: boolean): WorkspaceNode[] {
  const q = query.trim().toLowerCase();
  if (!q && !bnglOnly) return nodes;
  const out: WorkspaceNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'directory') {
      const filteredChildren = node.children ? filterTree(node.children, query, bnglOnly) : [];
      if ((!q && bnglOnly) || (q && node.name.toLowerCase().includes(q)) || filteredChildren.length > 0) {
        out.push({
          ...node,
          children: node.children ? filteredChildren : undefined,
        });
      }
    } else {
      const matchesExt = !bnglOnly || node.name.toLowerCase().endsWith('.bngl');
      const matchesQuery = !q || node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q);
      if (matchesExt && matchesQuery) {
        out.push(node);
      }
    }
  }
  return out;
}

export const FileNavigator: React.FC<FileNavigatorProps> = ({
  snapshot,
  capabilities,
  currentEditorCode,
  currentModelName,
  onCloseSidebar,
  onOpenLocalFolder,
  onCreateBrowserProject,
  onReconnectWorkspace,
  onRemoveRecent,
  onCloseWorkspace,
  onRefreshTree,
  onToggleDirectory,
  onOpenFile,
  onCreateFile,
  onCreateFolder,
  onRenameEntry,
  onDeleteEntry,
  onExportZip,
  onImportZip,
  onApplyRecoveryDraft,
  onDismissRecoveryDraft,
  onOpenFromUrl,
  onUpdateSettings,
}) => {
  const [filterText, setFilterText] = useState('');
  const [bnglOnly, setBnglOnly] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [isOpeningUrl, setIsOpeningUrl] = useState(false);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [seedWithCurrentModel, setSeedWithCurrentModel] = useState(true);

  const [inlineCreate, setInlineCreate] = useState<{
    kind: 'file' | 'folder';
    parentDir: string;
  } | null>(null);
  const [inlineCreateName, setInlineCreateName] = useState('');
  const [inlineCreateError, setInlineCreateError] = useState<string | null>(null);

  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [pendingDeletePath, setPendingDeletePath] = useState<string | null>(null);

  // Reset search/filter and transient inline edit state whenever the active workspace changes or closes.
  const currentWorkspaceId = snapshot.workspace?.id ?? null;
  const [prevWorkspaceId, setPrevWorkspaceId] = useState<string | null>(currentWorkspaceId);
  if (prevWorkspaceId !== currentWorkspaceId) {
    setPrevWorkspaceId(currentWorkspaceId);
    setFilterText('');
    setBnglOnly(false);
    setInlineCreate(null);
    setInlineCreateName('');
    setInlineCreateError(null);
    setRenamingPath(null);
    setRenameValue('');
    setRenameError(null);
    setPendingDeletePath(null);
  }

  const zipInputRef = useRef<HTMLInputElement>(null);

  const openTabsByPath = useMemo(() => {
    const map = new Map<string, OpenTab>();
    for (const tab of snapshot.openTabs) {
      if (!tab.isScratch && tab.path) {
        map.set(tab.path, tab);
      }
    }
    return map;
  }, [snapshot.openTabs]);

  const activeTabPath = useMemo(() => {
    const active = snapshot.openTabs.find((t) => t.id === snapshot.activeTabId);
    return active && !active.isScratch ? active.path : null;
  }, [snapshot.openTabs, snapshot.activeTabId]);

  const expandedSet = useMemo(() => new Set(snapshot.expandedDirs), [snapshot.expandedDirs]);
  const visibleTree = useMemo(
    () => filterTree(snapshot.tree, filterText, bnglOnly),
    [snapshot.tree, filterText, bnglOnly]
  );

  const handleSubmitOpenUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    setIsOpeningUrl(true);
    try {
      await onOpenFromUrl(trimmed);
      setUrlInput('');
    } finally {
      setIsOpeningUrl(false);
    }
  };

  const handleSubmitNewProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newProjectName.trim() || 'My BNG Project';
    let initialFiles: Record<string, string> | undefined;
    if (seedWithCurrentModel && currentEditorCode?.trim()) {
      const safeFile = `${(currentModelName || 'model').replace(/[^a-zA-Z0-9_-]+/g, '_')}.bngl`;
      initialFiles = { [safeFile]: currentEditorCode };
    }
    const ok = await onCreateBrowserProject(trimmed, initialFiles);
    if (ok) {
      setIsCreatingProject(false);
      setNewProjectName('');
    }
  };

  const handleSubmitInlineCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inlineCreate) return;
    const validationError = validateWorkspaceEntryName(inlineCreateName, inlineCreate.kind);
    if (validationError) {
      setInlineCreateError(validationError);
      return;
    }
    const raw = inlineCreateName.trim();
    setInlineCreateError(null);
    if (inlineCreate.kind === 'file') {
      const fileName = raw.includes('.') ? raw : `${raw}.bngl`;
      await onCreateFile(inlineCreate.parentDir, fileName);
    } else {
      await onCreateFolder(inlineCreate.parentDir, raw);
    }
    setInlineCreate(null);
    setInlineCreateName('');
  };

  const handleSubmitRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingPath) return;
    const validationError = validateWorkspaceEntryName(renameValue, 'file');
    if (validationError) {
      setRenameError(validationError);
      return;
    }
    const trimmed = renameValue.trim();
    const target = renamingPath;
    setRenamingPath(null);
    setRenameError(null);
    await onRenameEntry(target, trimmed);
  };

  const renderNodes = (nodes: WorkspaceNode[], depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      const isDir = node.kind === 'directory';
      const isExpanded = isDir && expandedSet.has(node.path);
      const openTab = !isDir ? openTabsByPath.get(node.path) : undefined;
      const isActive = !isDir && activeTabPath === node.path;
      const isRenaming = renamingPath === node.path;
      const badge = !isDir ? getFileBadge(node.name) : null;

      return (
        <div key={node.path}>
          <div
            className={`group flex items-center gap-1.5 rounded px-2 py-1 text-xs transition-colors cursor-pointer select-none ${
              isActive
                ? 'bg-teal-50 dark:bg-teal-900/30 text-teal-800 dark:text-teal-200 font-semibold'
                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => {
              if (isRenaming) return;
              if (isDir) {
                void onToggleDirectory(node.path);
              } else {
                void onOpenFile(node.path);
              }
            }}
          >
            {isDir ? (
              <svg
                className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M9 18l6-6-6-6" />
              </svg>
            ) : (
              <span
                className={`px-1 py-0.5 rounded text-[9px] font-bold tracking-tight shrink-0 ${badge?.colorClass ?? ''}`}
              >
                {badge?.label}
              </span>
            )}

            {isRenaming ? (
              <form onSubmit={handleSubmitRename} className="flex-1 min-w-0" onClick={(e) => e.stopPropagation()}>
                <input
                  autoFocus
                  aria-label={`New name for ${node.name}`}
                  aria-invalid={Boolean(renameError) || undefined}
                  value={renameValue}
                  onChange={(e) => {
                    setRenameValue(e.target.value);
                    if (renameError) setRenameError(null);
                  }}
                  onBlur={() => {
                    setRenamingPath(null);
                    setRenameError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setRenamingPath(null);
                      setRenameError(null);
                    }
                  }}
                  className={`w-full rounded border bg-white dark:bg-slate-900 px-1.5 py-0.5 text-xs focus:outline-none ${
                    renameError ? 'border-red-500' : 'border-teal-500'
                  }`}
                />
                {renameError && (
                  <p role="alert" className="mt-0.5 text-[10px] text-red-600 dark:text-red-400">
                    {renameError}
                  </p>
                )}
              </form>
            ) : (
              <span className="truncate flex-1" title={node.path}>
                {node.name}
              </span>
            )}

            {openTab?.saveState === 'dirty' && (
              <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" title="Unsaved changes" />
            )}
            {openTab?.saveState === 'conflict' && (
              <span className="text-[10px] font-bold text-rose-500 shrink-0" title="File conflict">
                !
              </span>
            )}

            {!snapshot.workspace?.readOnly && !isRenaming && (
              <div
                className="hidden group-hover:flex items-center gap-0.5 shrink-0"
                onClick={(e) => e.stopPropagation()}
              >
                {isDir && (
                  <button
                    type="button"
                    title="New file in folder"
                    aria-label="New file in folder"
                    onClick={() => {
                      if (!isExpanded) void onToggleDirectory(node.path);
                      setInlineCreate({ kind: 'file', parentDir: node.path });
                      setInlineCreateName('');
                      setInlineCreateError(null);
                    }}
                    className="rounded p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700"
                  >
                    <FilePlusIcon className="w-3 h-3" />
                  </button>
                )}
                <button
                  type="button"
                  title="Rename"
                  aria-label={`Rename ${node.name}`}
                  onClick={() => {
                    setRenamingPath(node.path);
                    setRenameValue(node.name);
                    setRenameError(null);
                  }}
                  className="rounded p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700"
                >
                  <PencilIcon />
                </button>
                <button
                  type="button"
                  title="Delete"
                  aria-label={`Delete ${node.name}`}
                  onClick={() => {
                    setInlineCreate(null);
                    setInlineCreateError(null);
                    setRenamingPath(null);
                    setRenameError(null);
                    setPendingDeletePath(node.path);
                  }}
                  className="rounded p-1 text-rose-500 hover:bg-rose-100 dark:hover:bg-rose-900/40"
                >
                  <TrashIcon />
                </button>
              </div>
            )}
          </div>

          {pendingDeletePath === node.path && (
            <div
              role="alert"
              className="mx-2 my-1 rounded border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-2 py-1.5 text-[11px] text-rose-800 dark:text-rose-200 flex items-center justify-between gap-2"
            >
              <span className="truncate">Delete &ldquo;{node.name}&rdquo;?</span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setPendingDeletePath(null);
                    void onDeleteEntry(node.path);
                  }}
                  className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-700"
                >
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setPendingDeletePath(null)}
                  className="rounded px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300 hover:bg-rose-100 dark:hover:bg-rose-900/40"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {isDir && inlineCreate && inlineCreate.parentDir === node.path && (
            <form
              onSubmit={handleSubmitInlineCreate}
              className="px-2 py-1 space-y-1"
              style={{ paddingLeft: `${22 + depth * 14}px` }}
            >
              <input
                autoFocus
                aria-label={inlineCreate.kind === 'file' ? 'New file name' : 'New folder name'}
                aria-invalid={Boolean(inlineCreateError) || undefined}
                placeholder={inlineCreate.kind === 'file' ? 'model.bngl' : 'folder-name'}
                value={inlineCreateName}
                onChange={(e) => {
                  setInlineCreateName(e.target.value);
                  if (inlineCreateError) setInlineCreateError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setInlineCreate(null);
                    setInlineCreateError(null);
                  }
                }}
                className={`w-full rounded border bg-white dark:bg-slate-900 px-2 py-0.5 text-xs focus:outline-none ${
                  inlineCreateError ? 'border-red-500' : 'border-teal-500'
                }`}
              />
              {inlineCreateError && (
                <p role="alert" className="text-[10px] text-red-600 dark:text-red-400">
                  {inlineCreateError}
                </p>
              )}
            </form>
          )}

          {isDir && isExpanded && node.children && renderNodes(node.children, depth + 1)}
        </div>
      );
    });
  };

  return (
    <aside
      aria-label="Project file navigator"
      className="flex h-full w-64 shrink-0 flex-col border-r border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 overflow-hidden"
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 px-3 py-2.5">
        <div className="min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Explorer
          </div>
          {snapshot.workspace && (
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100" title={snapshot.workspace.name}>
                {snapshot.workspace.name}
              </span>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                  snapshot.workspace.readOnly
                    ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                    : snapshot.workspace.kind === 'local-directory'
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
                      : 'bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300'
                }`}
              >
                {snapshot.workspace.readOnly
                  ? 'Read-only'
                  : snapshot.workspace.kind === 'local-directory'
                    ? 'Disk'
                    : 'Browser'}
              </span>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onCloseSidebar}
          title="Hide Explorer (Cmd/Ctrl+B)"
          aria-label="Hide Explorer"
          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <XIcon className="w-4 h-4" />
        </button>
      </div>

      {/* Body */}
      {!snapshot.workspace ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-4">
          {/* 1-click Reconnect Banner for persisted local folder */}
          {snapshot.pendingReconnect && (
            <div className="rounded-md border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-900/20 p-3 space-y-2">
              <div className="text-xs font-semibold text-teal-900 dark:text-teal-200">
                Reconnect previous folder
              </div>
              <p className="text-[11px] text-teal-800/80 dark:text-teal-300/80">
                Browser security requires a click to resume auto-save for{' '}
                <strong className="font-semibold">{snapshot.pendingReconnect.name}</strong>.
              </p>
              <Button
                className="w-full h-8 text-xs"
                onClick={() => void onReconnectWorkspace(snapshot.pendingReconnect!)}
              >
                Reconnect “{snapshot.pendingReconnect.name}”
              </Button>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Connect a project folder so your <code className="font-mono">.bngl</code> models auto-save and stay organized like an IDE.
            </p>

            {capabilities.localDirectory ? (
              <Button className="w-full h-9 text-xs font-semibold" onClick={() => void onOpenLocalFolder()}>
                Open Local Folder…
              </Button>
            ) : (
              <div className="rounded border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-900/20 p-2 text-[11px] text-amber-800 dark:text-amber-200">
                Direct local folder access requires Chrome or Edge. Use a persistent <strong>Browser Project</strong> below and export as ZIP anytime.
              </div>
            )}

            {capabilities.opfs && !isCreatingProject && (
              <Button
                variant="subtle"
                className="w-full h-9 text-xs font-medium"
                onClick={() => setIsCreatingProject(true)}
              >
                New Browser Project (OPFS)
              </Button>
            )}

            {isCreatingProject && (
              <form
                onSubmit={handleSubmitNewProject}
                className="rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-2.5 space-y-2"
              >
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  Project Name
                </label>
                <input
                  autoFocus
                  type="text"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="egfr-signaling"
                  className="w-full rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1 text-xs focus:border-teal-500 focus:outline-none"
                />
                {currentEditorCode?.trim() && (
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={seedWithCurrentModel}
                      onChange={(e) => setSeedWithCurrentModel(e.target.checked)}
                    />
                    Include current editor model
                  </label>
                )}
                <div className="flex gap-1.5">
                  <Button type="submit" className="flex-1 h-7 text-xs">
                    Create
                  </Button>
                  <Button
                    type="button"
                    variant="subtle"
                    className="h-7 text-xs px-2"
                    onClick={() => setIsCreatingProject(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </div>

          {/* Open from URL (yEd Live-inspired: e.g. raw GitHub BNGL link) */}
          <form onSubmit={handleSubmitOpenUrl} className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-1.5">
            <label htmlFor="workspace-open-url" className="block text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Open From URL
            </label>
            <div className="flex gap-1">
              <input
                id="workspace-open-url"
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://raw.githubusercontent.com/…/model.bngl"
                className="flex-1 min-w-0 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-xs focus:border-teal-500 focus:outline-none"
              />
              <Button type="submit" variant="subtle" disabled={isOpeningUrl || !urlInput.trim()} className="h-7 px-2 text-xs shrink-0">
                {isOpeningUrl ? '…' : 'Open'}
              </Button>
            </div>
          </form>

          {/* Recent Workspaces */}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Recent Projects
            </div>
            {snapshot.recentWorkspaces.length === 0 ? (
              <div className="rounded border border-dashed border-slate-200 dark:border-slate-700 px-2.5 py-3 text-center text-[11px] text-slate-600 dark:text-slate-300">
                No recently opened projects yet.
              </div>
            ) : (
              <div className="space-y-1">
                {snapshot.recentWorkspaces.map((entry) => (
                  <div
                    key={entry.id}
                    className="group flex items-center justify-between gap-1 rounded px-2 py-1.5 text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <button
                      type="button"
                      onClick={() => void onReconnectWorkspace(entry)}
                      className="flex-1 min-w-0 text-left flex items-center gap-1.5"
                    >
                      <span className="truncate font-medium text-slate-700 dark:text-slate-200">
                        {entry.name}
                      </span>
                      <span className="shrink-0 text-[9px] uppercase text-slate-600 dark:text-slate-300">
                        {entry.kind === 'local-directory' ? 'Disk' : 'OPFS'}
                      </span>
                    </button>
                    <button
                      type="button"
                      title="Remove from recents"
                      onClick={() => void onRemoveRecent(entry, entry.kind === 'opfs')}
                      className="opacity-0 group-hover:opacity-100 rounded p-0.5 text-slate-400 hover:text-rose-500"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Workspace Toolbar */}
          <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-700 px-2.5 py-1.5 bg-slate-50/70 dark:bg-slate-800/40">
            {!snapshot.workspace.readOnly && (
              <>
                <button
                  type="button"
                  title="New BNGL file"
                  aria-label="New file"
                  onClick={() => {
                    setInlineCreate({ kind: 'file', parentDir: '' });
                    setInlineCreateName('');
                    setInlineCreateError(null);
                  }}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors"
                >
                  <FilePlusIcon />
                  <span>File</span>
                </button>
                <button
                  type="button"
                  title="New folder"
                  aria-label="New folder"
                  onClick={() => {
                    setInlineCreate({ kind: 'folder', parentDir: '' });
                    setInlineCreateName('');
                    setInlineCreateError(null);
                  }}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors"
                >
                  <FolderPlusIcon />
                  <span>Folder</span>
                </button>
              </>
            )}
            <div className="ml-auto flex items-center gap-0.5">
              <button
                type="button"
                title="Refresh file tree"
                aria-label="Refresh file tree"
                onClick={() => void onRefreshTree()}
                className="rounded p-1.5 text-slate-500 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors"
              >
                <RefreshIcon />
              </button>
              {snapshot.workspace.kind === 'opfs' && (
                <>
                  <Dropdown
                    align="right"
                    trigger={
                      <button
                        type="button"
                        title="Project archive actions"
                        aria-label="Project archive actions"
                        className="rounded p-1.5 text-slate-500 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors"
                      >
                        <MoreHorizontalIcon />
                      </button>
                    }
                  >
                    <DropdownItem onClick={() => zipInputRef.current?.click()}>
                      Import ZIP into project…
                    </DropdownItem>
                    <DropdownItem onClick={() => void onExportZip()}>
                      Export project as ZIP
                    </DropdownItem>
                  </Dropdown>
                  <input
                    ref={zipInputRef}
                    type="file"
                    accept=".zip"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void onImportZip(file);
                      e.target.value = '';
                    }}
                  />
                </>
              )}
            </div>
          </div>

          {/* Filter Input + .bngl toggle + Settings toggle */}
          <div className="px-2.5 py-2 border-b border-slate-100 dark:border-slate-800 space-y-1.5">
            <div className="flex items-center gap-1">
              <div className="relative flex-1 min-w-0">
                <SearchIcon className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter files…"
                  aria-label="Filter files"
                  className="w-full rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 pl-7 pr-6 py-1 text-xs focus:border-teal-500 focus:outline-none"
                />
                {filterText && (
                  <button
                    type="button"
                    onClick={() => setFilterText('')}
                    aria-label="Clear file filter"
                    title="Clear file filter"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded px-1 text-[10px] text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    ✕
                  </button>
                )}
              </div>
              <button
                type="button"
                title="Show .bngl files only"
                aria-pressed={bnglOnly}
                onClick={() => setBnglOnly((prev) => !prev)}
                className={`rounded border px-1.5 py-1 text-[10px] font-bold shrink-0 transition-colors ${
                  bnglOnly
                    ? 'border-teal-500 bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                .bngl
              </button>
              <button
                type="button"
                title="Workspace & Autosave Settings"
                aria-label="Workspace & Autosave Settings"
                aria-pressed={showSettings}
                onClick={() => setShowSettings((prev) => !prev)}
                className={`rounded border p-1 shrink-0 transition-colors ${
                  showSettings
                    ? 'border-teal-500 bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <SettingsIcon className="w-3.5 h-3.5" />
              </button>
            </div>

            {showSettings && (
              <div className="rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-2 space-y-1.5 text-[11px]">
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="text-slate-700 dark:text-slate-200">Auto-save edits</span>
                  <input
                    type="checkbox"
                    checked={snapshot.settings.autoSaveEnabled}
                    onChange={(e) => onUpdateSettings({ autoSaveEnabled: e.target.checked })}
                  />
                </label>
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="text-slate-700 dark:text-slate-200">Save toast notifications</span>
                  <input
                    type="checkbox"
                    checked={snapshot.settings.notifyOnSave}
                    onChange={(e) => onUpdateSettings({ notifyOnSave: e.target.checked })}
                  />
                </label>
              </div>
            )}
          </div>

          {/* Recovery Drafts Banner */}
          {snapshot.recoveryDrafts.length > 0 && (
            <div className="mx-2 mt-2 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-2 space-y-1.5">
              <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                Unsaved draft{snapshot.recoveryDrafts.length > 1 ? 's' : ''} found
              </div>
              {snapshot.recoveryDrafts.map((draft) => (
                <div key={draft.key} className="flex items-center justify-between gap-1 text-[11px]">
                  <span className="truncate text-amber-900 dark:text-amber-100" title={draft.path}>
                    {draft.path}
                  </span>
                  <div className="flex gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void onApplyRecoveryDraft(draft)}
                      className="rounded bg-amber-600 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-amber-700"
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDismissRecoveryDraft(draft)}
                      className="rounded px-1 py-0.5 text-[10px] text-amber-700 dark:text-amber-300 hover:bg-amber-200/60"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* File Tree */}
          <div className="flex-1 overflow-y-auto px-1.5 py-2 space-y-0.5">
            {inlineCreate && inlineCreate.parentDir === '' && (
              <form onSubmit={handleSubmitInlineCreate} className="px-2 py-1 space-y-1">
                <input
                  autoFocus
                  aria-label={inlineCreate.kind === 'file' ? 'New file name' : 'New folder name'}
                  aria-invalid={Boolean(inlineCreateError) || undefined}
                  placeholder={inlineCreate.kind === 'file' ? 'model.bngl' : 'folder-name'}
                  value={inlineCreateName}
                  onChange={(e) => {
                    setInlineCreateName(e.target.value);
                    if (inlineCreateError) setInlineCreateError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setInlineCreate(null);
                      setInlineCreateError(null);
                    }
                  }}
                  className={`w-full rounded border bg-white dark:bg-slate-900 px-2 py-0.5 text-xs focus:outline-none ${
                    inlineCreateError ? 'border-red-500' : 'border-teal-500'
                  }`}
                />
                {inlineCreateError && (
                  <p role="alert" className="text-[10px] text-red-600 dark:text-red-400">
                    {inlineCreateError}
                  </p>
                )}
              </form>
            )}

            {visibleTree.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
                <p>
                  {snapshot.isLoadingTree
                    ? 'Loading files…'
                    : filterText.trim()
                      ? 'No matching files'
                      : bnglOnly
                        ? 'No .bngl files in this view'
                        : 'Empty folder'}
                </p>
                {!snapshot.isLoadingTree && (filterText.trim() || bnglOnly) && (
                  <button
                    type="button"
                    onClick={() => {
                      setFilterText('');
                      setBnglOnly(false);
                    }}
                    className="text-[11px] font-medium text-teal-600 hover:underline dark:text-teal-400"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              renderNodes(visibleTree)
            )}
          </div>

          {/* Footer */}
          <div className="border-t border-slate-200 dark:border-slate-700 px-2.5 py-2 flex items-center justify-between text-[11px]">
            <button
              type="button"
              onClick={() => void onCloseWorkspace()}
              className="text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
            >
              Close Project
            </button>
            {capabilities.localDirectory && (
              <button
                type="button"
                onClick={() => void onOpenLocalFolder()}
                className="text-teal-600 hover:text-teal-700 dark:text-teal-400 font-medium"
              >
                Switch Folder
              </button>
            )}
          </div>
        </>
      )}
    </aside>
  );
};
