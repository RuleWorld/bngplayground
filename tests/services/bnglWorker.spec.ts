import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { materializeSimulationResult } from '../../services/workerResultTransport';

vi.mock('@bngplayground/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@bngplayground/engine')>();
  return {
    ...actual,
    generateExpandedNetwork: vi.fn(),
    simulate: vi.fn(),
    resolveCompartmentVolumes: vi.fn(),
    requiresCompartmentResolution: vi.fn(),
    runNFsimSimulation: vi.fn(async () => {
      return { data: [], headers: [] };
    }),
    validateModelForNFsim: vi.fn(() => ({ valid: true, warnings: [], errors: [] })),
    getCacheSizes: vi.fn(),
    loadEvaluator: vi.fn(),
    parseBNGLWithANTLR: vi.fn(),
    BNGLParser: { evaluateExpression: vi.fn((expr: string, params: Map<string, number>) => params.get(expr) ?? Number(expr)) },
    reevaluateParameterExpressions: vi.fn((model: any, overrides: Record<string, number>) => {
      Object.assign(model.parameters, overrides);
    }),
    CVODESolver: { cvodeModuleFactory: vi.fn() }
  };
});

describe('mergeSimulationOptionsWithModelActionDefaults', () => {
  it('should not modify options if no model actions exist', async () => {
    const { mergeSimulationOptionsWithModelActionDefaults } = await import('../../services/bnglWorker');
    const options = { method: 'ode' };
    const model = { species: [], parameters: {}, observables: [], reactions: [], reactionRules: [] };
    const result = mergeSimulationOptionsWithModelActionDefaults(options, model, 'ode');
    expect(result).toEqual(options);
  });

  it('should apply defaults from simulate action if they are not set in options', async () => {
    const { mergeSimulationOptionsWithModelActionDefaults } = await import('../../services/bnglWorker');
    const options = { method: 'ode' };
    const model = {
      species: [], parameters: {}, observables: [], reactions: [], reactionRules: [],
      actions: [{ type: 'simulate', args: { method: 'ode', t_end: 100, n_steps: 50, seed: 123 } }]
    };
    const result = mergeSimulationOptionsWithModelActionDefaults(options, model, 'ode');
    expect(result.t_end).toBe(100);
    expect(result.n_steps).toBe(50);
    expect(result.seed).toBe(123);
  });

  it('should not override options that are already set', async () => {
    const { mergeSimulationOptionsWithModelActionDefaults } = await import('../../services/bnglWorker');
    const options = { method: 'ode', t_end: 200, n_steps: 10 };
    const model = {
      species: [], parameters: {}, observables: [], reactions: [], reactionRules: [],
      actions: [{ type: 'simulate', args: { method: 'ode', t_end: 100, n_steps: 50 } }]
    };
    const result = mergeSimulationOptionsWithModelActionDefaults(options, model, 'ode');
    expect(result.t_end).toBe(200);
    expect(result.n_steps).toBe(10);
  });

  it('should use simulate_method action if available', async () => {
    const { mergeSimulationOptionsWithModelActionDefaults } = await import('../../services/bnglWorker');
    const options = { method: 'nf' };
    const model = {
      species: [], parameters: {}, observables: [], reactions: [], reactionRules: [],
      actions: [{ type: 'simulate_nf', args: { t_end: 50, n_steps: 25, utl: 3, gml: 100000, equilibrate: 10 } }]
    };
    const result = mergeSimulationOptionsWithModelActionDefaults(options, model, 'nf');
    expect(result.t_end).toBe(50);
    expect(result.n_steps).toBe(25);
    expect(result.utl).toBe(3);
    expect(result.gml).toBe(100000);
    expect(result.equilibrate).toBe(10);
  });
});

