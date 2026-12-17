import type { RecentWorkspaceEntry, RecoveryDraft, WorkspaceUiState } from './types';

const DB_NAME = 'bng-playground-workspace-db';
const DB_VERSION = 1;
const STORE_RECENTS = 'recentWorkspaces';
const STORE_UI_STATE = 'workspaceUiState';
const STORE_RECOVERY = 'recoveryDrafts';

function hasIndexedDB(): boolean {
  return typeof indexedDB !== 'undefined';
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDB()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_RECENTS)) {
          db.createObjectStore(STORE_RECENTS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_UI_STATE)) {
          db.createObjectStore(STORE_UI_STATE, { keyPath: 'workspaceId' });
        }
        if (!db.objectStoreNames.contains(STORE_RECOVERY)) {
          db.createObjectStore(STORE_RECOVERY, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        console.warn('[workspaceDb] Failed to open IndexedDB:', request.error);
        resolve(null);
      };
    } catch (err) {
      console.warn('[workspaceDb] IndexedDB unavailable:', err);
      resolve(null);
    }
  });

  return dbPromise;
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T | null> {
  return openDb().then((db) => {
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = action(store);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => {
          console.warn(`[workspaceDb] Transaction failed on ${storeName}:`, req.error);
          resolve(null);
        };
      } catch (err) {
        console.warn(`[workspaceDb] Transaction error on ${storeName}:`, err);
        resolve(null);
      }
    });
  });
}

export async function saveRecentWorkspace(entry: RecentWorkspaceEntry): Promise<void> {
  await runTx(STORE_RECENTS, 'readwrite', (store) => store.put(entry));
}

export async function listRecentWorkspaces(): Promise<RecentWorkspaceEntry[]> {
  const res = await runTx<RecentWorkspaceEntry[]>(STORE_RECENTS, 'readonly', (store) => store.getAll());
  if (!res) return [];
  return res.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
}

export async function removeRecentWorkspace(id: string): Promise<void> {
  await runTx(STORE_RECENTS, 'readwrite', (store) => store.delete(id));
}

export async function saveWorkspaceUiState(state: WorkspaceUiState): Promise<void> {
  await runTx(STORE_UI_STATE, 'readwrite', (store) => store.put(state));
}

export async function loadWorkspaceUiState(workspaceId: string): Promise<WorkspaceUiState | null> {
  return runTx<WorkspaceUiState>(STORE_UI_STATE, 'readonly', (store) => store.get(workspaceId));
}

export async function saveRecoveryDraft(draft: RecoveryDraft): Promise<void> {
  await runTx(STORE_RECOVERY, 'readwrite', (store) => store.put(draft));
}

export async function deleteRecoveryDraft(workspaceId: string, path: string): Promise<void> {
  const key = `${workspaceId}:${path}`;
  await runTx(STORE_RECOVERY, 'readwrite', (store) => store.delete(key));
}

export async function listRecoveryDrafts(workspaceId: string): Promise<RecoveryDraft[]> {
  const all = await runTx<RecoveryDraft[]>(STORE_RECOVERY, 'readonly', (store) => store.getAll());
  if (!all) return [];
  return all.filter((d) => d.workspaceId === workspaceId);
}
