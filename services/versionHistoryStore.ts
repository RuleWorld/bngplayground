/**
 * Persistent per-model Version History store backed by localStorage (with
 * in-memory fallback), automatic deduplication against HEAD, LRU eviction,
 * and live subscriber notifications.
 */

import {
  createVersionDAG,
  deserializeDAG,
  recordVersion,
  serializeDAG,
  type ModelVersion,
  type VersionDAG,
} from './historical';

const STORAGE_PREFIX = 'bngplayground:vh:v1:';
const INDEX_KEY = `${STORAGE_PREFIX}__index__`;
const MAX_STORED_MODELS = 20;
const MAX_VERSIONS_PER_MODEL = 50;

type Listener = (dag: VersionDAG | null) => void;

const memoryCache = new Map<string, VersionDAG>();
const listeners = new Map<string, Set<Listener>>();

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function getVersionHistoryKey(modelName?: string | null, modelId?: string | null): string {
  const raw = (modelId || modelName || 'untitled').trim().toLowerCase();
  const normalized = raw.replace(/\.bngl$/i, '').replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return normalized || 'untitled';
}

function normalizeSnapshotCode(code: string): string {
  return code.replace(/\r\n/g, '\n').trim();
}

function notify(modelKey: string, dag: VersionDAG | null): void {
  const set = listeners.get(modelKey);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(dag);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function pruneDAG(dag: VersionDAG): VersionDAG {
  if (dag.versions.size <= MAX_VERSIONS_PER_MODEL) return dag;

  // Keep the most recent MAX_VERSIONS_PER_MODEL versions along the main chain
  const kept: ModelVersion[] = [];
  let cursor: string | undefined = dag.headId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor) && kept.length < MAX_VERSIONS_PER_MODEL) {
    seen.add(cursor);
    const v = dag.versions.get(cursor);
    if (!v) break;
    kept.push(v);
    cursor = v.parentIds[0];
  }
  if (kept.length === 0) return dag;

  // Sever parent link on the oldest kept version so traversal terminates cleanly
  const oldest = kept[kept.length - 1];
  const newVersions = new Map<string, ModelVersion>();
  for (let i = 0; i < kept.length; i++) {
    const v = kept[i];
    if (v.id === oldest.id) {
      newVersions.set(v.id, { ...v, parentIds: [] });
    } else {
      newVersions.set(v.id, v);
    }
  }
  const newBranches = new Map<string, string>();
  for (const [branch, tipId] of dag.branches.entries()) {
    if (newVersions.has(tipId)) newBranches.set(branch, tipId);
  }
  if (!newBranches.has('main')) newBranches.set('main', dag.headId);

  return {
    versions: newVersions,
    headId: dag.headId,
    branches: newBranches,
  };
}

function readIndex(): string[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = window.localStorage.getItem(INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeIndex(keys: string[]): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(INDEX_KEY, JSON.stringify(keys));
  } catch {
    // Ignore quota errors on index
  }
}

function persistDAG(modelKey: string, dag: VersionDAG): void {
  const pruned = pruneDAG(dag);
  memoryCache.set(modelKey, pruned);
  if (!hasLocalStorage()) return;

  const storageKey = `${STORAGE_PREFIX}${modelKey}`;
  const serialized = serializeDAG(pruned);
  const index = readIndex().filter((k) => k !== modelKey);
  index.unshift(modelKey);

  // Evict least-recently-used models beyond cap
  while (index.length > MAX_STORED_MODELS) {
    const evicted = index.pop();
    if (evicted) {
      try {
        window.localStorage.removeItem(`${STORAGE_PREFIX}${evicted}`);
      } catch {
        // ignore
      }
    }
  }

  try {
    window.localStorage.setItem(storageKey, serialized);
    writeIndex(index);
  } catch {
    // QuotaExceededError: evict oldest stored model histories and retry once
    while (index.length > 1) {
      const evicted = index.pop();
      if (evicted && evicted !== modelKey) {
        try {
          window.localStorage.removeItem(`${STORAGE_PREFIX}${evicted}`);
        } catch {
          // ignore
        }
      }
      try {
        window.localStorage.setItem(storageKey, serialized);
        writeIndex(index);
        return;
      } catch {
        // continue evicting
      }
    }
  }
}

export function loadModelVersionDAG(modelKey: string): VersionDAG | null {
  const cached = memoryCache.get(modelKey);
  if (cached) return cached;

  if (!hasLocalStorage()) return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${modelKey}`);
    if (!raw) return null;
    const dag = deserializeDAG(raw);
    if (!dag.versions || dag.versions.size === 0 || !dag.versions.has(dag.headId)) {
      return null;
    }
    memoryCache.set(modelKey, dag);
    return dag;
  } catch {
    return null;
  }
}

export interface RecordSnapshotResult {
  dag: VersionDAG;
  added: boolean;
  head: ModelVersion;
}

/**
 * Record a snapshot for a model. Initializes history if empty, skips if code is
 * identical to HEAD (unless force=true), persists to localStorage, and notifies subscribers.
 */
export function recordModelSnapshot(
  modelKey: string,
  code: string,
  label?: string,
  options?: { force?: boolean }
): RecordSnapshotResult {
  const existing = loadModelVersionDAG(modelKey);

  if (!existing) {
    const created = createVersionDAG(code, label || 'Initial model');
    persistDAG(modelKey, created);
    const saved = memoryCache.get(modelKey) ?? created;
    notify(modelKey, saved);
    return { dag: saved, added: true, head: saved.versions.get(saved.headId)! };
  }

  const currentHead = existing.versions.get(existing.headId);
  if (
    !options?.force &&
    currentHead &&
    normalizeSnapshotCode(currentHead.code) === normalizeSnapshotCode(code)
  ) {
    return { dag: existing, added: false, head: currentHead };
  }

  const nextLabel = label?.trim() || `Edit #${existing.versions.size}`;
  const updated = recordVersion(existing, code, { label: nextLabel });
  persistDAG(modelKey, updated);
  const saved = memoryCache.get(modelKey) ?? updated;
  notify(modelKey, saved);
  return { dag: saved, added: true, head: saved.versions.get(saved.headId)! };
}

export function clearModelVersionDAG(modelKey: string): void {
  memoryCache.delete(modelKey);
  if (hasLocalStorage()) {
    try {
      window.localStorage.removeItem(`${STORAGE_PREFIX}${modelKey}`);
      const index = readIndex().filter((k) => k !== modelKey);
      writeIndex(index);
    } catch {
      // ignore
    }
  }
  notify(modelKey, null);
}

export function subscribeVersionHistory(modelKey: string, listener: Listener): () => void {
  let set = listeners.get(modelKey);
  if (!set) {
    set = new Set();
    listeners.set(modelKey, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) listeners.delete(modelKey);
  };
}

export function __resetVersionHistoryMemoryCacheForTests(): void {
  memoryCache.clear();
  listeners.clear();
}