describe('bnglWorker logging error handling', () => {
  let mockPostMessage: any;
  let mockAddEventListener: any;
  let originalConsoleLog: any;
  let originalConsoleWarn: any;
  let originalConsoleError: any;
  let originalConsoleDebug: any;

  beforeEach(async () => {
    vi.resetModules();
    mockPostMessage = vi.fn();
    mockAddEventListener = vi.fn();
    originalConsoleLog = console.log;
    originalConsoleWarn = console.warn;
    originalConsoleError = console.error;
    originalConsoleDebug = console.debug;
    (global as any).self = {
      postMessage: mockPostMessage,
      addEventListener: mockAddEventListener,
      location: { origin: '' }
    };
  });

  afterEach(() => {
    console.log = originalConsoleLog;
    console.warn = originalConsoleWarn;
    console.error = originalConsoleError;
    console.debug = originalConsoleDebug;
    vi.clearAllMocks();
    delete (global as any).self;
  });

  it('should parse NFsim simulation time and post progress', async () => {
    await import('../../services/bnglWorker');

    // We need to trigger the message handler to set activeSimulationJobId and activeSimulationMethod
    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    const simulatePromise = messageListener({
      origin: '',
      data: {
        id: 42,
        type: 'simulate',
        payload: {
          model: {
            species: [], parameters: {}, observables: [], reactions: [], reactionRules: [],
            simulationPhases: [{ method: 'nf' }]
          },
          options: { method: 'nf', t_end: 10, n_steps: 10 }
        }
      }
    });

    console.log('Sim time: 5.0');

    await simulatePromise;

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'progress',
      payload: expect.objectContaining({
        simulationTime: 5,
        source: 'nfsim-console'
      })
    }));
  });

  it('should swallow errors gracefully if ctx.postMessage throws during log parsing', async () => {
    await import('../../services/bnglWorker');

    // We need to trigger the message handler to set activeSimulationJobId and activeSimulationMethod
    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    const simulatePromise = messageListener({
      origin: '',
      data: {
        id: 42,
        type: 'simulate',
        payload: {
          model: {
            species: [], parameters: {}, observables: [], reactions: [], reactionRules: [],
            simulationPhases: [{ method: 'nf' }]
          },
          options: { method: 'nf', t_end: 10, n_steps: 10 }
        }
      }
    });

    // Make ctx.postMessage throw when called with the progress update
    mockPostMessage.mockImplementation((msg: any) => {
      if (msg && msg.type === 'progress' && msg.payload?.source === 'nfsim-console') {
        throw new Error('Simulated postMessage failure');
      }
    });

    // Simulate a console.log that matches the progress regex, while the simulate handler is running
    // This will trigger the `try { ... ctx.postMessage ... } catch { }` block
    console.log('Sim time: 5.0');

    await simulatePromise;

    // Verify postMessage was actually called with the progress
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'progress',
      payload: expect.objectContaining({
        simulationTime: 5,
        source: 'nfsim-console'
      })
    }));
  });

  it('should ignore NaN simulation times', async () => {
    await import('../../services/bnglWorker');

    // We need to trigger the message handler to set activeSimulationJobId and activeSimulationMethod
    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    const simulatePromise = messageListener({
      origin: '',
      data: {
        id: 42,
        type: 'simulate',
        payload: {
          model: {
            species: [], parameters: {}, observables: [], reactions: [], reactionRules: [],
            simulationPhases: [{ method: 'nf' }]
          },
          options: { method: 'nf', t_end: 10, n_steps: 10 }
        }
      }
    });

    mockPostMessage.mockClear();

    // Trigger log with invalid number format that bypasses regex matching.
    // The regex is: /(?:^|\b)Sim\s*time\s*[:=]\s*([0-9.eE+-]+)/i
    // We can't really get `Number.isNaN(val)` to be true if it matches `[0-9.eE+-]+`
    // unless it is just "e", "-", "+" or something that isn't a valid number but passes the regex character class.
    console.log('Sim time: -e+'); // Passes regex but Number("-e+") is NaN

    await simulatePromise;

    // It shouldn't post a progress message because val is NaN
    const progressCalls = mockPostMessage.mock.calls.filter((call: any) => call[0]?.type === 'progress' && call[0]?.payload?.source === 'nfsim-console');
    expect(progressCalls.length).toBe(0);
  });
});

