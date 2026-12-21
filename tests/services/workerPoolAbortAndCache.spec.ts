import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BnglWorkerPool } from '../../services/BnglWorkerPool';
import { handleCacheModel, type CacheState, type WorkerContext } from '../../services/workerHandlers/cacheHandler';
import type { BNGLModel } from '../../types';

const minimalModel = (): BNGLModel => ({
  parameters: { k: 1 },
  moleculeTypes: [],
  species: [{ name: 'A()', initialConcentration: 10 }],
  observables: [{ type: 'Molecules', name: 'A_tot', pattern: 'A()' }],
  reactions: [],
  reactionRules: [],
});

describe('BnglWorkerPool.runParameterSweep abort handling', () => {
  let spawnedWorkers: Array<{
    postMessage: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
    triggerMessage: (data: any) => void;
  }>;

  beforeEach(() => {
    spawnedWorkers = [];

    class MockWorker {
      private listeners = new Map<string, Array<(e: any) => void>>();
      postMessage = vi.fn((msg: any) => {
        if (msg.type === 'cache_model') {
          queueMicrotask(() => {
            this.triggerMessage({ id: msg.id, type: 'cache_model_success', payload: { modelId: 1 } });
          });
        }
        // Intentionally do NOT respond to 'simulate' or 'release_model' to simulate
        // a worker blocked inside synchronous WASM execution.
      });
      terminate = vi.fn();

      constructor() {
        spawnedWorkers.push(this);
      }

      addEventListener(type: string, fn: (e: any) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }

      removeEventListener(type: string, fn: (e: any) => void) {
        const list = (this.listeners.get(type) ?? []).filter((f) => f !== fn);
        this.listeners.set(type, list);
      }

      triggerMessage(data: any) {
        for (const fn of this.listeners.get('message') ?? []) {
          fn({ data });
        }
      }
    }

    vi.stubGlobal('Worker', MockWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects immediately with AbortError without spawning workers when signal is already aborted', async () => {
    const pool = new BnglWorkerPool(2);
    const controller = new AbortController();
    controller.abort('already cancelled');

    await expect(
      pool.runParameterSweep(
        minimalModel(),
        [{ k: 1 }, { k: 2 }],
        { method: 'ode', t_end: 10, n_steps: 10 },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(spawnedWorkers).toHaveLength(0);
    pool.terminate();
  });

  it('settles concurrent work when an aborted sweep retires its worker', async () => {
    const pool = new BnglWorkerPool(1);
    const controller = new AbortController();
    const options = { method: 'ode' as const, t_end: 1, n_steps: 1 };
    const sweep = pool.runParameterSweep(minimalModel(), [{ k: 1 }], options, controller.signal);
    const worker = spawnedWorkers[0];
    await vi.waitFor(() => {
      expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'simulate' }));
    });
    const concurrent = pool.simulate(minimalModel(), options);
    const outcome = Promise.allSettled([sweep, concurrent]);
    controller.abort();

    await expect(Promise.race([outcome, new Promise(resolve => setTimeout(resolve, 300, 'hung'))]))
      .resolves.toMatchObject([
        { status: 'rejected', reason: { name: 'AbortError' } },
        { status: 'rejected', reason: { message: expect.stringMatching(/worker.*replaced/i) } },
      ]);
    expect(worker.terminate).toHaveBeenCalledOnce();
    pool.terminate();
  });

  it.each([
    ['sweep', 'cache_model'],
    ['ensemble', 'cache_model'],
    ['sweep', 'release_model'],
    ['ensemble', 'release_model'],
  ])('cancels a %s blocked on %s and allows the next run', async (operation, blocked) => {
    const pool = new BnglWorkerPool(1);
    await pool.initialize();
    const worker = spawnedWorkers[0];
    const controller = new AbortController();
    const options = { method: 'ode' as const, t_end: 1, n_steps: 1 };
    const result = { headers: ['time'], data: [{ time: 0 }] };
    worker.postMessage.mockImplementation(({ id, type }) => {
      if (type === blocked) return;
      if (type === 'cache_model') worker.triggerMessage({ id, type: 'cache_model_success', payload: { modelId: 1 } });
      if (type === 'simulate') worker.triggerMessage({ id, type: 'simulate_success', payload: result });
    });
    const run = operation === 'sweep'
      ? pool.runParameterSweep(minimalModel(), [{ k: 1 }], options, controller.signal)
      : pool.runEnsemble(minimalModel(), options, 1, undefined, controller.signal);
    await vi.waitFor(() => {
      expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: blocked }));
    });
    controller.abort();
    await expect(Promise.race([run, new Promise(resolve => setTimeout(resolve, 300, 'hung'))]))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminate).toHaveBeenCalledOnce();

    const replacement = spawnedWorkers[1];
    replacement.postMessage.mockImplementation(({ id }) => {
      replacement.triggerMessage({ id, type: 'simulate_success', payload: result });
    });
    await expect(pool.simulate(minimalModel(), options)).resolves.toEqual(result);
    pool.terminate();
  });

  it('replaces stuck workers instead of hanging on release_model when aborted mid-sweep', async () => {
    const pool = new BnglWorkerPool(2);
    const controller = new AbortController();

    const sweepPromise = pool.runParameterSweep(
      minimalModel(),
      [{ k: 1 }, { k: 2 }, { k: 3 }],
      { method: 'ode', t_end: 10, n_steps: 10 },
      controller.signal,
    );

    // Wait for both workers to receive their initial simulate messages
    await vi.waitFor(() => {
      expect(spawnedWorkers.length).toBe(2);
      expect(spawnedWorkers[0].postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'simulate' }));
      expect(spawnedWorkers[1].postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'simulate' }));
    });

    const originalWorkers = [...spawnedWorkers];
    controller.abort('user cancelled sweep');

    const outcome = await Promise.race([
      sweepPromise.then(
        () => 'resolved',
        (err) => err?.name ?? String(err),
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('HUNG'), 300)),
    ]);

    expect(outcome).toBe('AbortError');
    expect(originalWorkers[0].terminate).toHaveBeenCalledTimes(1);
    expect(originalWorkers[1].terminate).toHaveBeenCalledTimes(1);
    pool.terminate();
  });
});

describe('cacheHandler LRU eviction', () => {
  it('evicts cachedSources alongside cachedModels when exceeding maxCachedModels', async () => {
    const cacheState: CacheState = {
      cachedModels: new Map(),
      cachedSources: new Map(),
      nextModelId: 1,
      maxCachedModels: 2,
    };
    const jobStates = new Map();
    const ctx: WorkerContext = {
      safePostMessage: vi.fn(),
      registerJob: vi.fn(),
      markJobComplete: vi.fn(),
      serializeError: (err) => ({ message: String(err) }),
      workerVerboseLog: vi.fn(),
    };

    for (let i = 1; i <= 4; i++) {
      await handleCacheModel(
        i,
        { model: minimalModel(), source: `begin model # ${i}\nend model` },
        jobStates,
        ctx,
        cacheState,
      );
    }

    expect(cacheState.cachedModels.size).toBe(2);
    expect(cacheState.cachedSources?.size).toBe(2);
    expect(Array.from(cacheState.cachedSources?.keys() ?? [])).toEqual(
      Array.from(cacheState.cachedModels.keys()),
    );
  });
});
