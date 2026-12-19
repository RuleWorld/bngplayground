import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const SIMPLE_SOURCE = `begin model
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

describe('mergeSimulationOptionsWithModelActionDefaults', () => {
  it('should not modify options if no model actions exist', async () => {
    const { mergeSimulationOptionsWithModelActionDefaults } = await import('../../services/bnglWorker');
    const options = { method: 'ode' as const };
    const model = { species: [], parameters: {}, observables: [], reactions: [], reactionRules: [] } as any;
    const result = mergeSimulationOptionsWithModelActionDefaults(options, model, 'ode');
    expect(result).toEqual(options);
  });

  it('should apply defaults from simulate action if they are not set in options', async () => {
    const { mergeSimulationOptionsWithModelActionDefaults } = await import('../../services/bnglWorker');
    const options = { method: 'ode' as const };
    const model = {
      species: [], parameters: {}, observables: [], reactions: [], reactionRules: [],
      actions: [{ type: 'simulate', args: { method: 'ode', t_end: 100, n_steps: 50, seed: 123 } }]
    } as any;
    const result = mergeSimulationOptionsWithModelActionDefaults(options, model, 'ode');
    expect(result.t_end).toBe(100);
    expect(result.n_steps).toBe(50);
    expect(result.seed).toBe(123);
  });

  it('should not override options that are already set', async () => {
    const { mergeSimulationOptionsWithModelActionDefaults } = await import('../../services/bnglWorker');
    const options = { method: 'ode' as const, t_end: 200, n_steps: 10 };
    const model = {
      species: [], parameters: {}, observables: [], reactions: [], reactionRules: [],
      actions: [{ type: 'simulate', args: { method: 'ode', t_end: 100, n_steps: 50 } }]
    } as any;
    const result = mergeSimulationOptionsWithModelActionDefaults(options, model, 'ode');
    expect(result.t_end).toBe(200);
    expect(result.n_steps).toBe(10);
  });

  it('should use simulate_method action if available', async () => {
    const { mergeSimulationOptionsWithModelActionDefaults } = await import('../../services/bnglWorker');
    const options = { method: 'nf' as const };
    const model = {
      species: [], parameters: {}, observables: [], reactions: [], reactionRules: [],
      actions: [{ type: 'simulate_nf', args: { t_end: 50, n_steps: 25, utl: 3, gml: 100000, equilibrate: 10 } }]
    } as any;
    const result = mergeSimulationOptionsWithModelActionDefaults(options, model, 'nf');
    expect(result.t_end).toBe(50);
    expect(result.n_steps).toBe(25);
    expect(result.utl).toBe(3);
    expect(result.gml).toBe(100000);
    expect(result.equilibrate).toBe(10);
  });
});

describe('bnglWorker - parse, errors, and cache sizes', () => {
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
    vi.restoreAllMocks();
    vi.clearAllMocks();
    delete (global as any).self;
  });

  it('handles parse message using BNG3 validation and returns parse_success', async () => {
    const bng3Loader = await import('../../services/bng3Loader');
    const valSpy = vi.spyOn(bng3Loader, 'inspectAndValidateWithBng3').mockResolvedValue({ valid: true } as any);

    await import('../../services/bnglWorker');
    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    await messageListener({
      origin: '',
      data: { id: 42, type: 'parse', payload: SIMPLE_SOURCE }
    });

    expect(valSpy).toHaveBeenCalledWith(SIMPLE_SOURCE, expect.any(String));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'parse_success',
      id: 42,
      payload: expect.objectContaining({
        parameters: expect.objectContaining({ kf: 0.1, kr: 0.01 }),
      }),
    }));
  });

  it('resolves compartment volumes during parse', async () => {
    const bng3Loader = await import('../../services/bng3Loader');
    const compMod = await import('../../services/bngl/CompartmentResolver');
    vi.spyOn(bng3Loader, 'inspectAndValidateWithBng3').mockResolvedValue({ valid: true } as any);
    const resolveSpy = vi.spyOn(compMod, 'resolveCompartmentVolumes').mockResolvedValue({
      parameters: {},
      moleculeTypes: [],
      species: [],
      observables: [],
      reactions: [],
      reactionRules: [],
      compartments: [{ name: 'c', dimension: 3, size: 2, resolvedVolume: 2 }],
    } as any);

    await import('../../services/bnglWorker');
    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    await messageListener({
      origin: '',
      data: {
        id: 43,
        type: 'parse',
        payload: `begin compartments\n  c 3 2\nend compartments`,
      }
    });

    expect(resolveSpy).toHaveBeenCalled();
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'parse_success',
      id: 43,
    }));
  });

  it('responds with worker_internal_error on unrecognized message type', async () => {
    await import('../../services/bnglWorker');
    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    await messageListener({
      origin: '',
      data: { id: 99, type: 'unrecognized_action_type', payload: {} }
    });

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: 99,
      type: 'worker_internal_error',
      payload: expect.objectContaining({
        message: expect.stringContaining('Worker received unrecognized message type: unrecognized_action_type')
      })
    }));
  });

  it('returns empty cache sizes after legacy evaluator removal', async () => {
    const worker = await import('../../services/bnglWorker');
    expect(worker.getCacheSizes()).toEqual({});
  });

  it('fails explicitly when simulate or generate_network is invoked without BNGL source', async () => {
    await import('../../services/bnglWorker');
    const messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];

    await messageListener({
      origin: '',
      data: {
        id: 77,
        type: 'simulate',
        payload: {
          model: { parameters: {}, moleculeTypes: [], species: [], observables: [], reactions: [], reactionRules: [] },
          options: { method: 'ode', t_end: 10, n_steps: 10 },
        },
      },
    });

    await vi.waitFor(() => {
      expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
        id: 77,
        type: 'simulate_error',
        payload: expect.objectContaining({
          message: expect.stringMatching(/requires original BNGL source/i),
        }),
      }));
    });
  });
});

describe('bnglWorker simulation queue & cancellation', () => {
  let mockPostMessage: ReturnType<typeof vi.fn>;
  let mockAddEventListener: ReturnType<typeof vi.fn>;
  let messageListener: (event: unknown) => Promise<void>;

  const model = {
    parameters: { kf: 0.1 },
    moleculeTypes: [],
    species: [],
    observables: [{ name: 'BoundAB', type: 'molecules', pattern: 'A(b!1).B(a!1)' }],
    reactions: [],
    reactionRules: [],
    bnglSource: SIMPLE_SOURCE,
  };
  const options = { method: 'ssa' as const, t_end: 1, n_steps: 1 };
  const result = { headers: ['time', 'BoundAB'], data: [{ time: 0, BoundAB: 0 }] };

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
    (global as any).self = {
      postMessage: mockPostMessage,
      addEventListener: mockAddEventListener,
      location: { origin: '' },
    };

    await import('../../services/bnglWorker');
    messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    delete (global as any).self;
  });

  it('runs simulations one at a time and continues after rejection', async () => {
    const bng3Loader = await import('../../services/bng3Loader');
    let resolveFirst!: (value: any) => void;
    const firstPromise = new Promise((r) => { resolveFirst = r; });

    const spy = vi.spyOn(bng3Loader, 'runFiniteActionsWithBng3')
      .mockImplementationOnce(async () => await firstPromise as any)
      .mockRejectedValueOnce(new Error('second failed'))
      .mockResolvedValueOnce(result as any);

    await sendSimulation(101);
    await sendSimulation(102);
    await sendSimulation(103);
    expect(spy).toHaveBeenCalledTimes(1);

    resolveFirst(result);
    await vi.waitFor(() => expect(terminalMessages()).toHaveLength(3));
    expect(terminalMessages().map(({ id, type }) => ({ id, type }))).toEqual([
      { id: 101, type: 'simulate_success' },
      { id: 102, type: 'simulate_error' },
      { id: 103, type: 'simulate_success' },
    ]);
  });

  it('skips a cancelled queued simulation without blocking later work', async () => {
    const bng3Loader = await import('../../services/bng3Loader');
    let resolveFirst!: (value: any) => void;
    const firstPromise = new Promise((r) => { resolveFirst = r; });

    vi.spyOn(bng3Loader, 'runFiniteActionsWithBng3')
      .mockImplementationOnce(async () => await firstPromise as any)
      .mockResolvedValueOnce(result as any);

    await sendSimulation(401);
    await sendSimulation(402);
    await sendSimulation(403);
    await sendCancel(9002, 402);
    resolveFirst(result);

    await vi.waitFor(() => expect(terminalMessages()).toHaveLength(3));
    expect(terminalMessages().map(({ id, type }) => ({ id, type }))).toEqual([
      { id: 401, type: 'simulate_success' },
      { id: 402, type: 'simulate_error' },
      { id: 403, type: 'simulate_success' },
    ]);
    expect(terminalMessages()[1].payload).toEqual(expect.objectContaining({ name: 'AbortError' }));
  });
});

describe('bnglWorker real BNG3 WASM interchange & graph tests', () => {
  let mockPostMessage: ReturnType<typeof vi.fn>;
  let mockAddEventListener: ReturnType<typeof vi.fn>;
  let messageListener: (event: unknown) => Promise<void>;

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
    (global as any).self = {
      postMessage: mockPostMessage,
      addEventListener: mockAddEventListener,
      location: { origin: '' },
    };
    await import('../../services/bnglWorker');
    messageListener = mockAddEventListener.mock.calls.find((c: any) => c[0] === 'message')[1];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    delete (global as any).self;
  });

  it('routes atomize, bng3_interchange_export, JSON graphs, and analyse_network through BNG3 WASMs', async () => {
    const getMsg = (msgId: number) =>
      mockPostMessage.mock.calls.map((c: any[]) => c[0]).find((m: any) => m?.id === msgId);

    await sendAndWait(401, 'bng3_interchange_export', {
      source: SIMPLE_SOURCE,
      format: 'sbml',
    }, 'bng3_interchange_export_success');
    const sbmlXml = (getMsg(401).payload as { text: string }).text;
    expect(sbmlXml).toContain('<sbml');

    await sendAndWait(402, 'bng3_interchange_export', {
      source: SIMPLE_SOURCE,
      format: 'omex',
    }, 'bng3_interchange_export_success');
    expect((getMsg(402).payload as { files: Array<{ path: string }> }).files.map((f) => f.path)).toContain('experiment.sedml');

    await sendAndWait(403, 'atomize', sbmlXml, 'atomize_success');
    expect((getMsg(403).payload as { success: boolean; bngl: string }).success).toBe(true);
    expect((getMsg(403).payload as { bngl: string }).bngl).toContain('begin reaction rules');

    const compSbml = `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core" xmlns:comp="http://www.sbml.org/sbml/level3/version1/comp/version1" level="3" version="1" comp:required="true">
  <model id="m">
    <listOfCompartments><compartment id="c" spatialDimensions="3" size="1" constant="true"/></listOfCompartments>
    <listOfSpecies><species id="X" compartment="c" initialConcentration="5" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/></listOfSpecies>
  </model>
