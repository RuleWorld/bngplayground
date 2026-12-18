import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parseBNGL } from '../../services/parseBNGL';
import { materializeSimulationResult } from '../../services/workerResultTransport';

const DECAY_LITERAL_SEED = `begin model
begin parameters
  k 0.1
end parameters
begin molecule types
  A()
end molecule types
begin seed species
  A() 100
end seed species
begin observables
  Molecules A_tot A()
end observables
begin reaction rules
  A() -> 0 k
end reaction rules
end model
`;

describe('bnglWorker species and compartment override routing', () => {
  let mockPostMessage: ReturnType<typeof vi.fn>;
  let mockAddEventListener: ReturnType<typeof vi.fn>;
  let messageListener: (event: any) => Promise<void>;

  beforeEach(async () => {
    vi.resetModules();
    mockPostMessage = vi.fn();
    mockAddEventListener = vi.fn();
    (globalThis as any).self = {
      postMessage: mockPostMessage,
      addEventListener: mockAddEventListener,
      location: { origin: '' },
    };
    await import('../../services/bnglWorker');
    const call = mockAddEventListener.mock.calls.find((c) => c[0] === 'message');
    if (!call) throw new Error('Worker did not register a message listener');
    messageListener = call[1];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    delete (globalThis as any).self;
  });

  async function sendWorkerMessage(msg: { id: number; type: string; payload: unknown }) {
    await messageListener({ origin: '', data: msg });
    await vi.waitFor(
      () => {
        const hit = mockPostMessage.mock.calls.find(([res]) => res?.id === msg.id && res?.type !== 'progress');
        if (!hit) throw new Error(`Waiting for response to id=${msg.id}`);
      },
      { timeout: 10_000 },
    );
    const call = mockPostMessage.mock.calls.find(([res]) => res?.id === msg.id && res?.type !== 'progress');
    return call![0];
  }

  it('routes direct seed species overrides to species_overrides in cached finite BNG3 simulations and resets cleanly', async () => {
    const model = parseBNGL(DECAY_LITERAL_SEED);
    const cacheResp = await sendWorkerMessage({
      id: 1,
      type: 'cache_model',
      payload: { model, source: DECAY_LITERAL_SEED },
    });
    expect(cacheResp.type).toBe('cache_model_success');
    const modelId = cacheResp.payload.modelId as number;

    // 1. Direct species initial concentration override (as used by ParameterScanTab)
    const simSpecies = await sendWorkerMessage({
      id: 2,
      type: 'simulate',
      payload: {
        modelId,
        parameterOverrides: { 'A()': 250, k: 0.2 },
        options: { method: 'ode', solver: 'cvode', t_end: 5, n_steps: 5 },
      },
    });
    expect(simSpecies.type).toBe('simulate_success');
    const res1 = materializeSimulationResult(simSpecies.payload);
    expect(res1.data[0].A_tot).toBeCloseTo(250, 5);
    expect(res1.data.at(-1)?.A_tot).toBeCloseTo(250 * Math.exp(-1), 3);

    // 2. Subsequent run without overrides restores baseline initial concentration (100) and rate (0.1)
    const simBaseline = await sendWorkerMessage({
      id: 3,
      type: 'simulate',
      payload: {
        modelId,
        options: { method: 'ode', solver: 'cvode', t_end: 5, n_steps: 5 },
      },
    });
    expect(simBaseline.type).toBe('simulate_success');
    const res2 = materializeSimulationResult(simBaseline.payload);
    expect(res2.data[0].A_tot).toBeCloseTo(100, 5);
    expect(res2.data.at(-1)?.A_tot).toBeCloseTo(100 * Math.exp(-0.5), 3);

    // 3. Unknown override key must still fail explicitly (no silent ignoring)
    const simUnknown = await sendWorkerMessage({
      id: 4,
      type: 'simulate',
      payload: {
        modelId,
        parameterOverrides: { nonexistent_param_xyz: 42 },
        options: { method: 'ode', solver: 'cvode', t_end: 1, n_steps: 1 },
      },
    });
    expect(simUnknown.type).toBe('simulate_error');
    expect(simUnknown.payload.message).toMatch(/Unknown parameter override/i);

    await sendWorkerMessage({ id: 5, type: 'release_model', payload: { modelId } });
  });

  it('routes direct seed species overrides to species_overrides in NFsim BNG3 simulations', async () => {
    const model = parseBNGL(DECAY_LITERAL_SEED);
    const cacheResp = await sendWorkerMessage({
      id: 10,
      type: 'cache_model',
      payload: { model, source: DECAY_LITERAL_SEED },
    });
    expect(cacheResp.type).toBe('cache_model_success');
    const modelId = cacheResp.payload.modelId as number;

    const simNf = await sendWorkerMessage({
      id: 11,
      type: 'simulate',
      payload: {
        modelId,
        parameterOverrides: { 'A()': 250 },
        options: { method: 'nf', t_end: 1, n_steps: 5, seed: 42 },
      },
    });
    expect(simNf.type).toBe('simulate_success');
    const res = materializeSimulationResult(simNf.payload);
    expect(res.data[0].A_tot).toBeCloseTo(250, 5);

    await sendWorkerMessage({ id: 12, type: 'release_model', payload: { modelId } });
  });
});