describe('bnglWorker - parse message', () => {
  let mockPostMessage: any;
  let mockAddEventListener: any;

  beforeEach(async () => {
    vi.resetModules();
    mockPostMessage = vi.fn();
    mockAddEventListener = vi.fn();
    (global as any).self = {
      postMessage: mockPostMessage,
      addEventListener: mockAddEventListener,
      location: { origin: '' }
    };
  });

  afterEach(() => {
    vi.clearAllMocks();
    delete (global as any).self;
  });

  it('should handle parse message and succeed', async () => {
    const engine = await import('@bngplayground/engine');
    (engine.parseBNGLWithANTLR as any).mockReturnValue({
      model: { some: 'model' },
      success: true,
      errors: []
    });
    (engine.requiresCompartmentResolution as any).mockReturnValue(false);

    await import('../../services/bnglWorker');

    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    const parsePromise = messageListener({
      origin: '',
      data: {
        id: 42,
        type: 'parse',
        payload: 'begin model\nend model'
      }
    });

    await parsePromise;

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'parse_success',
      payload: { some: 'model' },
      id: 42
    }));
  });

  it('should handle parse message and fail when model is not returned', async () => {
    const engine = await import('@bngplayground/engine');
    (engine.parseBNGLWithANTLR as any).mockReturnValue({
      model: null,
      success: false,
      errors: [{ line: 1, column: 1, message: 'Syntax error' }]
    });

    await import('../../services/bnglWorker');

    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    const parsePromise = messageListener({
      origin: '',
      data: {
        id: 42,
        type: 'parse',
        payload: 'invalid model'
      }
    });

    await parsePromise;

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'parse_error',
      id: 42,
      payload: expect.objectContaining({
        message: expect.stringContaining('BNGL parse error')
      })
    }));
  });

  it('should continue parsing when there are recoverable errors', async () => {
    const engine = await import('@bngplayground/engine');

    // NOTE: in bnglWorker, console.warn is intercepted to add to logBuffer and then call originalConsoleWarn
    // However, our string checking is tricky. Let's just mock the post message, and we know if we got parse_success, we must have continued
    (engine.parseBNGLWithANTLR as any).mockReturnValue({
      model: { some: 'model' },
      success: false,
      errors: [{ line: 1, column: 1, message: 'Recoverable error' }]
    });
    (engine.requiresCompartmentResolution as any).mockReturnValue(false);

    await import('../../services/bnglWorker');

    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    const parsePromise = messageListener({
      origin: '',
      data: {
        id: 42,
        type: 'parse',
        payload: 'model with recoverable error'
      }
    });

    await parsePromise;

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'parse_success',
      payload: { some: 'model' },
      id: 42
    }));
  });

  it('should resolve compartments if needed', async () => {
    const engine = await import('@bngplayground/engine');
    (engine.parseBNGLWithANTLR as any).mockReturnValue({
      model: { some: 'model' },
      success: true,
      errors: []
    });
    (engine.requiresCompartmentResolution as any).mockReturnValue(true);
    (engine.resolveCompartmentVolumes as any).mockReturnValue({ some: 'resolved_model' });

    await import('../../services/bnglWorker');

    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    const parsePromise = messageListener({
      origin: '',
      data: {
        id: 42,
        type: 'parse',
        payload: 'model with compartments'
      }
    });

    await parsePromise;

    expect(engine.resolveCompartmentVolumes).toHaveBeenCalled();
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'parse_success',
      payload: { some: 'resolved_model' },
      id: 42
    }));
  });
});

describe('bnglWorker - unrecognized message type', () => {
  let mockPostMessage: any;
  let mockAddEventListener: any;

  beforeEach(async () => {
    vi.resetModules();
    mockPostMessage = vi.fn();
    mockAddEventListener = vi.fn();
    (global as any).self = {
      postMessage: mockPostMessage,
      addEventListener: mockAddEventListener,
      location: { origin: '' }
    };
  });

  afterEach(() => {
    vi.clearAllMocks();
    delete (global as any).self;
  });

  it('should respond with worker_internal_error when an unrecognized message type is received', async () => {
    await import('../../services/bnglWorker');

    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    const parsePromise = messageListener({
      origin: '',
      data: {
        id: 99,
        type: 'unrecognized_action_type',
        payload: {}
      }
    });

    await parsePromise;

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: 99,
      type: 'worker_internal_error',
      payload: expect.objectContaining({
        message: expect.stringContaining('Worker received unrecognized message type: unrecognized_action_type')
      })
    }));
  });
});

describe('bnglWorker - getCacheSizes', () => {
  it('should call getEvaluatorCacheSizes and return its value', async () => {
    // The worker imports getCacheSizes as getEvaluatorCacheSizes from @bngplayground/engine
    const engine = await import('@bngplayground/engine');
    (engine.getCacheSizes as any).mockReturnValue({ evaluatorCache: 123 });

    const worker = await import('../../services/bnglWorker');
    const result = worker.getCacheSizes();

    // We expect the original exported name to have been called
    expect(engine.getCacheSizes).toHaveBeenCalled();
    expect(result).toEqual({ evaluatorCache: 123 });
  });
});

