import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parseBNGL } from '../../services/parseBNGL';

const SYMBOLIC_SEED_SOURCE = `begin model
begin parameters
  A0 100
  k 0.1
end parameters
begin molecule types
  A()
end molecule types
begin seed species
  A() A0
end seed species
begin observables
  Molecules A_tot A()
end observables
begin reaction rules
  A() -> 0 k
end reaction rules
end model
`;

describe('BNGL source propagation for generateNetwork and BnglWorkerPool.simulate', () => {
  let workerMessageListener: ((event: any) => Promise<void>) | undefined;
  let activeAdapters: Set<{ emit: (data: any) => void }>;

  beforeEach(async () => {
    vi.resetModules();
    activeAdapters = new Set();

    const workerPostMessage = vi.fn((msg: any) => {
      for (const adapter of activeAdapters) {
        adapter.emit(msg);
      }
    });
    const workerAddEventListener = vi.fn((type: string, cb: (event: any) => Promise<void>) => {
      if (type === 'message') workerMessageListener = cb;
    });

    (globalThis as any).self = {
      postMessage: workerPostMessage,
      addEventListener: workerAddEventListener,
      location: { origin: '' },
    };

    await import('../../services/bnglWorker');
    if (!workerMessageListener) {
      throw new Error('bnglWorker did not register a message listener');
    }

    class InProcessWorker {
      private listeners = new Map<string, Array<(e: any) => void>>();
      private adapter = {
        emit: (data: any) => {
          queueMicrotask(() => {
            for (const fn of this.listeners.get('message') ?? []) {
              fn({ data });
            }
          });
        },
      };

      constructor() {
        activeAdapters.add(this.adapter);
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

      postMessage(data: any) {
        void workerMessageListener!({ origin: '', data });
      }

      terminate() {
        activeAdapters.delete(this.adapter);
      }
    }

    vi.stubGlobal('Worker', InProcessWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (globalThis as any).self;
  });

  it('bnglService.generateNetwork forwards registered BNGL source and evaluates symbolic .net seed concentrations', async () => {
    const { bnglService } = await import('../../services/bnglService');
    const parsed = await bnglService.parse(SYMBOLIC_SEED_SOURCE);
    const expanded = await bnglService.generateNetwork(parsed, {});

    expect(expanded.reactions?.length).toBeGreaterThanOrEqual(1);
    expect(expanded.species).toHaveLength(1);
    expect(expanded.species[0].name).toBe('A()');
    expect(expanded.species[0].initialConcentration).toBeCloseTo(100, 6);
    bnglService.terminate();
  });

  it('uses the newly parsed source for prepared simulations and networks after a model switch', async () => {
    const { bnglService } = await import('../../services/bnglService');
    const options = { method: 'ode' as const, t_end: 1, n_steps: 2 };
    try {
      const first = await bnglService.parse(SYMBOLIC_SEED_SOURCE);
      await bnglService.simulate(first, options);
      await bnglService.parse(SYMBOLIC_SEED_SOURCE.replace('A0 100', 'A0 37'));

      const network = await bnglService.getPreparedNetwork();
      const result = await bnglService.simulatePreparedWithOverrides({ k: 0.2 }, options);
      expect([network.species[0].initialConcentration, result.data[0].A_tot]).toEqual([37, 37]);
      expect(result.data.at(-1)?.A_tot).toBeCloseTo(37 * Math.exp(-0.2), 3);
    } finally {
      bnglService.terminate();
    }
  });

  it('BnglWorkerPool.simulate forwards registered BNGL source to bnglWorker', async () => {
    const { BnglWorkerPool } = await import('../../services/BnglWorkerPool');
    const { registerModelSource } = await import('../../services/modelSourceRegistry');
    const model = parseBNGL(SYMBOLIC_SEED_SOURCE);
    registerModelSource(model, SYMBOLIC_SEED_SOURCE);

    const pool = new BnglWorkerPool(1);
    try {
      const res = await pool.simulate(model, {
        method: 'ode',
        solver: 'cvode',
        t_end: 5,
        n_steps: 5,
      });
      expect(res.data.length).toBeGreaterThan(1);
      expect(res.data[0].A_tot).toBeCloseTo(100, 5);
      expect(res.data.at(-1)?.A_tot).toBeCloseTo(100 * Math.exp(-0.5), 3);
    } finally {
      pool.terminate();
    }
  });
});
