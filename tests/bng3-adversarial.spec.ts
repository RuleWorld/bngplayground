import { afterEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  BNG_HOST_ABI_VERSION,
  Bng3UnsupportedSbmlError,
  analyzeWithBng3,
  bnglToExportWithBng3,
  evalObservableWithBng3,
  generateNetworkWithBng3,
  getBng3Client,
  getPinnedBng3Manifest,
  resetBng3Loaders,
  runFiniteActionsWithBng3,
  runNfWithBng3,
  sbmlToBnglWithBng3,
  setBng3Manifest,
  setBng3ModuleFactoryOverride,
} from '../services/bng3Loader';
import { assertSupportedSolver, isRetiredLegacySolver } from '../services/legacySolverGuard';
import { BnglWorkerPool, isSharedEnsembleResultsHandle, materializeSharedSimulationResult } from '../services/BnglWorkerPool';
import { SolveCoordinator } from '../src/lib/solveCoordinator';
import {
  bng3NodeParameterScan,
  bng3NodeSimulate,
  loadPinnedMcpManifest,
} from '../packages/mcp-server/src/bng3NodeClient.js';
import { handleSimulate } from '../packages/mcp-server/src/handlers/simulate.js';
import { handleParameterScan } from '../packages/mcp-server/src/handlers/parameterScan.js';
import { handleGenerateNetwork } from '../packages/mcp-server/src/handlers/generateNetwork.js';
import { handleComputeFim } from '../packages/mcp-server/src/handlers/computeFim.js';
import { handleSobolSensitivity } from '../packages/mcp-server/src/handlers/sobolSensitivity.js';
import { handlePerturbationScreen } from '../packages/mcp-server/src/handlers/perturbationScreen.js';
import { handlePKPD } from '../packages/mcp-server/src/handlers/pkpd.js';

const SIMPLE_BNGL = `begin model
begin parameters
  kf 0.1
  kr 0.01
  A0 100
end parameters
begin molecule types
  A(b)
  B(a)
end molecule types
begin seed species
  A(b) A0
  B(a) 50
end seed species
begin observables
  Molecules FreeA A(b)
  Molecules Complex A(b!1).B(a!1)
end observables
begin reaction rules
  A(b) + B(a) <-> A(b!1).B(a!1) kf, kr
end reaction rules
end model`;

const FIXED_SPECIES_BNGL = `begin model
begin parameters
  k1 0.1
end parameters
begin molecule types
  A()
  B()
end molecule types
begin seed species
  $A() 100
  B() 0
end seed species
begin observables
  Molecules ObsA A()
  Molecules ObsB B()
end observables
begin reaction rules
  A() -> B() k1
end reaction rules
end model`;

const FIXED_SPECIES_SS_BNGL = `begin model
begin parameters
  k1 0.1
  k2 0.2
end parameters
begin molecule types
  A()
  B()
end molecule types
begin seed species
  $A() 100
  B() 0
end seed species
begin observables
  Molecules ObsA A()
  Molecules ObsB B()
end observables
begin reaction rules
  A() -> B() k1
  B() -> 0 k2
end reaction rules
end model`;

const POLYMER_BNGL = `begin model
begin parameters
  kf 0.05
  kr 0.01
end parameters
begin molecule types
  A(l,r)
end molecule types
begin seed species
  A(l,r) 50
end seed species
begin observables
  Molecules Monomers A(l,r)
  Molecules Bonds A(r!+)
end observables
begin reaction rules
  A(r) + A(l) <-> A(r!1).A(l!1) kf, kr
end reaction rules
end model`;

const MIXED_SSA_ODE_BNGL = `begin model
begin parameters
  k_prod 25
  k_deg 0.05
end parameters
begin molecule types
  X()
end molecule types
begin seed species
  X() 10
end seed species
begin observables
  Molecules X_obs X()
end observables
begin reaction rules
  0 -> X() k_prod
  X() -> 0 k_deg
end reaction rules
end model
begin actions
  generate_network({overwrite=>1})
  simulate({method=>"ssa", t_start=>0, t_end=>10, n_steps=>10, seed=>42})
  simulate({method=>"ode", t_start=>10, t_end=>20, n_steps=>10, continue=>1})
end actions`;

const EMPTY_ZERO_SPECIES_BNGL = `begin model
begin parameters
  k1 1
end parameters
begin molecule types
  A()
end molecule types
begin seed species
end seed species
begin observables
end observables
begin reaction rules
end reaction rules
end model`;