describe('bnglWorker simulation queue', () => {
  let mockPostMessage: ReturnType<typeof vi.fn>;
  let mockAddEventListener: ReturnType<typeof vi.fn>;
  let messageListener: (event: unknown) => Promise<void>;
  let originalConsoleLog: typeof console.log;
  let originalConsoleWarn: typeof console.warn;
  let originalConsoleError: typeof console.error;
  let originalConsoleDebug: typeof console.debug;

  const model = {
    parameters: {},
    moleculeTypes: [],
    species: [],
    observables: [],
    reactions: [{}],
    reactionRules: [],
  };
  const options = { method: 'ssa' as const, t_end: 1, n_steps: 1 };
  const result = { headers: ['time'], data: [{ time: 0 }] };

  const sendSimulation = async (id: number) => {
    await messageListener({
      origin: '',
      data: { id, type: 'simulate', payload: { model, options: { ...options } } },
    });
  };

  const sendCancel = async (requestId: number, targetId: number) => {
    await messageListener({
      origin: '',
      data: { id: requestId, type: 'cancel', payload: { targetId } },
    });
  };

  const terminalMessages = () => mockPostMessage.mock.calls
    .map((call) => call[0])
    .filter((message) => message?.type === 'simulate_success' || message?.type === 'simulate_error');

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mockPostMessage = vi.fn();
    mockAddEventListener = vi.fn();
    originalConsoleLog = console.log;
    originalConsoleWarn = console.warn;
    originalConsoleError = console.error;
    originalConsoleDebug = console.debug;
    (global as any).self = {
      postMessage: mockPostMessage,
      addEventListener: mockAddEventListener,
      location: { origin: '' },
    };

    await import('../../services/bnglWorker');
    messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];
  });

  afterEach(() => {
    console.log = originalConsoleLog;
    console.warn = originalConsoleWarn;
    console.error = originalConsoleError;
    console.debug = originalConsoleDebug;
    vi.clearAllMocks();
    delete (global as any).self;
  });

  it('runs simulations one at a time and preserves progress and terminal ids', async () => {
    const engine = await import('@bngplayground/engine');
    let resolveFirst!: (value: typeof result) => void;
    const firstResult = new Promise<typeof result>((resolve) => {
      resolveFirst = resolve;
    });

    vi.mocked(engine.simulate).mockImplementation(async (jobId, _model, _options, callbacks) => {
      callbacks.postMessage({ type: 'progress', payload: { jobId } });
      return jobId === 101 ? await firstResult : result;
    });

    await sendSimulation(101);
    await sendSimulation(102);

    expect(engine.simulate).toHaveBeenCalledTimes(1);
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: 101,
      type: 'progress',
      payload: { jobId: 101 },
    }));
    expect(mockPostMessage).not.toHaveBeenCalledWith(expect.objectContaining({
      id: 102,
      type: 'progress',
    }));

    resolveFirst(result);
    await vi.waitFor(() => expect(engine.simulate).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(terminalMessages()).toHaveLength(2));

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: 102,
      type: 'progress',
      payload: { jobId: 102 },
    }));
    expect(terminalMessages().map(({ id, type }) => ({ id, type }))).toEqual([
      { id: 101, type: 'simulate_success' },
      { id: 102, type: 'simulate_success' },
    ]);
  });

  it('continues with the next simulation after a rejection', async () => {
    const engine = await import('@bngplayground/engine');
    vi.mocked(engine.simulate)
      .mockRejectedValueOnce(new Error('first simulation failed'))
      .mockResolvedValueOnce(result as any);

    await sendSimulation(201);
    await sendSimulation(202);

    await vi.waitFor(() => expect(terminalMessages()).toHaveLength(2));
    expect(engine.simulate).toHaveBeenCalledTimes(2);
    expect(terminalMessages().map(({ id, type }) => ({ id, type }))).toEqual([
      { id: 201, type: 'simulate_error' },
      { id: 202, type: 'simulate_success' },
    ]);
    expect(terminalMessages()[0].payload).toEqual(expect.objectContaining({
      message: 'first simulation failed',
    }));
  });

  it('continues after cancelling the active simulation', async () => {
    const engine = await import('@bngplayground/engine');
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    vi.mocked(engine.simulate)
      .mockImplementationOnce(async (_jobId, _model, _options, callbacks) => {
        await firstGate;
        callbacks.checkCancelled();
        return result as any;
      })
      .mockResolvedValueOnce(result as any);

    await sendSimulation(301);
    await sendSimulation(302);
    await sendCancel(9001, 301);
    releaseFirst();

    await vi.waitFor(() => expect(terminalMessages()).toHaveLength(2));
    expect(engine.simulate).toHaveBeenCalledTimes(2);
    expect(terminalMessages().map(({ id, type }) => ({ id, type }))).toEqual([
      { id: 301, type: 'simulate_error' },
      { id: 302, type: 'simulate_success' },
    ]);
    expect(terminalMessages()[0].payload).toEqual(expect.objectContaining({ name: 'AbortError' }));
  });

  it('skips a cancelled queued simulation without blocking later work', async () => {
    const engine = await import('@bngplayground/engine');
    let resolveFirst!: (value: typeof result) => void;
    const firstResult = new Promise<typeof result>((resolve) => {
      resolveFirst = resolve;
    });

    vi.mocked(engine.simulate)
      .mockImplementationOnce(async () => await firstResult)
      .mockResolvedValueOnce(result as any);

    await sendSimulation(401);
    await sendSimulation(402);
    await sendSimulation(403);
    await sendCancel(9002, 402);
    resolveFirst(result);

    await vi.waitFor(() => expect(terminalMessages()).toHaveLength(3));
    expect(engine.simulate).toHaveBeenCalledTimes(2);
    expect(terminalMessages().map(({ id, type }) => ({ id, type }))).toEqual([
      { id: 401, type: 'simulate_success' },
      { id: 402, type: 'simulate_error' },
      { id: 403, type: 'simulate_success' },
    ]);
    expect(terminalMessages()[1].payload).toEqual(expect.objectContaining({ name: 'AbortError' }));
  });
});

