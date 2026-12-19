import React, { useState, useEffect } from 'react';
import { useTheme } from '../hooks/useTheme';
import { MoonIcon } from './icons/MoonIcon';
import { SunIcon } from './icons/SunIcon';
import { EmailIcon } from './icons/EmailIcon';
import { ShareButton } from './ShareButton';
import { QuestionMarkCircleIcon } from './icons/QuestionMarkCircleIcon';
import { BookOpenIcon } from './icons/BookOpenIcon';
import { InfoIcon } from './icons/InfoIcon';

interface HeaderProps {
  onAboutClick: (focus?: string) => void;
  code?: string;
  modelName?: string | null;
  modelId?: string | null;
  onModelNameChange?: (name: string | null) => void;
  viewMode: 'code' | 'design';
  onViewModeChange: (mode: 'code' | 'design') => void;
  isExplorerOpen?: boolean;
  onToggleExplorer?: () => void;
  workspaceName?: string | null;
  hasPendingReconnect?: boolean;
  activeDocumentTitle?: string | null;
  activeDocumentDirty?: boolean;
  onRenameActiveDocument?: (newTitle: string) => void;
}

export const Header: React.FC<HeaderProps> = ({
  onAboutClick,
  code,
  modelName,
  modelId,
  onModelNameChange,
  viewMode,
  onViewModeChange,
  isExplorerOpen,
  onToggleExplorer,
  workspaceName,
  hasPendingReconnect,
  activeDocumentTitle,
  activeDocumentDirty,
  onRenameActiveDocument,
}) => {
  const [theme, toggleTheme] = useTheme();
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');

  const displayTitle = activeDocumentTitle || modelName || 'Untitled.bngl';

  useEffect(() => {
    document.title = `${activeDocumentDirty ? '● ' : ''}${displayTitle} — BNG Playground`;
  }, [displayTitle, activeDocumentDirty]);

  const commitTitleRename = () => {
    setIsEditingTitle(false);
    const trimmed = draftTitle.trim();
    if (!trimmed || trimmed === displayTitle) return;
    if (onRenameActiveDocument) {
      onRenameActiveDocument(trimmed);
    } else if (onModelNameChange) {
      onModelNameChange(trimmed.replace(/\.bngl$/i, ''));
    }
  };

  return (
    <>
      <header role="banner" className="bg-white dark:bg-slate-800 border-b border-stone-200 dark:border-slate-700 shadow-sm sticky top-0 z-40">
        <div className="container mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-3 py-3.5 lg:flex-row lg:items-center lg:justify-between">
            {/* Logo + Title */}
            <div className="flex items-center gap-3">
              <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded bg-white dark:bg-slate-900 shadow-sm ring-1 ring-slate-200 dark:ring-slate-600">
                <img
                  src={`${import.meta.env.BASE_URL}logo.png`}
                  alt="BioNetGen Visualizer logo"
                  className="h-full w-full object-contain object-center"
                  loading="lazy"
                />
              </div>

              <div className="flex flex-col md:flex-row md:items-baseline md:gap-3">
                <h1 className="text-2xl font-semibold leading-tight text-slate-800 dark:text-slate-100">
                  BNG Playground
                </h1>

                {/* Subtle Mode Switcher */}
                <div role="group" aria-label="View mode" className="flex border border-slate-200 dark:border-slate-700 rounded overflow-hidden">
                  <button
                    onClick={() => onViewModeChange('code')}
                    aria-pressed={viewMode === 'code'}
                    className={`px-4 py-1.5 text-sm font-medium transition-colors ${viewMode === 'code'
                      ? 'bg-slate-100 dark:bg-slate-800/50 text-teal-700 dark:text-teal-400'
                      : 'text-slate-500 dark:text-slate-300 hover:text-slate-700 dark:hover:text-slate-100'
                      }`}
                  >
                    Code
                  </button>
                  <div className="w-px bg-slate-200 dark:bg-slate-700" />
                  <button
                    onClick={() => onViewModeChange('design')}
                    aria-pressed={viewMode === 'design'}
                    className={`px-4 py-1.5 text-sm font-medium transition-colors ${viewMode === 'design'
                      ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300'
                      : 'text-slate-500 dark:text-slate-300 hover:text-slate-700 dark:hover:text-slate-100'
                      }`}
                  >
                    Designer Mode
                  </button>
                </div>

                {onToggleExplorer && (
                  <button
                    type="button"
                    onClick={onToggleExplorer}
                    aria-pressed={Boolean(isExplorerOpen)}
                    title="Toggle Project Explorer (Cmd/Ctrl+B)"
                    className={`relative inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-sm font-medium transition-colors ${
                      isExplorerOpen
                        ? 'border-teal-500/60 bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700/60'
                    }`}
                  >
                    <svg
                      className="w-4 h-4 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.75}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
                    </svg>
                    <span className="max-w-[140px] truncate">{workspaceName || 'Explorer'}</span>
                    {hasPendingReconnect && !workspaceName && (
                      <span
                        className="w-2 h-2 rounded-full bg-teal-500"
                        title="Previous project ready to reconnect"
                      />
                    )}
                  </button>
                )}

                {/* Inline editable document title (yEd Live-inspired) */}
                <div className="hidden xl:flex items-center gap-1.5 border-l border-slate-200 dark:border-slate-700 pl-3">
                  {isEditingTitle ? (
                    <input
                      autoFocus
                      aria-label="Rename document"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onBlur={commitTitleRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitTitleRename();
                        if (e.key === 'Escape') setIsEditingTitle(false);
                      }}
                      className="w-44 rounded border border-teal-500 bg-white dark:bg-slate-900 px-2 py-0.5 text-sm font-medium text-slate-800 dark:text-slate-100 focus:outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftTitle(displayTitle);
                        setIsEditingTitle(true);
                      }}
                      title="Click to rename active model"
                      className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700/60 max-w-[200px]"
                    >
                      {activeDocumentDirty && (
                        <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" title="Unsaved changes" />
                      )}
                      <span className="truncate">{displayTitle}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Actions */}
            <div aria-label="Main navigation" className="flex w-full flex-wrap items-center justify-end gap-1 sm:gap-2 lg:w-auto">
              {code && (
                <div className="flex items-center gap-1 mr-1">
                  <ShareButton
                    code={code}
                    modelName={modelName}
                    modelId={modelId}
                    onModelNameChange={onModelNameChange}
                  />
                </div>
              )}

              <button
                type="button"
                onClick={() => onAboutClick('bngl')}
                className="rounded p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                title="BNGL Syntax Guide"
                aria-label="BNGL Syntax Guide"
              >
                <BookOpenIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => onAboutClick()}
                className="rounded p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                title="About BNG Playground"
                aria-label="About BNG Playground"
              >
                <InfoIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => window.open('mailto:bionetgen.main@gmail.com?subject=BNG%20Playground%20Question')}
                className="rounded p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                title="Contact Us"
                aria-label="Contact Us"
              >
                <EmailIcon className="h-5 w-5" />
              </button>

              <a
                href="https://bionetgen.org"
                target="_blank"
                rel="noopener noreferrer"
                className="rounded p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                title="Help & Resources — BioNetGen website"
                aria-label="Help & Resources"
              >
                <QuestionMarkCircleIcon className="h-5 w-5" />
              </a>

              {/* Theme Toggle */}
              <button
                onClick={toggleTheme}
                className="p-2 rounded text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:bg-slate-800/50 dark:hover:bg-slate-700 hover:text-amber-500 transition-colors"
                aria-label="Toggle theme"
              >
                {theme === 'light' ? <MoonIcon className="w-5 h-5" /> : <SunIcon className="w-5 h-5" />}
              </button>
            </div>
          </div>
        </div>

      </header>
    </>
  );
};
