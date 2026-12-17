import type { FileSystemProvider } from './types';
import { LocalDirectoryProvider } from './providers/localDirectoryProvider';

interface FileSystemObserverRecord {
  relativePathComponents?: string[];
  type: string;
}

interface FileSystemObserverInstance {
  observe(handle: FileSystemDirectoryHandle, options?: { recursive?: boolean }): Promise<void>;
  disconnect(): void;
}

interface WindowWithObserver extends Window {
  FileSystemObserver?: new (
    callback: (records: FileSystemObserverRecord[]) => void
  ) => FileSystemObserverInstance;
}

export interface WorkspaceWatcherOptions {
  pollIntervalMs?: number;
  onActiveFileCheck: () => void;
  onTreeChanged?: () => void;
}

/**
 * Hybrid external-edit detector:
 * - Uses experimental FileSystemObserver when available on Chromium + LocalDirectoryProvider.
 * - Always wires window focus, visibilitychange, and a lightweight interval poll on the active file
 *   so external edits (VS Code, git checkout, BNG2.pl) are caught reliably across browsers.
 */
export class WorkspaceWatcher {
  private readonly pollIntervalMs: number;
  private readonly onActiveFileCheck: () => void;
  private readonly onTreeChanged?: () => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private observer: FileSystemObserverInstance | null = null;
  private started = false;

  private readonly handleFocus = () => {
    this.onActiveFileCheck();
  };

  private readonly handleVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.onActiveFileCheck();
    }
  };

  constructor(options: WorkspaceWatcherOptions) {
    this.pollIntervalMs = options.pollIntervalMs ?? 2500;
    this.onActiveFileCheck = options.onActiveFileCheck;
    this.onTreeChanged = options.onTreeChanged;
  }

  start(provider: FileSystemProvider): void {
    this.stop();
    this.started = true;

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', this.handleFocus);
      document.addEventListener('visibilitychange', this.handleVisibility);

      // Try native FileSystemObserver on Chromium local folders
      const ObserverCtor = (window as WindowWithObserver).FileSystemObserver;
      if (ObserverCtor && provider instanceof LocalDirectoryProvider) {
        try {
          const obs = new ObserverCtor((records) => {
            if (!this.started) return;
            const relevant = records.some((r) => {
              const parts = r.relativePathComponents ?? [];
              return !parts.some((p) => p.endsWith('.crswap') || p === '.git');
            });
            if (relevant) {
              this.onActiveFileCheck();
              this.onTreeChanged?.();
            }
          });
          this.observer = obs;
          void obs.observe(provider.rootHandle, { recursive: true }).catch(() => {
            // Silently fall back to focus + interval polling
          });
        } catch {
          // Silently fall back to focus + interval polling
        }
      }
    }

    this.timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      this.onActiveFileCheck();
    }, this.pollIntervalMs);
  }

  stop(): void {
    this.started = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.observer) {
      try {
        this.observer.disconnect();
      } catch {
        // ignore
      }
      this.observer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', this.handleFocus);
      document.removeEventListener('visibilitychange', this.handleVisibility);
    }
  }
}
