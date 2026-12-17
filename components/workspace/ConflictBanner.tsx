import React, { useState } from 'react';
import type { ConflictInfo } from '../../services/workspace/types';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';

interface ConflictBannerProps {
  conflict: ConflictInfo;
  fileName: string;
  onKeepMine: () => void;
  onReloadFromDisk: () => void;
}

export const ConflictBanner: React.FC<ConflictBannerProps> = ({
  conflict,
  fileName,
  onKeepMine,
  onReloadFromDisk,
}) => {
  const [showDiff, setShowDiff] = useState(false);

  return (
    <>
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-900/30 px-3 py-2 text-xs text-rose-900 dark:text-rose-100"
      >
        <div>
          <strong>External change detected:</strong>{' '}
          <code className="font-mono">{fileName}</code> was modified on disk while you had unsaved edits. Auto-save is paused.
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowDiff(true)}
            className="rounded border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-semibold hover:bg-rose-100 dark:hover:bg-rose-900/50"
          >
            Compare
          </button>
          <button
            type="button"
            onClick={onKeepMine}
            className="rounded bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
          >
            Keep Mine
          </button>
          <button
            type="button"
            onClick={onReloadFromDisk}
            className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
          >
            Reload from Disk
          </button>
        </div>
      </div>

      <Modal
        isOpen={showDiff}
        onClose={() => setShowDiff(false)}
        title={`Compare Changes — ${fileName}`}
        size="3xl"
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="flex flex-col border border-slate-200 dark:border-slate-700 rounded overflow-hidden">
              <div className="bg-slate-100 dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                Your Editor Version ({conflict.localContent.split('\n').length} lines)
              </div>
              <pre className="p-3 text-xs font-mono overflow-auto max-h-96 bg-white dark:bg-slate-900 whitespace-pre-wrap">
                {conflict.localContent}
              </pre>
            </div>
            <div className="flex flex-col border border-slate-200 dark:border-slate-700 rounded overflow-hidden">
              <div className="bg-slate-100 dark:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                Disk Version ({conflict.diskContent.split('\n').length} lines)
              </div>
              <pre className="p-3 text-xs font-mono overflow-auto max-h-96 bg-white dark:bg-slate-900 whitespace-pre-wrap">
                {conflict.diskContent}
              </pre>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
            <Button variant="subtle" onClick={() => setShowDiff(false)}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setShowDiff(false);
                onReloadFromDisk();
              }}
            >
              Reload from Disk
            </Button>
            <Button
              onClick={() => {
                setShowDiff(false);
                onKeepMine();
              }}
            >
              Keep Mine &amp; Save
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
};
