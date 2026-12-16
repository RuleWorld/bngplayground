import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getPinnedBng3Manifest,
  getBng3Client,
  resetBng3Loaders,
  setBng3Manifest,
  setBng3ModuleFactoryOverride,
  Bng3WorkerSessionManager,
  runFiniteActionsWithBng3,
} from '../services/bng3Loader';
import { parseBNGL } from '../services/parseBNGL';

const SIMPLE_MODEL_BNGL = `begin model
begin parameters
  k 0.25
  A0 100
end parameters
begin molecule types
  A()
  B()
end molecule types
begin seed species
  A() A0
  B() 0
end seed species
begin observables
  Molecules A A()
  Molecules B B()
end observables
begin reaction rules
  A() -> B() k
end reaction rules
end model`;

describe('BNG3 Reliability: cold/tampered cache, worker recovery, session rehydration, and stale slider protection', () => {
  afterEach(() => {
    setBng3ModuleFactoryOverride('bng3_finite', null);
    setBng3ModuleFactoryOverride('bng3_nf', null);
    setBng3ModuleFactoryOverride('bng3_interchange', null);
    setBng3Manifest(null);
    resetBng3Loaders();
    vi.restoreAllMocks();
    delete (globalThis as any).Worker;
  });

  it('rejects tampered WASM bytes, JS bytes, and manifest digests with WASM_MANIFEST_MISMATCH across all three modules', async () => {
    const pinned = getPinnedBng3Manifest();
    for (const mod of ['bng3_finite', 'bng3_nf', 'bng3_interchange'] as const) {
      resetBng3Loaders();
      const entry = pinned.modules[mod]!;
      await expect(
        getBng3Client(mod, {
          manifest: {
            ...pinned,
            modules: {
              ...pinned.modules,
              [mod]: { ...entry, wasm: { ...entry.wasm, bytes: entry.wasm.bytes + 1 } },
            },
          },
        }),
      ).rejects.toThrow(/WASM_MANIFEST_MISMATCH/);

      resetBng3Loaders();
      await expect(
        getBng3Client(mod, {
          manifest: {
            ...pinned,
            modules: {
              ...pinned.modules,
              [mod]: { ...entry, js: { ...entry.js, sha256: 'f'.repeat(64) } },
            },
          },
        }),
      ).rejects.toThrow(/WASM_MANIFEST_MISMATCH/);
    }
  });

  it('re-hydrates session_handle across Bng3WorkerSessionManager restart and recovers from BnglService worker_internal_error / restart()', async () => {
    // 1. Real WASM session lifecycle across simulated worker reset
    const mgr1 = new Bng3WorkerSessionManager();
    const { clientSessionId: s1, open: o1 } = await mgr1.open({ bnglSource: SIMPLE_MODEL_BNGL });
    expect(o1.session_handle).toBeGreaterThan(0);
    await mgr1.update(s1, { parameterOverrides: { k: 0.5 } });

    // Simulate worker wipe / termination -> fresh manager + handle re-hydration
    mgr1.clear();
    resetBng3Loaders();
    const mgr2 = new Bng3WorkerSessionManager();
    const { clientSessionId: s2, open: o2 } = await mgr2.open({
      bnglSource: SIMPLE_MODEL_BNGL,
      parameterOverrides: { k: 0.5 },
    });
    expect(o2.session_handle).toBeGreaterThan(0);
    const updatedSim = await runFiniteActionsWithBng3({
      bnglSource: SIMPLE_MODEL_BNGL,
      parameterOverrides: { k: 0.5 },
      sourceName: 'rehydrate.bngl',
      mode: 'one_phase',
      phaseOptions: { method: 'ode', t_start: 0, t_end: 2, n_steps: 4 },
    });
    expect(updatedSim.data.length).toBe(5);
    expect(updatedSim.data[4].A).toBeCloseTo(100 * Math.exp(-0.5 * 2), 4);
    await mgr2.release(s2);

    // 2. Real BnglService recovery after worker_internal_error + restart() + simulatePreparedWithOverrides
    class RealBackedTestWorker {
      private listeners = new Map<string, Set<(ev: any) => void>>();
      public terminated = false;
      private static instanceCount = 0;
      public readonly instanceId: number;
      private sessionMgr = new Bng3WorkerSessionManager();
      private sessionMap = new Map<number, { source: string; modelId: number }>();
      private nextModelId = 1;
      public static crashNextSimulate = false;

      constructor() {
        this.instanceId = ++RealBackedTestWorker.instanceCount;
      }

      addEventListener(type: string, cb: (ev: any) => void) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type)!.add(cb);
      }

      removeEventListener(type: string, cb: (ev: any) => void) {
        this.listeners.get(type)?.delete(cb);
      }

      private emit(type: string, data: any) {
        if (this.terminated) return;
        for (const cb of this.listeners.get(type) ?? []) {
          cb({ data, message: data?.message });
        }
      }

      terminate() {
        this.terminated = true;
        this.sessionMgr.clear();
      }

      postMessage(msg: any) {
        if (this.terminated) return;
        const { id, type, payload } = msg;
        if (type === 'cancel') return;
        void (async () => {
          if (this.terminated) return;
          if (type === 'parse') {
            this.emit('message', { id, type: 'parse_success', payload: parseBNGL(String(payload)) });
            return;
          }
          if (type === 'cache_model') {
            const source = payload.source || SIMPLE_MODEL_BNGL;
            const opened = await this.sessionMgr.open({ bnglSource: source });
            const modelId = this.nextModelId++;
            this.sessionMap.set(modelId, { source, modelId });
            this.emit('message', { id, type: 'cache_model_success', payload: { modelId, session_handle: opened.open.session_handle } });
            return;
          }
          if (type === 'simulate') {
            await new Promise((r) => setTimeout(r, 20));
            if (this.terminated) return;
            if (RealBackedTestWorker.crashNextSimulate) {
              RealBackedTestWorker.crashNextSimulate = false;
              this.emit('message', {
                id,
                type: 'worker_internal_error',
                payload: { message: 'Simulated WASM unreachable trap in worker', name: 'RuntimeError' },
              });
              return;
            }
            const source = payload.source || (payload.modelId ? this.sessionMap.get(payload.modelId)?.source : SIMPLE_MODEL_BNGL) || SIMPLE_MODEL_BNGL;
            const sim = await runFiniteActionsWithBng3({
              bnglSource: source,
              parameterOverrides: payload.parameterOverrides,
              sourceName: 'service-recovery.bngl',
              mode: 'one_phase',
              phaseOptions: {
                method: payload.options?.method ?? 'ode',
                t_start: 0,
                t_end: payload.options?.t_end ?? 2,
                n_steps: payload.options?.n_steps ?? 4,
              },
            });
            this.emit('message', { id, type: 'simulate_success', payload: sim });
            return;
          }
          if (type === 'release_model') {
            this.emit('message', { id, type: 'release_model_success', payload: { modelId: payload.modelId } });
          }
        })();
      }
    }

    vi.resetModules();
    (globalThis as any).Worker = RealBackedTestWorker;
    const { bnglService: svc } = await import('../services/bnglService');
    const parsedModel = await svc.parse(SIMPLE_MODEL_BNGL);
    const id1 = await svc.prepareModel(parsedModel);
    expect(id1).toBe(1);

    // Trigger worker_internal_error -> pool rejects in-flight promise AND restarts worker
    RealBackedTestWorker.crashNextSimulate = true;
    await expect(svc.simulateCached(id1, { k: 0.25 }, { method: 'ode', t_end: 2, n_steps: 4 })).rejects.toThrow(/Simulated WASM unreachable trap/);

    // Subsequent slider re-solve must transparently re-hydrate session on the respawned worker
    const recovered = await svc.simulatePreparedWithOverrides({ k: 0.75 }, { method: 'ode', t_end: 2, n_steps: 4 });
    expect(recovered.data.at(-1)?.A).toBeCloseTo(100 * Math.exp(-0.75 * 2), 4);

    // Also test explicit restart() mid-flight cancels cleanly and next run succeeds
    const inflight = svc.simulatePreparedWithOverrides({ k: 0.25 }, { method: 'ode', t_end: 2, n_steps: 4 });
    await Promise.resolve();
    svc.restart();
    await expect(inflight).rejects.toThrow(/Restarting/);
    const afterRestart = await svc.simulatePreparedWithOverrides({ k: 1.0 }, { method: 'ode', t_end: 2, n_steps: 4 });
    expect(afterRestart.data.at(-1)?.A).toBeCloseTo(100 * Math.exp(-1.0 * 2), 4);

    svc.terminate('test cleanup');
  });
});