</sbml>`;
    await sendAndWait(404, 'atomize', compSbml, 'atomize_success');
    expect((getMsg(404).payload as { success: boolean; bngl: string }).success).toBe(true);
    expect((getMsg(404).payload as { bngl: string }).bngl).toContain('begin model');

    const fbcSbml = `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core" xmlns:fbc="http://www.sbml.org/sbml/level3/version1/fbc/version2" level="3" version="1" fbc:required="false">
  <model id="m_fbc" fbc:strict="true">
    <listOfCompartments><compartment id="c" spatialDimensions="3" size="1" constant="true"/></listOfCompartments>
    <listOfSpecies><species id="X" compartment="c" initialConcentration="1" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/></listOfSpecies>
    <fbc:listOfObjectives fbc:activeObjective="obj">
      <fbc:objective fbc:id="obj" fbc:type="maximize"/>
    </fbc:listOfObjectives>
  </model>
</sbml>`;
    await sendAndWait(408, 'atomize', fbcSbml, 'atomize_success');
    expect(getMsg(408).payload).toMatchObject({
      success: false,
      code: 'UNSUPPORTED_SBML_PACKAGE',
      unsupportedPackages: ['fbc'],
      nativeRouteHint: 'bionetgen.from_sbml()',
    });

    await sendAndWait(405, 'bng3_export_text', {
      source: SIMPLE_SOURCE,
      format: 'contactmap',
      outputFormat: 'json',
    }, 'bng3_export_text_success');
    expect(JSON.parse((getMsg(405).payload as { text: string }).text).nodes.length).toBeGreaterThan(0);

    await sendAndWait(406, 'bng3_export_text', {
      source: SIMPLE_SOURCE,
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
