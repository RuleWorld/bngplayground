import {
  type ConflictInfo,
  type FileStat,
  type FileSystemProvider,
  hashContent,
} from './types';

export interface AutoSaveBaseline {
  lastKnownMtime: number | null;
  lastKnownHash: string | null;
}

export interface AutoSaveCallbacks {
  getProvider: () => FileSystemProvider | null;
  getBaseline: (path: string) => AutoSaveBaseline | null;
  onSaving: (path: string) => void;
  onSaved: (path: string, content: string, stat: FileStat, hash: string) => void;
  onConflict: (conflict: ConflictInfo) => void;
  onError: (path: string, message: string) => void;
  onDraftPersist?: (path: string, content: string, baseMtime: number | null) => void;
}

interface PendingEntry {
  content: string;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Serialized, debounced auto-save controller.
 *
 * Preempts:
 * 1. 60Hz slider-drag thrashing via configurable debounce coalescing.
 * 2. Overlapping FileSystemWritableFileStream (.crswap) locks via a strict per-file async mutex.
 * 3. Clobbering external edits (VS Code / git checkout) via pre-write stat + content hash check.
 * 4. OS mtime clock skew by recording the post-write stat returned by the provider.
 */
export class AutoSaveController {
  private readonly debounceMs: number;
  private readonly callbacks: AutoSaveCallbacks;
  private pending = new Map<string, PendingEntry>();
  private inFlight = new Map<string, Promise<void>>();
  private queuedAfterFlight = new Map<string, string>();
  private pausedForConflict = new Set<string>();

  constructor(callbacks: AutoSaveCallbacks, options?: { debounceMs?: number }) {
    this.callbacks = callbacks;
    this.debounceMs = options?.debounceMs ?? 1000;
  }

  /** Schedule a debounced auto-save for `path`. */
  schedule(path: string, content: string): void {
    if (this.pausedForConflict.has(path)) {
      return;
    }

    const baseline = this.callbacks.getBaseline(path);
    this.callbacks.onDraftPersist?.(path, content, baseline?.lastKnownMtime ?? null);

    const existing = this.pending.get(path);
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }

    const timer = setTimeout(() => {
      const entry = this.pending.get(path);
      if (!entry) return;
      entry.timer = null;
      this.pending.delete(path);
      void this.enqueueWrite(path, entry.content, false);
    }, this.debounceMs);

    this.pending.set(path, { content, timer });
  }

  /** Immediately flush any pending write for `path` (e.g., on Cmd+S, blur, or tab switch). */
  async flush(path: string): Promise<void> {
    if (this.pausedForConflict.has(path)) {
      return;
    }
    const entry = this.pending.get(path);
    if (entry) {
      if (entry.timer) clearTimeout(entry.timer);
      this.pending.delete(path);
      await this.enqueueWrite(path, entry.content, false);
      return;
    }
    const active = this.inFlight.get(path);
    if (active) {
      await active;
    }
  }

  /** Flush all pending debounced writes across all files. */
  async flushAll(): Promise<void> {
    const paths = new Set<string>([...this.pending.keys(), ...this.inFlight.keys()]);
    await Promise.all([...paths].map((p) => this.flush(p)));
  }

  /** Force-write local content to disk, bypassing the conflict check (used for "Keep Mine"). */
  async forceOverwrite(path: string, content: string): Promise<void> {
    this.pausedForConflict.delete(path);
    const existing = this.pending.get(path);
    if (existing?.timer) clearTimeout(existing.timer);
    this.pending.delete(path);
    await this.enqueueWrite(path, content, true);
  }

  /** Resume auto-save for a file after conflict resolution (e.g., "Reload from Disk"). */
  clearConflictPause(path: string): void {
    this.pausedForConflict.delete(path);
  }

  /** Cancel any pending debounced write for `path`. */
  cancel(path: string): void {
    const entry = this.pending.get(path);
    if (entry?.timer) {
      clearTimeout(entry.timer);
    }
    this.pending.delete(path);
    this.queuedAfterFlight.delete(path);
    this.pausedForConflict.delete(path);
  }

  /** Cancel all pending timers (e.g., on workspace close or unmount). */
  dispose(): void {
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    this.pending.clear();
    this.queuedAfterFlight.clear();
    this.pausedForConflict.clear();
  }

  hasPendingWrites(): boolean {
    return this.pending.size > 0 || this.inFlight.size > 0 || this.queuedAfterFlight.size > 0;
  }

  private async enqueueWrite(path: string, content: string, force: boolean): Promise<void> {
    if (this.inFlight.has(path)) {
      // Coalesce: keep only the newest content to write right after the in-flight write completes.
      this.queuedAfterFlight.set(path, content);
      await this.inFlight.get(path);
      return;
    }

    const run = (async () => {
      let currentContent: string | undefined = content;
      let currentForce = force;

      while (currentContent !== undefined) {
        await this.performSingleWrite(path, currentContent, currentForce);
        if (this.pausedForConflict.has(path)) {
          this.queuedAfterFlight.delete(path);
          break;
        }
        const next = this.queuedAfterFlight.get(path);
        if (next !== undefined) {
          this.queuedAfterFlight.delete(path);
          currentContent = next;
          currentForce = false;
        } else {
          currentContent = undefined;
        }
      }
    })();

    this.inFlight.set(path, run);
    try {
      await run;
    } finally {
      this.inFlight.delete(path);
    }
  }

  private async performSingleWrite(path: string, content: string, force: boolean): Promise<void> {
    const provider = this.callbacks.getProvider();
    if (!provider || provider.readOnly) return;

    this.callbacks.onSaving(path);

    try {
      if (!force) {
        const baseline = this.callbacks.getBaseline(path);
        if (baseline && baseline.lastKnownMtime !== null) {
          const currentStat = await provider.statFile(path);
          if (currentStat && currentStat.lastModified !== baseline.lastKnownMtime) {
            const diskRead = await provider.readFile(path);
            if (!diskRead.tooLarge && diskRead.hash !== baseline.lastKnownHash && diskRead.content !== content) {
              this.pausedForConflict.add(path);
              this.callbacks.onConflict({
                path,
                localContent: content,
                diskContent: diskRead.content,
                diskMtime: diskRead.stat.lastModified,
                detectedAt: Date.now(),
              });
              return;
            }
          }
        }
      }

      const newStat = await provider.writeFile(path, content);
      const newHash = hashContent(content);
      this.callbacks.onSaved(path, content, newStat, newHash);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.callbacks.onError(path, message);
    }
  }
}
