import React, { useState } from 'react';
import type { OpenTab } from '../../services/workspace/types';

interface EditorTabBarProps {
  tabs: OpenTab[];
  activeTabId: string | null;
  hasWritableWorkspace: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onSaveNow: (tabId: string) => void;
  onSaveScratchToProject: (tabId: string, targetPath: string) => void;
  onUnlockReadOnly: (tabId: string) => void;
}

function getSavePill(tab: OpenTab): { label: string; className: string; title: string } {
  switch (tab.saveState) {
    case 'saved':
      return {
        label: 'Saved',
        className:
          'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-900/30 border-emerald-200 dark:border-emerald-800/50',
        title: tab.path ? `Auto-saved to ${tab.path}` : 'Saved',
      };
    case 'saving':
      return {
        label: 'Saving…',
        className:
          'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700',
        title: 'Writing changes to disk',
      };
    case 'dirty':
      return {
        label: 'Unsaved',
        className:
          'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/30 border-amber-200 dark:border-amber-800/50 cursor-pointer hover:bg-amber-100 dark:hover:bg-amber-900/50',
        title: 'Click or press Cmd/Ctrl+S to save immediately',
      };
    case 'conflict':
      return {
        label: 'Conflict',
        className:
          'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-900/30 border-rose-200 dark:border-rose-800/50',
        title: 'File was modified externally; auto-save paused',
      };
    case 'error':
      return {
        label: 'Save Error',
        className:
          'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-900/30 border-rose-200 dark:border-rose-800/50 cursor-pointer',
        title: tab.saveError || 'Failed to save file',
      };
    case 'readonly':
      return {
        label: 'Read-only',
        className:
          'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700',
        title: 'File is read-only',
      };
    case 'scratch':
    default:
      return {
        label: 'Scratch',
        className:
          'text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-900/30 border-indigo-200 dark:border-indigo-800/50',
        title: 'Detached scratch buffer (not bound to disk)',
      };
  }
}

export const EditorTabBar: React.FC<EditorTabBarProps> = ({
  tabs,
  activeTabId,
  hasWritableWorkspace,
  onSelectTab,
  onCloseTab,
  onSaveNow,
  onSaveScratchToProject,
  onUnlockReadOnly,
}) => {
  const [savingScratchId, setSavingScratchId] = useState<string | null>(null);
  const [targetFileName, setTargetFileName] = useState('');

  if (tabs.length === 0) return null;

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const pill = activeTab ? getSavePill(activeTab) : null;

  const handleConfirmSaveScratch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!savingScratchId) return;
    const raw = targetFileName.trim();
    if (!raw) {
      setSavingScratchId(null);
      return;
    }
    const finalName = raw.includes('.') ? raw : `${raw}.bngl`;
    onSaveScratchToProject(savingScratchId, finalName);
    setSavingScratchId(null);
    setTargetFileName('');
  };

  return (
    <div className="flex flex-col border-b border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/60 rounded-t-md">
      <div className="flex items-center justify-between gap-2 px-1.5 py-1">
        {/* Scrollable Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto min-w-0 flex-1 scrollbar-none" role="tablist">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                onClick={() => onSelectTab(tab.id)}
                title={tab.path ?? `${tab.title} (Scratch)`}
                className={`group flex items-center gap-1.5 rounded px-2.5 py-1 text-xs cursor-pointer select-none shrink-0 max-w-[180px] transition-colors ${
                  isActive
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-semibold shadow-sm ring-1 ring-slate-200 dark:ring-slate-700'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-700/50'
                }`}
              >
                {tab.isScratch && (
                  <span className="text-[9px] font-bold uppercase text-indigo-500 shrink-0">
                    TMP
                  </span>
                )}
                <span className="truncate">{tab.title}</span>
                {tab.saveState === 'dirty' && (
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" title="Unsaved changes" />
                )}
                {tab.saveState === 'conflict' && (
                  <span className="text-[10px] font-black text-rose-500 shrink-0" title="Conflict">
                    !
                  </span>
                )}
                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  className="ml-0.5 rounded p-0.5 text-slate-400 opacity-60 group-hover:opacity-100 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>

        {/* Save Status & Quick Actions */}
        {activeTab && pill && (
          <div className="flex items-center gap-1.5 shrink-0">
            {activeTab.isScratch && hasWritableWorkspace && savingScratchId !== activeTab.id && (
              <button
                type="button"
                onClick={() => {
                  const base = activeTab.title.replace(/\.bngl$/i, '').replace(/[^a-zA-Z0-9_-]+/g, '_');
                  setTargetFileName(`${base || 'model'}.bngl`);
                  setSavingScratchId(activeTab.id);
                }}
                className="rounded px-2 py-0.5 text-[10px] font-semibold bg-teal-600 text-white hover:bg-teal-700 transition-colors"
              >
                Save to Project
              </button>
            )}

            {activeTab.readOnly && !activeTab.tooLarge && hasWritableWorkspace && (
              <button
                type="button"
                onClick={() => onUnlockReadOnly(activeTab.id)}
                className="rounded px-1.5 py-0.5 text-[10px] font-semibold border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
              >
                Unlock
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (activeTab.saveState === 'dirty' || activeTab.saveState === 'error') {
                  onSaveNow(activeTab.id);
                }
              }}
              title={pill.title}
              className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${pill.className}`}
            >
              {pill.label}
            </button>
          </div>
        )}
      </div>

      {/* Inline "Save Scratch to Project" path prompt */}
      {savingScratchId && (
        <form
          onSubmit={handleConfirmSaveScratch}
          className="flex items-center gap-2 border-t border-slate-200 dark:border-slate-700 bg-teal-50/60 dark:bg-teal-900/20 px-2.5 py-1.5 text-xs"
        >
          <span className="text-[11px] font-medium text-teal-900 dark:text-teal-200 shrink-0">
            Save path:
          </span>
          <input
            autoFocus
            value={targetFileName}
            onChange={(e) => setTargetFileName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSavingScratchId(null);
            }}
            placeholder="models/my_model.bngl"
            className="flex-1 rounded border border-teal-400 bg-white dark:bg-slate-900 px-2 py-0.5 text-xs focus:outline-none"
          />
          <button
            type="submit"
            className="rounded bg-teal-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-teal-700"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setSavingScratchId(null)}
            className="rounded px-1.5 py-0.5 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
          >
            Cancel
          </button>
        </form>
      )}
    </div>
  );
};