describe('bnglWorker cached network expansion', () => {
  let mockPostMessage: ReturnType<typeof vi.fn>;
  let mockAddEventListener: ReturnType<typeof vi.fn>;
  let messageListener: (event: unknown) => Promise<void>;
  let originalConsoleLog: typeof console.log;
  let originalConsoleWarn: typeof console.warn;
  let originalConsoleError: typeof console.error;
  let originalConsoleDebug: typeof console.debug;

  const sourceModel = (k = 1) => ({
    parameters: { k },
    moleculeTypes: [],
    species: [{ name: 'A()', initialConcentration: 10 }],
    observables: [],
    reactions: [],
    reactionRules: [{
      name: 'decay', reactants: ['A()'], products: [], rate: 'k',
      isBidirectional: false, type: 'reaction',
    }],
  });

  const expandedModel = (model: ReturnType<typeof sourceModel>) => ({
    ...model,
    reactions: [{ reactants: ['A()'], products: [], rate: 'k', rateConstant: model.parameters.k }],
  });

  const sendAndWait = async (id: number, type: string, payload: unknown, terminalType: string) => {
    await messageListener({ origin: '', data: { id, type, payload } });
    await vi.waitFor(() => {
      expect(mockPostMessage.mock.calls.some(([message]: any[]) => message?.id === id && message?.type === terminalType)).toBe(true);
    });
  };

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mockPostMessage = vi.fn();
    mockAddEventListener = vi.fn();
    originalConsoleLog = console.log;
    originalConsoleWarn = console.warn;
    originalConsoleError = console.error;
    originalConsoleDebug = console.debug;
    (global as any).self = {
      postMessage: mockPostMessage,
      addEventListener: mockAddEventListener,
      location: { origin: '' },
    };

    const engine = await import('@bngplayground/engine');
    vi.mocked(engine.loadEvaluator).mockResolvedValue(undefined as never);
    vi.mocked(engine.generateExpandedNetwork).mockImplementation(async (model: any) => expandedModel(model));
    vi.mocked(engine.simulate).mockResolvedValue({ headers: ['time'], data: [{ time: 0 }] } as any);

    await import('../../services/bnglWorker');
    messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];
  });

  afterEach(() => {
    console.log = originalConsoleLog;
    console.warn = originalConsoleWarn;
    console.error = originalConsoleError;
    console.debug = originalConsoleDebug;
    vi.clearAllMocks();
    delete (global as any).self;
  });

  it('generates a cached base network once across repeated simulations', async () => {
    const engine = await import('@bngplayground/engine');
    await sendAndWait(1, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(2, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(3, 'simulate', { modelId: 1, parameterOverrides: {}, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');

    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(1);
    expect(engine.simulate).toHaveBeenCalledTimes(2);
    expect((vi.mocked(engine.simulate).mock.calls[1][1] as any).reactions).toHaveLength(1);
    const ordinaryResponse = mockPostMessage.mock.calls.map(([message]: any[]) => message)
      .find((message: any) => message.id === 2 && message.type === 'simulate_success');
    expect(ordinaryResponse.payload).not.toHaveProperty('expandedReactions');
    expect(ordinaryResponse.payload).not.toHaveProperty('speciesData');
  });

  it('returns the prepared network on explicit request without re-expanding it', async () => {
    const engine = await import('@bngplayground/engine');
    await sendAndWait(4, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(5, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(6, 'get_prepared_network', { modelId: 1 }, 'get_prepared_network_success');

    const response = mockPostMessage.mock.calls.map(([message]: any[]) => message)
      .find((message: any) => message.id === 6 && message.type === 'get_prepared_network_success');
    expect(response.payload.reactions).toHaveLength(1);
    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(1);
  });

  it('regenerates an evicted expanded network from the worker-owned source model', async () => {
    const engine = await import('@bngplayground/engine');
    await sendAndWait(20, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(21, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(22, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(23, 'simulate', { modelId: 2, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(24, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(25, 'simulate', { modelId: 3, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(26, 'get_prepared_network', { modelId: 1 }, 'get_prepared_network_success');

    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(4);
  });

  it('reports source-cache eviction when prepared-network retrieval is requested', async () => {
    for (let index = 0; index < 9; index += 1) {
      await sendAndWait(30 + index, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    }
    await sendAndWait(50, 'get_prepared_network', { modelId: 1 }, 'get_prepared_network_error');
    const error = mockPostMessage.mock.calls.map(([message]: any[]) => message)
      .find((message: any) => message.id === 50 && message.type === 'get_prepared_network_error');
    expect(error.payload.message).toContain('Cached model not found');
  });

  it('honors cancellation while lazily generating a prepared network', async () => {
    const engine = await import('@bngplayground/engine');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(engine.generateExpandedNetwork).mockImplementation(async (model: any, checkCancelled: any) => {
      await gate;
      checkCancelled();
      return expandedModel(model);
    });
    await sendAndWait(60, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    const pending = messageListener({ origin: '', data: { id: 61, type: 'get_prepared_network', payload: { modelId: 1 } } });
    await vi.waitFor(() => expect(engine.generateExpandedNetwork).toHaveBeenCalled());
    await messageListener({ origin: '', data: { id: 62, type: 'cancel', payload: { targetId: 61 } } });
    release();
    await pending;
    const error = mockPostMessage.mock.calls.map(([message]: any[]) => message)
      .find((message: any) => message.id === 61 && message.type === 'get_prepared_network_error');
    expect(error.payload).toEqual(expect.objectContaining({ name: 'AbortError' }));
  });

  it('reuses the cached topology for rate overrides without poisoning the baseline', async () => {
    const engine = await import('@bngplayground/engine');
    await sendAndWait(10, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(11, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(12, 'simulate', { modelId: 1, parameterOverrides: { k: 2 }, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(13, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');

    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(1);
    expect((vi.mocked(engine.simulate).mock.calls[1][1] as any).parameters.k).toBe(2);
    expect((vi.mocked(engine.simulate).mock.calls[2][1] as any).parameters.k).toBe(1);
  });

  it('warms and reuses a baseline topology when the first cached run has rate overrides', async () => {
    const engine = await import('@bngplayground/engine');
    await sendAndWait(70, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(71, 'simulate', {
      modelId: 1,
      parameterOverrides: { k: 2 },
      options: { method: 'ssa', t_end: 1, n_steps: 1 },
    }, 'simulate_success');
    await sendAndWait(72, 'simulate', {
      modelId: 1,
      parameterOverrides: { k: 3 },
      options: { method: 'ssa', t_end: 1, n_steps: 1 },
    }, 'simulate_success');

    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(1);
    expect((vi.mocked(engine.generateExpandedNetwork).mock.calls[0][0] as any).parameters.k).toBe(1);
    expect((vi.mocked(engine.simulate).mock.calls[0][1] as any).parameters.k).toBe(2);
    expect((vi.mocked(engine.simulate).mock.calls[1][1] as any).parameters.k).toBe(3);
  });

  it('refreshes seed amounts on the cached network without regeneration', async () => {
    const engine = await import('@bngplayground/engine');
    vi.mocked(engine.BNGLParser.evaluateExpression).mockImplementation((expr: string, params: Map<string, number>) => {
      if (expr === 'A0') return params.get('A0') ?? 0;
      return Number(expr);
    });
    const model = sourceModel();
    model.parameters = { ...model.parameters, A0: 100 };
    model.species = [{ name: 'A()', initialConcentration: 100, initialExpression: 'A0' }];

    await sendAndWait(14, 'cache_model', { model }, 'cache_model_success');
    await sendAndWait(15, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(16, 'simulate', { modelId: 1, parameterOverrides: { A0: 110 }, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');

    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(1);
    const updated = vi.mocked(engine.simulate).mock.calls[1][1] as any;
    expect(updated.parameters.A0).toBe(110);
    expect(updated.species[0].initialConcentration).toBeCloseTo(110);
  });

  it('routes pure NFsim runs through bng3_nf with original BNGL source even after warming the expanded cache', async () => {
    const engine = await import('@bngplayground/engine');
    const bnglSource = `begin model
begin parameters
  kf 1
end parameters
begin molecule types
  A()
end molecule types
begin seed species
  A() 10
end seed species
begin observables
  Molecules nA A()
end observables
begin reaction rules
  A() -> 0 kf
end reaction rules
end model`;
    await sendAndWait(16, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(17, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(18, 'simulate', { modelId: 1, bngl_source: bnglSource, options: { method: 'nf', t_end: 0.5, n_steps: 5, seed: 7 } }, 'simulate_success');

    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(1);
    const nfMsg = mockPostMessage.mock.calls
      .map(([message]: any[]) => message)
      .find((message: any) => message.id === 18 && message.type === 'simulate_success');
    expect(nfMsg).toBeDefined();
    const nfResult = materializeSimulationResult(nfMsg.payload) as any;
    expect(nfResult.provenance).toEqual(expect.objectContaining({
      network_free: true,
      xml_bypassed: true,
      fallback_used: false,
    }));
  });

  it('rejects pure NFsim runs explicitly without SSA fallback when BNGL source is missing', async () => {
    await sendAndWait(19, 'simulate', {
      model: sourceModel(),
      options: {
        method: 'nf',
        t_end: 1,
        n_steps: 1,
      },
    }, 'simulate_error');

    const errMsg = mockPostMessage.mock.calls
      .map(([message]: any[]) => message)
      .find((message: any) => message.id === 19 && message.type === 'simulate_error');
    expect(errMsg?.payload?.message).toContain('silent SSA/XML fallback is disabled');
  });

  it('rejects retired legacy ODE solvers explicitly without silent CVODE mapping', async () => {
    for (const [idx, solver] of (['rosenbrock23', 'rk45', 'webgpu_rk4'] as const).entries()) {
      const id = 90 + idx;
      await sendAndWait(id, 'simulate', {
        model: sourceModel(),
        options: { method: 'ode', solver: solver as any, t_end: 1, n_steps: 1 },
      }, 'simulate_error');
      const errMsg = mockPostMessage.mock.calls
        .map(([message]: any[]) => message)
        .find((message: any) => message.id === id && message.type === 'simulate_error');
      expect(errMsg?.payload?.message).toContain(solver);
      expect(errMsg?.payload?.message).toContain('not silently mapped to CVODE');
    }
  });

  it('removes the expanded network when its model is released', async () => {
    const engine = await import('@bngplayground/engine');
    await sendAndWait(20, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(21, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(22, 'release_model', { modelId: 1 }, 'release_model_success');
    await sendAndWait(23, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_error');

    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(1);
    expect(engine.simulate).toHaveBeenCalledTimes(1);
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: 23,
      type: 'simulate_error',
      payload: expect.objectContaining({ message: 'Cached model not found in worker' }),
    }));
  });

  it('evicts the least-recently-used expanded network independently of source models', async () => {
    const engine = await import('@bngplayground/engine');
    await sendAndWait(30, 'cache_model', { model: sourceModel(1) }, 'cache_model_success');
    await sendAndWait(31, 'cache_model', { model: sourceModel(2) }, 'cache_model_success');
    await sendAndWait(32, 'cache_model', { model: sourceModel(3) }, 'cache_model_success');

    await sendAndWait(33, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(34, 'simulate', { modelId: 2, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(35, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(36, 'simulate', { modelId: 3, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(3);

    await sendAndWait(37, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(3);

    await sendAndWait(38, 'simulate', { modelId: 2, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(4);
  });

  it('does not treat an empty generated network as reusable expansion state', async () => {
    const engine = await import('@bngplayground/engine');
    vi.mocked(engine.generateExpandedNetwork).mockImplementation(async (model: any) => ({
      ...model,
      reactions: [],
    }));
    await sendAndWait(40, 'cache_model', { model: sourceModel() }, 'cache_model_success');
    await sendAndWait(41, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');
    await sendAndWait(42, 'simulate', { modelId: 1, options: { method: 'ssa', t_end: 1, n_steps: 1 } }, 'simulate_success');

    expect(engine.generateExpandedNetwork).toHaveBeenCalledTimes(2);
  });

  it('routes atomize, bng3_interchange_export, JSON graphs, and analyse_network through BNG3 WASMs', async () => {
    const BNG_SOURCE = `begin model
begin parameters
  kf 0.1
  kr 0.01
end parameters
begin molecule types
  A(b)
  B(a)
end molecule types
begin seed species
  A(b) 100
  B(a) 50
end seed species
begin observables
  Molecules BoundAB A(b!1).B(a!1)
end observables
begin reaction rules
  A(b) + B(a) <-> A(b!1).B(a!1) kf, kr
end reaction rules
end model`;
    const getMsg = (msgId: number) =>
      mockPostMessage.mock.calls.map((c: any[]) => c[0]).find((m: any) => m?.id === msgId);

    await sendAndWait(401, 'bng3_interchange_export', {
      source: BNG_SOURCE,
      format: 'sbml',
    }, 'bng3_interchange_export_success');
    const sbmlXml = (getMsg(401).payload as { text: string }).text;
    expect(sbmlXml).toContain('<sbml');

    await sendAndWait(402, 'bng3_interchange_export', {
      source: BNG_SOURCE,
      format: 'omex',
    }, 'bng3_interchange_export_success');
    expect((getMsg(402).payload as { files: Array<{ path: string }> }).files.map((f) => f.path)).toContain('experiment.sedml');

    await sendAndWait(403, 'atomize', sbmlXml, 'atomize_success');
    expect((getMsg(403).payload as { success: boolean; bngl: string }).success).toBe(true);
    expect((getMsg(403).payload as { bngl: string }).bngl).toContain('begin reaction rules');

    const compSbml = `<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core" xmlns:comp="http://www.sbml.org/sbml/level3/version1/comp/version1" level="3" version="1" comp:required="true"><model id="m"/></sbml>`;
    await sendAndWait(404, 'atomize', compSbml, 'atomize_success');
    expect(getMsg(404).payload).toMatchObject({
      success: false,
      code: 'UNSUPPORTED_SBML_PACKAGE',
      unsupportedPackages: ['comp'],
      nativeRouteHint: 'bionetgen.from_sbml()',
    });

    await sendAndWait(405, 'bng3_export_text', {
      source: BNG_SOURCE,
      format: 'contactmap',
      outputFormat: 'json',
    }, 'bng3_export_text_success');
    expect(JSON.parse((getMsg(405).payload as { text: string }).text).nodes.length).toBeGreaterThan(0);

    await sendAndWait(406, 'bng3_export_text', {
      source: BNG_SOURCE,
      format: 'rinf',
      outputFormat: 'json',
    }, 'bng3_export_text_success');
    expect(Array.isArray(JSON.parse((getMsg(406).payload as { text: string }).text).nodes)).toBe(true);

    await sendAndWait(407, 'analyse_network', {
      graphType: 'species',
      nodeLabels: ['A', 'B', 'C'],
      edges: [{ from: 0, to: 1 }, { from: 1, to: 2 }],
      directed: true,
    }, 'analyse_network_success');
    expect((getMsg(407).payload as { nodeCount: number; edgeCount: number }).nodeCount).toBe(3);
    expect((getMsg(407).payload as { edgeCount: number }).edgeCount).toBe(2);
  });
});