const ZERO_OBS_BNGL = `begin model
begin parameters
  k1 0.1
end parameters
begin molecule types
  A()
end molecule types
begin seed species
  A() 10
end seed species
begin observables
end observables
begin reaction rules
  A() -> 0 k1
end reaction rules
end model`;

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('BNG3 Adversarial Probe Suite', () => {
  afterEach(() => {
    setBng3ModuleFactoryOverride('bng3_finite', null);
    setBng3ModuleFactoryOverride('bng3_nf', null);
    setBng3ModuleFactoryOverride('bng3_interchange', null);
    setBng3Manifest(null);
    resetBng3Loaders();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. Hidden TS fallbacks & silent solver aliasing
  // =========================================================================
  describe('1. Retired solver rejection & no silent solver/backend aliasing', () => {
    it('rejects retired legacy solvers regardless of case or surrounding whitespace in legacySolverGuard', () => {
      for (const s of ['rosenbrock23', 'rk45', 'webgpu_rk4']) {
        expect(() => assertSupportedSolver(s)).toThrow(/UNSUPPORTED_LEGACY_SOLVER|retired/i);
        expect(isRetiredLegacySolver(s)).toBe(true);
      }
      for (const variant of ['ROSENBROCK23', ' rk45 ', 'WebGPU_RK4']) {
        expect(() => assertSupportedSolver(variant)).toThrow(/UNSUPPORTED_LEGACY_SOLVER|retired/i);
      }
    });

    it('bnglService.simulateWithSourceOverrides rejects retired/unknown solvers and preserves euler without aliasing to auto', async () => {
      vi.resetModules();
      const posted: any[] = [];
      class MockWorker {
        listeners = new Map<string, Function[]>();
        addEventListener(ev: string, fn: Function) {
          const arr = this.listeners.get(ev) ?? [];
          arr.push(fn);
          this.listeners.set(ev, arr);
        }
        postMessage(msg: any) {
          posted.push(msg);
          queueMicrotask(() => {
            const cbs = this.listeners.get('message') ?? [];
            cbs.forEach((cb) =>
              cb({
                data: {
                  id: msg.id,
                  type: 'run_actions_success',
                  payload: { headers: ['time'], data: [{ time: 0 }] },
                },
              }),
            );
          });
        }
        terminate() {}
      }
      vi.stubGlobal('Worker', MockWorker);
      const { bnglService } = await import('../services/bnglService');

      await expect(
        bnglService.simulateWithSourceOverrides(SIMPLE_BNGL, undefined, {
          method: 'ode',
          solver: 'ROSENBROCK23' as any,
          t_end: 1,
          n_steps: 5,
        }),
      ).rejects.toThrow(/retired|UNSUPPORTED_LEGACY_SOLVER/i);

      await expect(
        bnglService.simulateWithSourceOverrides(SIMPLE_BNGL, undefined, {
          method: 'ode',
          solver: 'unknown_bogus_solver' as any,
          t_end: 1,
          n_steps: 5,
        }),
      ).rejects.toThrow(/solver/i);

      await bnglService.simulateWithSourceOverrides(SIMPLE_BNGL, undefined, {
        method: 'ode',
        solver: 'euler' as any,
        t_end: 1,
        n_steps: 5,
      });
      const lastReq = posted.at(-1);
      expect(lastReq?.payload?.phaseOptions?.solver).toBe('euler');

      bnglService.terminate('test cleanup');
    });

    it('bnglWorker fails loudly on method="nf" and mixed NF phases when original BNGL source is missing (no TS NFsimRunner fallback)', async () => {
      vi.resetModules();
      const posted: any[] = [];
      let messageHandler: ((ev: any) => Promise<void>) | undefined;
      (globalThis as any).self = {
        location: { origin: '' },
        postMessage: (msg: any) => posted.push(msg),
        addEventListener: (ev: string, fn: any) => {
          if (ev === 'message') messageHandler = fn;
        },
      };

      await import('../services/bnglWorker');
      expect(messageHandler).toBeDefined();

      // Pure NF without BNGL source
      await messageHandler!({
        origin: '',
        data: {
          id: 1,
          type: 'simulate',
          payload: {
            model: {
              moleculeTypes: [{ name: 'A', components: ['b'] }],
              species: [{ name: 'A(b)', initialConcentration: 10 }],
              parameters: { k: 0.1 },
              observables: [{ name: 'ObsA', type: 'molecules', pattern: 'A(b)' }],
              reactions: [],
              reactionRules: [{ reactants: ['A(b)'], products: [], rate: 'k', isBidirectional: false }],
            },
            options: { method: 'nf', t_end: 1, n_steps: 5 },
          },
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      const pureNfResp = posted.find((m) => m.id === 1 && m.type !== 'progress');
      expect(pureNfResp?.type).toBe('simulate_error');
      expect(pureNfResp?.payload?.message).toMatch(/original BNGL source|silent.*fallback.*disabled/i);

      // Mixed NF + ODE phases without BNGL source must ALSO fail at the BNG3 boundary, NOT invoke legacy TS simulate()
      await messageHandler!({
        origin: '',
        data: {
          id: 2,
          type: 'simulate',
          payload: {
            model: {
              moleculeTypes: [{ name: 'A', components: ['b'] }],
              species: [{ name: 'A(b)', initialConcentration: 10 }],
              parameters: { k: 0.1 },
              observables: [{ name: 'ObsA', type: 'molecules', pattern: 'A(b)' }],
              reactions: [],
              reactionRules: [{ reactants: ['A(b)'], products: [], rate: 'k', isBidirectional: false }],
              simulationPhases: [
                { method: 'nf', t_end: 1, n_steps: 5 },
                { method: 'ode', t_end: 2, n_steps: 5, continue: true },
              ],
            },
            options: { method: 'default', t_end: 1, n_steps: 5 },
          },
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      const mixedNfResp = posted.find((m) => m.id === 2 && m.type !== 'progress');
      expect(mixedNfResp?.type).toBe('simulate_error');
      expect(mixedNfResp?.payload?.message).toMatch(/original BNGL source|silent.*fallback.*disabled/i);

      delete (globalThis as any).self;
    });

    it('probes bng3_interchange failures cleanly and recovers for subsequent calls', async () => {
      await expect(sbmlToBnglWithBng3({ sbmlXml: '<not-sbml><broken' })).rejects.toThrow();
      await expect(sbmlToBnglWithBng3({ sbmlXml: '   ' })).rejects.toThrow();
      await expect(
        bnglToExportWithBng3({ bnglSource: 'begin model\nbroken syntax', format: 'sbml' }),
      ).rejects.toThrow();
      await expect(
        analyzeWithBng3({ analysis: 'nonexistent_analysis', bnglSource: SIMPLE_BNGL }),
      ).rejects.toThrow();
      await expect(
        analyzeWithBng3({ analysis: 'nca', options: { times: [], concentrations: [], dose: 10 } }),
      ).rejects.toThrow();

      // Subsequent valid call on same cached bng3_interchange client must succeed
      const crnt = await analyzeWithBng3({ analysis: 'crnt', bnglSource: SIMPLE_BNGL });
      expect(crnt.result.deficiency).toBe(0);
    });

    it('handles writeSBML() inside authored begin actions without hitting unimplemented PR-P1 yield error', async () => {
      const bnglWithWriteSbml = `${SIMPLE_BNGL}
begin actions
  generate_network({overwrite=>1})
  writeSBML()
  simulate({method=>"ode", t_end=>1, n_steps=>5})
end actions`;
      const res = await runFiniteActionsWithBng3({
        bnglSource: bnglWithWriteSbml,
        mode: 'authored',
      });
      expect(res.data.length).toBeGreaterThan(0);
    });
  });

  // =========================================================================
  // 2. Concurrency & lifecycle edge cases
  // =========================================================================
  describe('2. Concurrency, SolveCoordinator, AbortSignal/restart(), and BnglWorkerPool', () => {
    it('SolveCoordinator does not deadlock slider re-solves if cancel() occurs during a full run', () => {
      const coord = new SolveCoordinator();
      const fullToken = coord.beginFullRun();
      expect(coord.requestParameterSolve()).toBeNull();
      expect(coord.hasPendingParameterEdit()).toBe(true);

      // User cancels while full run is in flight
      coord.cancel();
      expect(coord.hasPendingParameterEdit()).toBe(false);

      // Full run finally block settles after cancel()
      expect(coord.endFullRun(fullToken)).toBe('idle');
      expect(coord.isFullRunActive()).toBe(false);

      // Subsequent slider edit MUST be accepted, not permanently locked out
      const nextToken = coord.requestParameterSolve();
      expect(nextToken).not.toBeNull();
      expect(nextToken?.owner).toBe('parameter');
    });

    it('bnglService drops stale responses after AbortSignal and recovers after restart() for overrides, getPreparedNetwork, and evalObservable', async () => {
      vi.resetModules();
      const workers: any[] = [];
      class MockWorker {
        listeners = new Map<string, Function[]>();
        terminated = false;
        posted: any[] = [];
        constructor() {
          workers.push(this);
        }
        addEventListener(ev: string, fn: Function) {
          const arr = this.listeners.get(ev) ?? [];
          arr.push(fn);
          this.listeners.set(ev, arr);
        }
        postMessage(msg: any) {
          this.posted.push(msg);
        }
        emit(data: any) {
          (this.listeners.get('message') ?? []).forEach((cb) => cb({ data }));
        }
        terminate() {
          this.terminated = true;
        }
      }
      vi.stubGlobal('Worker', MockWorker);

      const { bnglService } = await import('../services/bnglService');
      const w0 = workers[0];

      // 1. Parse model
      const parsePromise = bnglService.parse(SIMPLE_BNGL);
      await flushMicrotasks();
      const parseReq = w0.posted.find((m: any) => m.type === 'parse');
      const mockModel = {
        name: 'simple',
        parameters: { kf: 0.1, kr: 0.01, A0: 100 },
        moleculeTypes: [{ name: 'A', components: ['b'] }, { name: 'B', components: ['a'] }],
        species: [{ name: 'A(b)', initialConcentration: 100 }, { name: 'B(a)', initialConcentration: 50 }],
        observables: [{ name: 'FreeA', type: 'molecules', pattern: 'A(b)' }],
        reactions: [],
        reactionRules: [],
      } as any;
      w0.emit({ id: parseReq.id, type: 'parse_success', payload: mockModel });
      await parsePromise;

      // 2. Start simulation then abort via AbortSignal
      const ac = new AbortController();
      const simPromise1 = bnglService.simulate(mockModel, { method: 'ode', t_end: 1, n_steps: 5 }, { signal: ac.signal });
      await flushMicrotasks();
      const cacheReq1 = w0.posted.find((m: any) => m.type === 'cache_model');
      w0.emit({ id: cacheReq1.id, type: 'cache_model_success', payload: { modelId: 1 } });
      await flushMicrotasks();
      const simReq1 = w0.posted.find((m: any) => m.type === 'simulate');
      expect(simReq1).toBeDefined();

      ac.abort('slider superseded');
      await expect(simPromise1).rejects.toMatchObject({ name: 'AbortError' });

      // Late worker reply for aborted request must be silently ignored (ignoredResponseIds)
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      w0.emit({
        id: simReq1.id,
        type: 'simulate_success',
        payload: { headers: ['time', 'FreeA'], data: [{ time: 0, FreeA: 100 }] },
      });
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('unknown message id'),
        expect.anything(),
      );

      // 3. Start another simulation then restart() mid-run
      const simPromise2 = bnglService.simulatePreparedWithOverrides({ kf: 0.2 }, { method: 'ode', t_end: 1, n_steps: 5 });
      await flushMicrotasks();
      bnglService.restart();
      expect(w0.terminated).toBe(true);
      await expect(simPromise2).rejects.toThrow(/Restarting/);
      expect(workers.length).toBe(2);

      const w1 = workers[1];

      // 4. Subsequent parameter override re-hydrates cached model on new worker w1
      const simPromise3 = bnglService.simulatePreparedWithOverrides({ kf: 0.5 }, { method: 'ode', t_end: 1, n_steps: 5 });
      await flushMicrotasks();
      const cacheReq2 = w1.posted.find((m: any) => m.type === 'cache_model');
      expect(cacheReq2).toBeDefined();
      expect(cacheReq2.payload.source).toBe(SIMPLE_BNGL);
      w1.emit({ id: cacheReq2.id, type: 'cache_model_success', payload: { modelId: 1 } });
      await flushMicrotasks();
      const simReq2 = w1.posted.find((m: any) => m.type === 'simulate');
      expect(simReq2.payload.parameterOverrides).toEqual({ kf: 0.5 });
      w1.emit({
        id: simReq2.id,
        type: 'simulate_success',
        payload: { headers: ['time', 'FreeA'], data: [{ time: 0, FreeA: 100 }] },
      });
      const res3 = await simPromise3;
      expect(res3.data).toEqual([{ time: 0, FreeA: 100 }]);

      // 5. getPreparedNetwork works after restart()
      const netPromise = bnglService.getPreparedNetwork({ kf: 0.5 });
      await flushMicrotasks();
      const netReq = w1.posted.find((m: any) => m.type === 'get_prepared_network');
      expect(netReq).toBeDefined();
      w1.emit({ id: netReq.id, type: 'get_prepared_network_success', payload: mockModel });
      await expect(netPromise).resolves.toMatchObject({ name: 'simple' });

      // 6. evalObservable works after restart() using retainedSource and retainedParameterOverrides
      const evalPromise = bnglService.evalObservable('A(b)');
      await flushMicrotasks();
      const evalReq = w1.posted.find((m: any) => m.type === 'bng3_eval_observable');
      expect(evalReq).toBeDefined();
      expect(evalReq.payload.source).toBe(SIMPLE_BNGL);
      expect(evalReq.payload.parameterOverrides).toEqual({ kf: 0.5 });
      w1.emit({
        id: evalReq.id,
        type: 'bng3_eval_observable_success',
        payload: { ok: true, value: 100, matching_species_count: 1 },
      });
      await expect(evalPromise).resolves.toMatchObject({ value: 100 });

      bnglService.terminate('test cleanup');
    });

    it('real BNG3 session_update re-evaluates dependent seed concentrations across parameter overrides', async () => {
      // First verify session_open with parameter_overrides works
      const openedRes = await runFiniteActionsWithBng3({
        bnglSource: SIMPLE_BNGL,
        parameterOverrides: { A0: 250 },
        mode: 'one_phase',
        phaseOptions: { method: 'ode', solver: 'cvode', t_end: 0.1, n_steps: 2 },
      });
      expect(openedRes.data[0].FreeA).toBeCloseTo(250, 6);

      // Now verify persistent session_update (used by slider re-solves in bnglWorker.ts!)
      const client = await getBng3Client('bng3_finite');
      const opened = client.sessionOpen({
        bngl_source: SIMPLE_BNGL,
        source_name: 'override_seed_test.bngl',
      });
      expect(opened.ok).toBe(true);
      const h = opened.session_handle!;
      try {
        expect(
          client.sessionUpdate({
            session_handle: h,
            actions: [
              { op: 'saveParameters', label: '__baseline__' },
              { op: 'saveConcentrations', label: '__baseline__' },
            ],
          }).ok,
        ).toBe(true);

        // Run 1: A0 = 250 via session_update
        expect(
          client.sessionUpdate({
            session_handle: h,
            actions: [
              { op: 'resetParameters', label: '__baseline__' },
              { op: 'resetConcentrations', label: '__baseline__' },
            ],
            parameter_overrides: { A0: 250 },
          }).ok,
        ).toBe(true);
        const r1 = client.sessionRunActions({
          session_handle: h,
          mode: 'one_phase',
          phase_options: { method: 'ode', solver: 'cvode', t_end: 0.1, n_steps: 2 },
        });
        expect(r1.response.ok).toBe(true);
        const obs1 = r1.buffers.get('observables') as Float64Array;
        expect(obs1[0]).toBeCloseTo(250, 6);
      } finally {
        client.releaseHandle(h);
      }
    });

    it('BnglWorkerPool recovers after partial worker failure and WASM trap/crash in runEnsemble', async () => {
      const mockWorkers: any[] = [];
      class MockPoolWorker {
        handlers = new Map<string, Function[]>();
        posted: any[] = [];
        terminated = false;
        constructor() {
          mockWorkers.push(this);
        }
        addEventListener(ev: string, cb: Function) {
          const arr = this.handlers.get(ev) ?? [];
          arr.push(cb);
          this.handlers.set(ev, arr);
        }
        removeEventListener(ev: string, cb: Function) {
          this.handlers.set(ev, (this.handlers.get(ev) ?? []).filter((f) => f !== cb));
        }
        postMessage(msg: any) {
          this.posted.push(msg);
        }
        emit(ev: string, data: any) {
          (this.handlers.get(ev) ?? []).forEach((cb) => cb(data));
        }
        terminate() {
          this.terminated = true;
        }
      }
      vi.stubGlobal('Worker', MockPoolWorker);

      const pool = new BnglWorkerPool(2);
      const model = { species: [], reactions: [], reactionRules: [] } as any;

      // Run 1: worker 0 traps with RuntimeError: unreachable during initial wave, worker 1 succeeds
      const p1 = pool.runEnsemble(model, { method: 'ssa', t_end: 1, n_steps: 2 }, 3);
      await flushMicrotasks();
      const [w0, w1] = mockWorkers;
      const c0 = w0.posted[0];
      const c1 = w1.posted[0];
      w0.emit('message', { data: { id: c0.id, type: 'cache_model_success', payload: { modelId: 10 } } });
      w1.emit('message', { data: { id: c1.id, type: 'cache_model_success', payload: { modelId: 11 } } });
      await flushMicrotasks();

      const s0 = w0.posted[1];
      const s1 = w1.posted[1];
      w0.emit('message', {
        data: {
          id: s0.id,
          type: 'worker_internal_error',
          payload: { message: 'RuntimeError: unreachable (WASM trap)' },
        },
      });
      w1.emit('message', {
        data: {
          id: s1.id,
          type: 'simulate_success',
          payload: { headers: ['time', 'A'], data: [{ time: 0, A: 1 }, { time: 1, A: 2 }] },
        },
      });
      await flushMicrotasks();
      const rel1 = w1.posted.find((m: any) => m.type === 'release_model');
      if (rel1) {
        w1.emit('message', { data: { id: rel1.id, type: 'release_model_success', payload: { modelId: 11 } } });
      }

      await expect(p1).rejects.toThrow(/unreachable/i);
      expect(w0.terminated).toBe(true);
      expect(mockWorkers.length).toBe(3); // w0 respawned as w2

      // Run 2: next runEnsemble succeeds using respawned worker w2 + existing w1
      const w2 = mockWorkers[2];
      const p2 = pool.runEnsemble(model, { method: 'ssa', t_end: 1, n_steps: 2 }, 2);
      await flushMicrotasks();
      const c2_a = w2.posted.at(-1);
      const c2_b = w1.posted.at(-1);
      w2.emit('message', { data: { id: c2_a.id, type: 'cache_model_success', payload: { modelId: 20 } } });
      w1.emit('message', { data: { id: c2_b.id, type: 'cache_model_success', payload: { modelId: 21 } } });
      await flushMicrotasks();

      const s2_a = w2.posted.at(-1);
      const s2_b = w1.posted.at(-1);
      w2.emit('message', {
        data: {
          id: s2_a.id,
          type: 'simulate_success',
          payload: { headers: ['time', 'A'], data: [{ time: 0, A: 1 }, { time: 1, A: 3 }] },
        },
      });
      w1.emit('message', {
        data: {
          id: s2_b.id,
          type: 'simulate_success',
          payload: { headers: ['time', 'A'], data: [{ time: 0, A: 1 }, { time: 1, A: 4 }] },
        },
      });
      await flushMicrotasks();
      const rel2_a = w2.posted.at(-1);
      const rel2_b = w1.posted.at(-1);
      w2.emit('message', { data: { id: rel2_a.id, type: 'release_model_success', payload: { modelId: 20 } } });
      w1.emit('message', { data: { id: rel2_b.id, type: 'release_model_success', payload: { modelId: 21 } } });

      const res2 = await p2;
      if (isSharedEnsembleResultsHandle(res2)) {
        expect(res2.runCount).toBe(2);
        expect(materializeSharedSimulationResult(res2, 0).data[1].A).toBe(3);
        expect(materializeSharedSimulationResult(res2, 1).data[1].A).toBe(4);
      } else {
        expect(res2).toHaveLength(2);
      }

      // Edge: count = 0 should return empty array cleanly without TypeError
      const emptyEnsemble = await pool.runEnsemble(model, { method: 'ssa', t_end: 1, n_steps: 2 }, 0);
      expect(emptyEnsemble).toEqual([]);

      pool.terminate();
    });

    it('BnglWorkerPool replaces a worker after an uncaught global error event', async () => {
      const mockWorkers: any[] = [];
      class MockPoolWorker {
        handlers = new Map<string, Function[]>();
        posted: any[] = [];
        terminated = false;
        constructor() {
          mockWorkers.push(this);
        }
        addEventListener(ev: string, cb: Function) {
          const arr = this.handlers.get(ev) ?? [];
          arr.push(cb);
          this.handlers.set(ev, arr);
        }
        removeEventListener(ev: string, cb: Function) {
          this.handlers.set(ev, (this.handlers.get(ev) ?? []).filter((f) => f !== cb));
        }
        postMessage(msg: any) {
          this.posted.push(msg);
        }
        emit(ev: string, data: any) {
          (this.handlers.get(ev) ?? []).forEach((cb) => cb(data));
        }
        terminate() {
          this.terminated = true;
        }
      }
      vi.stubGlobal('Worker', MockPoolWorker);

      const pool = new BnglWorkerPool(1);
      await pool.initialize(1);
      const w0 = mockWorkers[0];
      const p1 = pool.simulate({} as any, { method: 'ode' } as any);
      await flushMicrotasks();
      w0.emit('error', { message: 'Uncaught WASM crash' });
      await expect(p1).rejects.toThrow(/Uncaught WASM crash/);
      expect(w0.terminated).toBe(true);
      expect(mockWorkers.length).toBe(2);

      pool.terminate();
    });
  });

  // =========================================================================
  // 3. Scientific boundary probes (Real BNG3 WASMs)
  // =========================================================================
  describe('3. Scientific boundary probes against real BNG3 WASMs', () => {
    it('preserves $A fixed species invariance in ODE, SSA, and NFsim, and handles $A in CRNT & LNA', async () => {
      const ode = await runFiniteActionsWithBng3({
        bnglSource: FIXED_SPECIES_BNGL,
        mode: 'one_phase',
        phaseOptions: { method: 'ode', solver: 'cvode', t_end: 5, n_steps: 5 },
      });
      expect(ode.data).toHaveLength(6);
      for (const row of ode.data) {
        expect(row.ObsA).toBeCloseTo(100, 8);
        expect(row.ObsB).toBeCloseTo(100 * 0.1 * row.time, 5);
      }

      const ssa = await runFiniteActionsWithBng3({
        bnglSource: FIXED_SPECIES_BNGL,
        mode: 'one_phase',
        phaseOptions: { method: 'ssa', t_end: 5, n_steps: 5, seed: 42 },
      });
      expect(ssa.data).toHaveLength(6);
      for (const row of ssa.data) {
        expect(row.ObsA).toBe(100);
      }
      expect(ssa.data.at(-1)!.ObsB).toBeGreaterThan(0);

      const nf = await runNfWithBng3({
        bngl_source: FIXED_SPECIES_BNGL,
        t_end: 5,
        n_steps: 5,
        seed: 42,
      });
      expect(nf.data).toHaveLength(6);
      for (const row of nf.data) {
        expect(row.ObsA).toBe(100);
      }

      const crnt = await analyzeWithBng3({ analysis: 'crnt', bnglSource: FIXED_SPECIES_BNGL });
      expect(crnt.result).toBeDefined();

      // Steady-state LNA with $A fixed species + degradation (B* = k1*A/k2 = 50)
      const lnaSS = await analyzeWithBng3({ analysis: 'lna', bnglSource: FIXED_SPECIES_SS_BNGL });
      expect(lnaSS.result).toBeDefined();
      expect(lnaSS.result.isStable).toBe(true);

      // Unbounded birth process ($A -> B without degradation) must fail cleanly in steady-state LNA
      await expect(
        analyzeWithBng3({ analysis: 'lna', bnglSource: FIXED_SPECIES_BNGL }),
      ).rejects.toThrow(/singular/i);
    });

    it('PR #299/#300 invariant: max_events SSA cap between sample times stops at actual lastValidTime and never starts Phase 2 ODE', async () => {
      const uncapped = await runFiniteActionsWithBng3({
        bnglSource: MIXED_SSA_ODE_BNGL,
        mode: 'authored',
        includeSpeciesData: true,
      });
      expect(uncapped.truncated).toBe(false);
      expect(uncapped.phasesExecuted).toBe(2);
      expect(uncapped.data.at(-1)?.time).toBeCloseTo(20, 6);

      const capped = await runFiniteActionsWithBng3({
        bnglSource: MIXED_SSA_ODE_BNGL,
        mode: 'authored',
        maxEvents: 7,
        includeSpeciesData: true,
      });
      expect(capped.truncated).toBe(true);
      expect(capped.truncationReason).toBe('maxEvents');
      expect(capped.phasesExecuted).toBe(1);
      expect(capped.lastValidTime).not.toBeNull();
      expect(capped.lastValidTime!).toBeGreaterThan(0);
      expect(capped.lastValidTime!).toBeLessThan(10);
      const lastRowTime = capped.data.at(-1)?.time ?? 0;
      expect(lastRowTime).toBeLessThanOrEqual((capped.lastValidTime ?? 0) + 1e-12);
    });

    it('handles empty/zero-species and zero-observable models without WASM traps', async () => {
      const netEmpty = await generateNetworkWithBng3({ bnglSource: EMPTY_ZERO_SPECIES_BNGL });
      expect(netEmpty.species_count).toBe(0);
      expect(netEmpty.reaction_count).toBe(0);

      const simEmpty = await runFiniteActionsWithBng3({
        bnglSource: EMPTY_ZERO_SPECIES_BNGL,
        mode: 'one_phase',
        phaseOptions: { method: 'ode', solver: 'cvode', t_end: 1, n_steps: 5 },
      });
      expect(simEmpty.data).toHaveLength(6);

      const simZeroObs = await runFiniteActionsWithBng3({
        bnglSource: ZERO_OBS_BNGL,
        mode: 'one_phase',
        phaseOptions: { method: 'ode', solver: 'cvode', t_end: 1, n_steps: 5 },
        includeSpeciesData: true,
      });
      expect(simZeroObs.data).toHaveLength(6);
      expect(simZeroObs.speciesData).toHaveLength(6);

      try {
        const nfEmpty = await runNfWithBng3({
          bngl_source: EMPTY_ZERO_SPECIES_BNGL,
          t_end: 1,
          n_steps: 5,
          seed: 1,
        });
        expect(nfEmpty.data.length).toBeGreaterThanOrEqual(0);
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
      }
      const nfAfter = await runNfWithBng3({
        bngl_source: SIMPLE_BNGL,
        t_end: 0.2,
        n_steps: 2,
        seed: 1,
      });
      expect(nfAfter.data).toHaveLength(3);
    });

    it('rejects invalid BNGL syntax and invalid evalObservable patterns with structured errors and keeps client healthy', async () => {
      await expect(
        runFiniteActionsWithBng3({
          bnglSource: 'begin model\nbegin reaction rules\n  A(b -> ???\nend model',
          mode: 'one_phase',
          phaseOptions: { method: 'ode', t_end: 1, n_steps: 2 },
        }),
      ).rejects.toThrow();

      await expect(
        runFiniteActionsWithBng3({
          bnglSource: `begin model
begin parameters
  k 1
end parameters
begin molecule types
  A()
end molecule types
begin seed species
  A() 10
end seed species
begin reaction rules
  A() -> 0 undefined_param
end reaction rules
end model`,
          mode: 'one_phase',
          phaseOptions: { method: 'ode', t_end: 1, n_steps: 2 },
        }),
      ).rejects.toThrow();

      await expect(
        evalObservableWithBng3({
          bnglSource: SIMPLE_BNGL,
          pattern: 'A(b!1',
        }),
      ).rejects.toThrow();

      await expect(
        runNfWithBng3({
          bngl_source: 'not valid bngl at all',
          t_end: 1,
          n_steps: 2,
        }),
      ).rejects.toThrow();

      const okSim = await runFiniteActionsWithBng3({
        bnglSource: SIMPLE_BNGL,
        mode: 'one_phase',
        phaseOptions: { method: 'ode', solver: 'cvode', t_end: 0.5, n_steps: 5 },
      });
      expect(okSim.data).toHaveLength(6);
    });

    it('supports comp, multi, linear algebraicRule, delay, and render metadata via bng_atomizer while rejecting fbc and lossy constructs fail-closed', async () => {
      // 1. fbc package MUST still fail closed with Bng3UnsupportedSbmlError
      const fbcXml = `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core"
      xmlns:fbc="http://www.sbml.org/sbml/level3/version1/fbc/version2"
      level="3" version="1" fbc:required="false">
  <model id="m_fbc" fbc:strict="true">
    <listOfCompartments><compartment id="c" spatialDimensions="3" size="1" constant="true"/></listOfCompartments>
    <listOfSpecies><species id="X" compartment="c" initialConcentration="1" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/></listOfSpecies>
    <fbc:listOfObjectives fbc:activeObjective="obj">
      <fbc:objective fbc:id="obj" fbc:type="maximize"/>
    </fbc:listOfObjectives>
  </model>
</sbml>`;
      let caughtFbc: unknown;
      try {
        await sbmlToBnglWithBng3({ sbmlXml: fbcXml });
      } catch (err) {
        caughtFbc = err;
      }
      expect(caughtFbc).toBeInstanceOf(Bng3UnsupportedSbmlError);
      const fbcErr = caughtFbc as Bng3UnsupportedSbmlError;
      expect(fbcErr.code).toBe('UNSUPPORTED_SBML_PACKAGE');
      expect(fbcErr.unsupportedPackages).toContain('fbc');
      expect(fbcErr.nativeRouteHint).toBe('bionetgen.from_sbml()');

      // 2. comp, render (metadata), linear algebraicRule, delay, and multi now succeed
      const compXml = `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core" xmlns:comp="http://www.sbml.org/sbml/level3/version1/comp/version1" level="3" version="1" comp:required="true">
  <model id="main">
    <listOfCompartments><compartment id="c" spatialDimensions="3" size="1" constant="true"/></listOfCompartments>
    <listOfSpecies><species id="X" compartment="c" initialConcentration="5" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/></listOfSpecies>
    <comp:listOfSubmodels><comp:submodel comp:id="sub1" comp:modelRef="submod"/></comp:listOfSubmodels>
  </model>
  <comp:listOfModelDefinitions>
    <comp:modelDefinition id="submod">
      <listOfCompartments><compartment id="c" spatialDimensions="3" size="1" constant="true"/></listOfCompartments>
      <listOfSpecies><species id="Y" compartment="c" initialConcentration="2" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/></listOfSpecies>
    </comp:modelDefinition>
  </comp:listOfModelDefinitions>
</sbml>`;
      const compRes = await sbmlToBnglWithBng3({ sbmlXml: compXml, atomize: true });
      expect(compRes.bnglSource).toContain('sub1__Y');

      const renderXml = `<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core" xmlns:render="http://www.sbml.org/sbml/level3/version1/render/version1" level="3" version="1" render:required="false"><model id="m_render"><listOfCompartments><compartment id="c" spatialDimensions="3" size="1" constant="true"/></listOfCompartments><listOfSpecies><species id="A" compartment="c" initialConcentration="1" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/></listOfSpecies></model></sbml>`;
      const renderRes = await sbmlToBnglWithBng3({ sbmlXml: renderXml, atomize: true });
      expect(renderRes.bnglSource).toContain('@sbml-metadata');

      const algebraicLinearXml = `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level2/version4" level="2" version="4">
  <model id="alg_lin">
    <listOfCompartments><compartment id="c" size="1" constant="true"/></listOfCompartments>
    <listOfSpecies>
      <species id="X" compartment="c" initialConcentration="1" constant="false"/>
      <species id="Y" compartment="c" initialConcentration="2" constant="false"/>
    </listOfSpecies>
    <listOfRules>
      <algebraicRule>
        <math xmlns="http://www.w3.org/1998/Math/MathML"><apply><minus/><apply><plus/><ci>X</ci><ci>Y</ci></apply><cn>3</cn></apply></math>
      </algebraicRule>
    </listOfRules>
    <listOfReactions>
      <reaction id="r1" reversible="false">
        <listOfReactants><speciesReference species="X" stoichiometry="1"/></listOfReactants>
        <kineticLaw><math xmlns="http://www.w3.org/1998/Math/MathML"><apply><times/><cn>0.1</cn><ci>X</ci></apply></math></kineticLaw>
      </reaction>
    </listOfReactions>
  </model>
</sbml>`;
      const algRes = await sbmlToBnglWithBng3({ sbmlXml: algebraicLinearXml, atomize: true });
      expect(algRes.bnglSource).toContain('begin model');

      const delayXml = `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level2/version4" level="2" version="4">
  <model id="delay_m">
    <listOfCompartments><compartment id="c" size="1" constant="true"/></listOfCompartments>
    <listOfSpecies><species id="X" compartment="c" initialConcentration="1" constant="false"/></listOfSpecies>
    <listOfEvents>
      <event id="ev1">
        <trigger><math xmlns="http://www.w3.org/1998/Math/MathML"><apply><geq/><csymbol encoding="text" definitionURL="http://www.sbml.org/sbml/symbols/time">time</csymbol><cn>2</cn></apply></math></trigger>
        <delay><math xmlns="http://www.w3.org/1998/Math/MathML"><cn>1</cn></math></delay>
        <listOfEventAssignments><eventAssignment variable="X"><math xmlns="http://www.w3.org/1998/Math/MathML"><cn>5</cn></math></eventAssignment></listOfEventAssignments>
      </event>
    </listOfEvents>
  </model>
</sbml>`;
      const delayRes = await sbmlToBnglWithBng3({ sbmlXml: delayXml, atomize: true });
      expect(delayRes.bnglSource).toContain('begin model');

      const multiExport = await bnglToExportWithBng3({ bnglSource: SIMPLE_BNGL, format: 'sbml_multi' });
      const multiRes = await sbmlToBnglWithBng3({ sbmlXml: multiExport.text, atomize: true });
      expect(multiRes.bnglSource).toContain('begin molecule types');
      expect(multiRes.bnglSource).toContain('begin reaction rules');

      // 3. Vendored BioModels: >= 24/25 import with allowLossy=true, while BIOMD0000001046 (fbc) rejects fail-closed
      const sbmlDir = resolve(process.cwd(), 'tests/fixtures/sbml');
      const biomdFiles = readdirSync(sbmlDir).filter((f) => f.endsWith('.xml')).sort();
      expect(biomdFiles.length).toBe(25);
      let passed = 0;
      for (const f of biomdFiles) {
        const xml = readFileSync(join(sbmlDir, f), 'utf8');
        try {
          const out = await sbmlToBnglWithBng3({ sbmlXml: xml, atomize: true, allowLossy: true, sourceName: f });
          expect(out.bnglSource).toContain('begin model');
          passed++;
        } catch (err) {
          expect(f).toBe('BIOMD0000001046.xml');
          expect(err).toBeInstanceOf(Bng3UnsupportedSbmlError);
          expect((err as Bng3UnsupportedSbmlError).code).toBe('UNSUPPORTED_SBML_PACKAGE');
        }
      }
      expect(passed).toBeGreaterThanOrEqual(24);
    });

    it('enforces maxSpecies (fail-closed) and maxAgg budgets on polymerizing network generation without hanging or OOM', async () => {
      await expect(
        generateNetworkWithBng3({
          bnglSource: POLYMER_BNGL,
          maxSpecies: 5,
          maxIterations: 20,
        }),
      ).rejects.toThrow(/max_species/i);

      const netMaxAgg = await generateNetworkWithBng3({
        bnglSource: POLYMER_BNGL,
        maxAgg: 3,
        maxIterations: 20,
      });
      expect(netMaxAgg.species_count).toBeLessThanOrEqual(3);
      expect(netMaxAgg.generation_converged).toBe(true);
    });
  });

  // =========================================================================
  // 4. packages/mcp-server/ edge probes
  // =========================================================================
  describe('4. packages/mcp-server/ edge probes & offline manifest verification', () => {
    it('rejects retired legacy solvers (rosenbrock23, rk45, webgpu_rk4) in simulate, parameter_scan, compute_fim, sobol_sensitivity, and perturbation_screen', async () => {
      for (const retired of ['rosenbrock23', 'rk45', 'webgpu_rk4'] as const) {
        const simRes = await handleSimulate({
          code: SIMPLE_BNGL,
          method: 'ode',
          solver: retired,
          t_end: 1,
          n_steps: 5,
        });
        expect(simRes.isError).toBe(true);
        expect((simRes.structuredContent as { code: string }).code).toBe('UNSUPPORTED_LEGACY_SOLVER');

        const scanRes = await handleParameterScan({
          code: SIMPLE_BNGL,
          parameter: 'kf',
          start: 0.05,
          end: 0.2,
          steps: 3,
          solver: retired,
        });
        expect(scanRes.isError).toBe(true);
        expect((scanRes.structuredContent as { code: string }).code).toBe('UNSUPPORTED_LEGACY_SOLVER');

        const fimRes = await handleComputeFim({
          code: SIMPLE_BNGL,
          solver: retired,
          t_end: 1,
          n_steps: 5,
        });
        expect(fimRes.isError).toBe(true);
        expect((fimRes.structuredContent as { code: string }).code).toBe('UNSUPPORTED_LEGACY_SOLVER');

        const sobolRes = await handleSobolSensitivity({
          code: SIMPLE_BNGL,
          parameters: [{ name: 'kf', min: 0.05, max: 0.2 }],
          n_samples: 4,
          n_bootstrap: 10,
          solver: retired,
        });
        expect(sobolRes.isError).toBe(true);
        expect((sobolRes.structuredContent as { code: string }).code).toBe('UNSUPPORTED_LEGACY_SOLVER');

        const pertRes = await handlePerturbationScreen({
          code: SIMPLE_BNGL,
          observables: ['FreeA'],
          perturbations: ['rule_knockout'],
          t_end: 1,
          n_steps: 5,
          solver: retired,
        });
        expect(pertRes.isError).toBe(true);
        expect((pertRes.structuredContent as { code: string }).code).toBe('UNSUPPORTED_LEGACY_SOLVER');
      }
    });

    it('accepts valid BNG3 solver "euler" in MCP simulate', async () => {
      const eulerRes = await handleSimulate({
        code: SIMPLE_BNGL,
        method: 'ode',
        solver: 'euler' as any,
        t_end: 0.1,
        n_steps: 5,
      });
      expect(eulerRes.isError).not.toBe(true);
    });

    it('parameter_scan does not silently alias method="nf" to "ode"', async () => {
      const nfScan = await handleParameterScan({
        code: SIMPLE_BNGL,
        parameter: 'kf',
        start: 0.05,
        end: 0.1,
        steps: 2,
        method: 'nf',
      });
      const nfScanBody = nfScan.structuredContent as { provenance?: { engine_core?: string }; code?: string };
      expect(nfScan.isError === true || nfScanBody?.provenance?.engine_core === 'nfcore').toBe(true);
    });

    it('bng3NodeParameterScan forwards solver option instead of dropping it', async () => {
      const scanRk4 = await bng3NodeParameterScan(SIMPLE_BNGL, {
        parameter: 'kf',
        start: 0.05,
        end: 0.2,
        steps: 2,
        method: 'ode',
        solver: 'rk4',
        t_end: 1,
        n_steps: 10,
      });
      expect(scanRk4.provenance.solver).toBe('rk4');
    });

    it('handles malformed MCP inputs cleanly with structured errors and isError=true', async () => {
      const travRes = await handleSimulate({ file: '../../../etc/passwd' });
      expect(travRes.isError).toBe(true);

      await expect(async () => handleSimulate({})).rejects.toThrow(/Provide code or file|Invalid arguments/);
      await expect(async () => handleSimulate({ code: SIMPLE_BNGL, t_end: -1 })).rejects.toThrow(/Invalid arguments/);

      const badBngl = await handleSimulate({ code: 'begin model\n  broken', t_end: 1, n_steps: 5 });
      expect(badBngl.isError).toBe(true);

      const badParam = await handleParameterScan({
        code: SIMPLE_BNGL,
        parameter: 'nonexistent_param',
        start: 1,
        end: 2,
        steps: 3,
      });
      expect(badParam.isError).toBe(true);

      const zeroObsScan = await handleParameterScan({
        code: ZERO_OBS_BNGL,
        parameter: 'k1',
        start: 0.1,
        end: 0.2,
        steps: 2,
      });
      expect(zeroObsScan.isError).toBe(true);

      const tooManyScan = await handleParameterScan({
        code: SIMPLE_BNGL,
        parameter: 'kf',
        start: 0.01,
        end: 0.1,
        steps: 25,
        parameter2: 'kr',
        start2: 0.01,
        end2: 0.1,
        steps2: 20,
      });
      expect(tooManyScan.isError).toBe(true);

      const genLimit = await handleGenerateNetwork({
        code: POLYMER_BNGL,
        max_agents: 2,
        max_iterations: 10,
      });
      expect(genLimit.isError).toBe(true);
    });

    it('bng3NodeSimulate respects maxAgg budget on polymerizing models (bounded by maxSpecies=10 guard)', async () => {
      // With maxAgg=3, only monomers/dimers/trimers (3 species) form so maxSpecies=10 is never reached.
      // If maxAgg is dropped by bng3NodeSimulate, maxSpecies=10 trips immediately instead of spinning to OOM.
      const sim = await bng3NodeSimulate(POLYMER_BNGL, {
        method: 'ode',
        t_end: 1,
        n_steps: 5,
        maxAgg: 3,
        maxSpecies: 10,
        includeSpeciesData: true,
      });
      expect(sim.speciesHeaders?.length ?? 0).toBeLessThanOrEqual(3);
    });

    it('pkpd simulate_dosing executes via BNG3 (returns provenance) rather than legacy TS simulate', async () => {
      const gen = await handlePKPD({ action: 'generate_model', model_type: '1cmt_iv', dose: 100 });
      const bnglCode = (gen.structuredContent as { bnglCode: string }).bnglCode;
      const dosingRes = await handlePKPD({
        action: 'simulate_dosing',
        code: bnglCode,
        dose: 100,
        n_doses: 2,
        dosing_interval: 12,
      });
      expect(dosingRes.isError).not.toBe(true);
      const body = dosingRes.structuredContent as { provenance?: { bng3_commit?: string } };
      expect(body.provenance?.bng3_commit).toBeTruthy();
    });

    it('bng3NodeClient manifest matches pinned browser manifest and rejects tampered manifest digest', async () => {
      const mcpManifest = await loadPinnedMcpManifest();
      const browserManifest = getPinnedBng3Manifest();
      const publicManifest = JSON.parse(
        readFileSync(resolve(process.cwd(), 'public/bng3/bng3-wasm-manifest.json'), 'utf8'),
      );
      expect(mcpManifest).toEqual(browserManifest);
      expect(mcpManifest).toEqual(publicManifest);
      expect(mcpManifest.abi_version).toBe(BNG_HOST_ABI_VERSION);

      vi.resetModules();
      vi.doMock('node:fs/promises', async (importOriginal) => {
        const orig = await importOriginal<typeof import('node:fs/promises')>();
        return {
          ...orig,
          readFile: vi.fn(async (pathArg: any, enc?: any) => {
            if (String(pathArg).endsWith('bng3-wasm-manifest.json')) {
              return JSON.stringify({
                ...mcpManifest,
                modules: {
                  ...mcpManifest.modules,
                  bng3_finite: {
                    ...mcpManifest.modules.bng3_finite!,
                    wasm: {
                      ...mcpManifest.modules.bng3_finite!.wasm,
                      sha256: 'f'.repeat(64),
                    },
                  },
                },
              });
            }
            return orig.readFile(pathArg, enc);
          }),
        };
      });

      const { getBng3NodeClient: getIsolatedClient } = await import(
        '../packages/mcp-server/src/bng3NodeClient.js'
      );
      await expect(getIsolatedClient('bng3_finite')).rejects.toThrow(/WASM_MANIFEST_MISMATCH/);
      vi.doUnmock('node:fs/promises');
    });
  });
});
