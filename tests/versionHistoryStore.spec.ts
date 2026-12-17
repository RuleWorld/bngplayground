import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetVersionHistoryMemoryCacheForTests,
  clearModelVersionDAG,
  getVersionHistoryKey,
  loadModelVersionDAG,
  recordModelSnapshot,
  subscribeVersionHistory,
} from '../services/versionHistoryStore';

const MODEL_V1 = `begin model
begin parameters
  k1 0.1
end parameters
begin molecule types
  A()
end molecule types
begin seed species
  A() 100
end seed species
begin reaction rules
  A() -> 0 k1
end reaction rules
end model`;

const MODEL_V2 = MODEL_V1.replace('k1 0.1', 'k1 0.5');

describe('versionHistoryStore', () => {
  beforeEach(() => {
    __resetVersionHistoryMemoryCacheForTests();
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
      },
    });
  });

  it('persists snapshots across cache resets (tab unmount / page reload) and computes semantic diffs', () => {
    const key = getVersionHistoryKey('EGFR_Signaling_Pathway.bngl');
    const r1 = recordModelSnapshot(key, MODEL_V1, 'Initial');
    expect(r1.added).toBe(true);
    expect(r1.dag.versions.size).toBe(1);

    // Identical code should deduplicate
    const dup = recordModelSnapshot(key, MODEL_V1, 'Parsed');
    expect(dup.added).toBe(false);
    expect(dup.dag.versions.size).toBe(1);

    // Modified parameter should record a new version with semantic diff
    const r2 = recordModelSnapshot(key, MODEL_V2, 'Increased k1');
    expect(r2.added).toBe(true);
    expect(r2.dag.versions.size).toBe(2);
    expect(r2.head.diff?.changes.some((c) => c.section === 'parameters' && c.name === 'k1')).toBe(true);

    // Simulate page reload / tab unmount by clearing in-memory cache
    __resetVersionHistoryMemoryCacheForTests();
    const reloaded = loadModelVersionDAG(key);
    expect(reloaded).not.toBeNull();
    expect(reloaded?.versions.size).toBe(2);
    expect(reloaded?.headId).toBe(r2.head.id);
  });

  it('isolates histories per model and notifies live subscribers', () => {
    const keyA = getVersionHistoryKey('ModelA');
    const keyB = getVersionHistoryKey('ModelB');
    const listener = vi.fn();
    const unsub = subscribeVersionHistory(keyA, listener);

    recordModelSnapshot(keyA, MODEL_V1, 'A1');
    recordModelSnapshot(keyB, MODEL_V2, 'B1');

    expect(listener).toHaveBeenCalledTimes(1);
    expect(loadModelVersionDAG(keyA)?.versions.size).toBe(1);
    expect(loadModelVersionDAG(keyB)?.versions.size).toBe(1);

    clearModelVersionDAG(keyA);
    expect(loadModelVersionDAG(keyA)).toBeNull();
    expect(loadModelVersionDAG(keyB)?.versions.size).toBe(1);
    unsub();
  });
});
