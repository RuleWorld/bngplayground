/// <reference lib="webworker" />
import './workerPolyfills';

import type {
  BNGLModel,
  SimulationOptions,
  WorkerRequest,
  WorkerResponse,
  SerializedWorkerError,
  NetworkGeneratorOptions,
  SimulationResults,
  SharedSimulationOutputDescriptor,
  NetworkAnalysisPayload,
} from '../types';

import {
  resolveCompartmentVolumes,
  requiresCompartmentResolution,
} from './bngl/CompartmentResolver';
import { parseBNGL as parseBnglModel } from './parseBNGL';
import { isRecord } from './workerHandlers/guards';
import { applyParameterOverrides, partitionModelOverrides, type PartitionedOverrides } from './workerHandlers/applyParameterOverrides';
import { toCompactSimulationResult } from './workerResultTransport';
import type { JobState } from './workerHandlers/types';
import { assertSupportedSolver, resolveSupportedFiniteSolver } from './legacySolverGuard';
import {
  Bng3UnsupportedSbmlError,
  Bng3WorkerSessionManager,
  analyzeWithBng3,
  bnglToExportWithBng3,
  evalObservableWithBng3,
  exportTextWithBng3,
  formatBng3HostError,
  generateNetworkWithBng3,
  getBng3Client,
  inspectAndValidateWithBng3,
  parameterScanWithBng3,
  runFiniteActionsWithBng3,
  runFiniteActionsWithSession,
  runNfWithBng3,
  sbmlToBnglWithBng3,
  validateBnglWithBng3,
  type Bng3AnalysisKind,
  type Bng3InterchangeExportFormat,
  type Bng3SimulationResults,
  type FinitePhaseOptions,
  type SessionParameterScanAxis,
  type SessionTextExportFormat,
  type SessionUpdateAction,
} from './bng3Loader';

const ctx: DedicatedWorkerGlobalScope = typeof self !== 'undefined'
  ? (self as unknown as DedicatedWorkerGlobalScope)
  : ({} as unknown as DedicatedWorkerGlobalScope);


const jobStates = new Map<number, JobState>();
let activeSimulationJobId: number | null = null;
let activeSimulationMethod: 'ode' | 'ssa' | 'nf' | 'pla' | 'psa' | null = null;

export function mergeSimulationOptionsWithModelActionDefaults(
  options: SimulationOptions,
  model: BNGLModel,
  effectiveMethod: 'ode' | 'ssa' | 'nf' | 'pla' | 'psa'
): SimulationOptions {
  const merged = { ...options };

  const applyValueIfUnset = (existing: number | undefined, candidate: unknown): number | undefined => {
    if (existing !== undefined && existing !== null) {
      return existing;
    }
    const parsed = Number(candidate);
    return Number.isFinite(parsed) ? parsed : existing;
  };

  // Prefer matching authored phase defaults for unset fields (e.g. utl/gml/equilibrate/seed/t_end/n_steps).
  const phases = model.simulationPhases || [];
  if (phases.length > 0) {
    const matchingPhase =
      phases.find((p) => (p.method === 'nfsim' ? 'nf' : p.method) === effectiveMethod) ?? phases[0];
    if (matchingPhase) {
      const resolvedTEnd = applyValueIfUnset(merged.t_end, matchingPhase.t_end);
      if (resolvedTEnd !== undefined) merged.t_end = resolvedTEnd;
      const resolvedNSteps = applyValueIfUnset(merged.n_steps, matchingPhase.n_steps);
      if (resolvedNSteps !== undefined) merged.n_steps = resolvedNSteps;
      if (matchingPhase.utl !== undefined) merged.utl = applyValueIfUnset(merged.utl, matchingPhase.utl);
      if (matchingPhase.gml !== undefined) merged.gml = applyValueIfUnset(merged.gml, matchingPhase.gml);
      if (matchingPhase.equilibrate !== undefined) {
        merged.equilibrate = applyValueIfUnset(merged.equilibrate, matchingPhase.equilibrate);
      }
      if (matchingPhase.seed !== undefined) merged.seed = applyValueIfUnset(merged.seed, matchingPhase.seed);
      if (matchingPhase.poplevel !== undefined) {
        merged.poplevel = applyValueIfUnset(merged.poplevel, matchingPhase.poplevel);
      }
    }
  } else if (model.actions && Array.isArray(model.actions)) {
    const simAction = model.actions.slice().reverse().find((a) =>
      a.type === `simulate_${effectiveMethod}` ||
      (a.type === 'simulate' &&
        (a.args?.method === effectiveMethod || (!a.args?.method && effectiveMethod === 'ode')))
    );

    if (simAction && simAction.args) {
      if (simAction.args['t_end'] !== undefined) {
        merged.t_end = applyValueIfUnset(merged.t_end, simAction.args['t_end']) ?? merged.t_end ?? 10;
      }
      if (simAction.args['n_steps'] !== undefined) {
        merged.n_steps = applyValueIfUnset(merged.n_steps, simAction.args['n_steps']) ?? merged.n_steps ?? 100;
      }
      if (simAction.args['utl'] !== undefined) {
        merged.utl = applyValueIfUnset(merged.utl, simAction.args['utl']);
      }
      if (simAction.args['gml'] !== undefined) {
        merged.gml = applyValueIfUnset(merged.gml, simAction.args['gml']);
      }
      if (simAction.args['equilibrate'] !== undefined) {
        merged.equilibrate = applyValueIfUnset(merged.equilibrate, simAction.args['equilibrate']);
      }
      if (simAction.args['eq'] !== undefined) {
        merged.equilibrate = applyValueIfUnset(merged.equilibrate, simAction.args['eq']);
      }
      if (simAction.args['seed'] !== undefined) {
        merged.seed = applyValueIfUnset(merged.seed, simAction.args['seed']);
      }
    }
  }

  return merged;
}

// Keep worker diagnostics opt-in; simulation progress uses structured messages.
const originalConsoleLog = console.log;
const originalConsoleWarn = console.warn;
const originalConsoleError = console.error;
const originalConsoleDebug = console.debug;
const workerGlobal = globalThis as any;
const processEnv: Record<string, string | undefined> | undefined =
  typeof process !== 'undefined' ? (process as any)?.env : undefined;
const WORKER_VERBOSE_LOGS =
  processEnv?.BNGL_WORKER_VERBOSE === '1' || workerGlobal.__BNGL_WORKER_VERBOSE__ === true;
const FORWARD_WORKER_LOGS =
  WORKER_VERBOSE_LOGS ||
  processEnv?.BNGL_WORKER_FORWARD_LOGS === '1' ||
  workerGlobal.__BNGL_WORKER_FORWARD_LOGS__ === true;
const FORWARD_WORKER_WARNINGS =
  WORKER_VERBOSE_LOGS ||
  processEnv?.BNGL_WORKER_FORWARD_WARNINGS === '1' ||
  workerGlobal.__BNGL_WORKER_FORWARD_WARNINGS__ === true;
const FORWARD_WORKER_ERRORS =
  (processEnv?.BNGL_WORKER_FORWARD_ERRORS ?? '1') !== '0' &&
  workerGlobal.__BNGL_WORKER_FORWARD_ERRORS__ !== false;

console.log = (...args: any[]) => {
  if (activeSimulationJobId !== null && activeSimulationMethod === 'nf') {
    for (const arg of args) {
      if (typeof arg !== 'string') continue;
      const match = arg.match(/(?:^|\b)Sim\s*time\s*[:=]\s*([0-9.eE+-]+)/i) || arg.match(/\bt\s*=\s*([0-9.eE+-]+)/i);
      if (match) {
        const simulationTime = Number(match[1]);
        if (Number.isFinite(simulationTime)) {
          try {
            ctx.postMessage({ id: activeSimulationJobId, type: 'progress', payload: { message: arg, simulationTime, source: 'nfsim-console' } });
          } catch {
            // Progress is best-effort and must not interrupt the simulation.
          }
        }
      }
    }
  }
  if (FORWARD_WORKER_LOGS) {
    originalConsoleLog(...args);
  }
};

console.warn = (...args: any[]) => {
  if (FORWARD_WORKER_WARNINGS) {
    originalConsoleWarn(...args);
  }
};

console.error = (...args: any[]) => {
  if (FORWARD_WORKER_ERRORS) {
    originalConsoleError(...args);
  }
};
console.debug = (...args: any[]) => {
  if (FORWARD_WORKER_LOGS) {
    originalConsoleDebug?.(...args);
  }
};
const workerVerboseLog = (...args: any[]) => {
  if (!WORKER_VERBOSE_LOGS) return;
  console.log(...args);
};
const cachedModels = new Map<number, BNGLModel>();
const cachedSources = new Map<number, string>();
const cachedBng3Sessions = new Map<number, number>();
const bng3SessionManager = new Bng3WorkerSessionManager();
// Generated networks are cached separately so parameter variants can reuse the
// original rule model when topology or compartment scaling needs regeneration.
const expandedCachedModels = new Map<number, BNGLModel>();
let nextModelId = 1;
// Keep more compact source models than expanded networks: generated networks can
// be orders of magnitude larger than their rule-model inputs.
const MAX_CACHED_MODELS = 8;
const MAX_EXPANDED_CACHED_MODELS = 2;

const extractBnglSource = (
  payload: unknown,
  model?: BNGLModel,
  cachedModelId?: number,
): string | undefined => {
  if (isRecord(payload)) {
    const raw = payload.bngl_source ?? payload.bnglSource ?? payload.source;
    if (typeof raw === 'string' && raw.trim().length > 0) return raw;
  }
  if (model) {
    const modelAny = model as unknown as Record<string, unknown>;
    const raw = modelAny.bnglSource ?? modelAny.source;
    if (typeof raw === 'string' && raw.trim().length > 0) return raw;
  }
  if (cachedModelId !== undefined) {
    const cached = cachedSources.get(cachedModelId);
    if (typeof cached === 'string' && cached.trim().length > 0) return cached;
  }
  return undefined;
};

const mapSolverOption = (
  solver?: SimulationOptions['solver'] | string,
  sparse?: boolean,
): FinitePhaseOptions['solver'] => resolveSupportedFiniteSolver(solver, sparse);

function evaluateSimpleNetRate(rateExpr: string, params: Record<string, number>): number {
  const trimmed = rateExpr.trim();
  const direct = Number(trimmed);
  if (Number.isFinite(direct)) return direct;
  if (Object.prototype.hasOwnProperty.call(params, trimmed) && Number.isFinite(params[trimmed])) {
    return params[trimmed];
  }
  // Handle simple products/quotients like "2*kp1", "0.5*km1", "kp1/2", "k_on*factor"
  const tokens = trimmed.split(/([*/])/).map((t) => t.trim()).filter(Boolean);
  if (tokens.length >= 3 && tokens.length % 2 === 1) {
    const resolveAtom = (tok: string): number => {
      const n = Number(tok);
      if (Number.isFinite(n)) return n;
      if (Object.prototype.hasOwnProperty.call(params, tok) && Number.isFinite(params[tok])) return params[tok];
      return Number.NaN;
    };
    let acc = resolveAtom(tokens[0]);
    for (let i = 1; i < tokens.length && Number.isFinite(acc); i += 2) {
      const op = tokens[i];
      const rhs = resolveAtom(tokens[i + 1]);
      if (!Number.isFinite(rhs)) { acc = Number.NaN; break; }
      acc = op === '*' ? acc * rhs : (rhs !== 0 ? acc / rhs : Number.NaN);
    }
    if (Number.isFinite(acc)) return acc;
  }
  return 0;
}

function parseGeneratedNetIntoModel(baseModel: BNGLModel, netText: string): BNGLModel {
  const lines = netText.split(/\r?\n/);
  let section: 'none' | 'species' | 'reactions' = 'none';
  const speciesNamesByIdx = new Map<number, string>();
  const species: BNGLModel['species'] = [];
  const reactions: NonNullable<BNGLModel['reactions']> = [];
  const params = baseModel.parameters ?? {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const lower = line.toLowerCase();
    if (lower === 'begin species') { section = 'species'; continue; }
    if (lower === 'end species' || lower === 'end reactions' || lower === 'end groups' || lower === 'end parameters') {
      section = 'none';
      continue;
    }
    if (lower === 'begin reactions') { section = 'reactions'; continue; }

    if (section === 'species') {
      const noComment = line.replace(/#.*$/, '').trim();
      const parts = noComment.split(/\s+/);
      if (parts.length >= 3) {
        const idx = Number(parts[0]);
        const name = parts[1];
        const concExpr = parts.slice(2).join(' ');
        const concRaw = Number(concExpr);
        const evaluated = Number.isFinite(concRaw)
          ? concRaw
          : evaluateSimpleNetRate(concExpr, params);
        if (Number.isFinite(idx) && name) {
          speciesNamesByIdx.set(idx, name);
          species.push({
            name,
            initialConcentration: Number.isFinite(evaluated) ? evaluated : 0,
            initialExpression: concExpr,
          });
        }
      }
    } else if (section === 'reactions') {
      const commentIdx = line.indexOf('#');
      const ruleName = commentIdx >= 0 ? line.slice(commentIdx + 1).trim() : undefined;
      const body = (commentIdx >= 0 ? line.slice(0, commentIdx) : line).trim();
      const parts = body.split(/\s+/);
      if (parts.length >= 4) {
        const reactantIds = parts[1].split(',').map((s) => Number(s.trim())).filter((n) => n > 0);
        const productIds = parts[2].split(',').map((s) => Number(s.trim())).filter((n) => n > 0);
        const rate = parts.slice(3).join(' ');
        const numericRate = evaluateSimpleNetRate(rate, params);
        reactions.push({
          reactants: reactantIds.map((idx) => speciesNamesByIdx.get(idx) ?? `S${idx}`),
          products: productIds.map((idx) => speciesNamesByIdx.get(idx) ?? `S${idx}`),
          rate,
          rateConstant: Number.isFinite(numericRate) ? numericRate : 0,
          ...(ruleName ? { name: ruleName } : {}),
        });
      }
    }
  }

  return {
    ...baseModel,
    ...(species.length > 0 ? { species } : {}),
    reactions,
  };
}

const runWithPersistentSession = async (
  cachedModelId: number,
  bnglSource: string,
  sourceName: string,
  overrides: PartitionedOverrides,
  params: Parameters<typeof runFiniteActionsWithSession>[2],
): Promise<Bng3SimulationResults> => {
  let clientSessionId = cachedBng3Sessions.get(cachedModelId);
  if (clientSessionId === undefined || !bng3SessionManager.getEntry(clientSessionId)) {
    const opened = await bng3SessionManager.open({ bnglSource, sourceName });
    clientSessionId = opened.clientSessionId;
    try {
      await bng3SessionManager.update(clientSessionId, {
        actions: [
          { op: 'saveParameters', label: '__baseline__' },
          { op: 'saveConcentrations', label: '__baseline__' },
        ],
      });
    } catch (err) {
      await bng3SessionManager.release(clientSessionId);
      throw err;
    }
    cachedBng3Sessions.set(cachedModelId, clientSessionId);
  }

  const entry = bng3SessionManager.getEntry(clientSessionId)!;
  const client = await getBng3Client('bng3_finite');
  const resetResp = client.sessionUpdate({
    session_handle: entry.handle,
    actions: [
      { op: 'resetParameters', label: '__baseline__' },
      { op: 'resetConcentrations', label: '__baseline__' },
    ],
    ...(overrides.parameterOverrides ? { parameter_overrides: overrides.parameterOverrides } : {}),
    ...(overrides.speciesOverrides ? { species_overrides: overrides.speciesOverrides } : {}),
    ...(overrides.compartmentOverrides ? { compartment_overrides: overrides.compartmentOverrides } : {}),
  });
  if (!resetResp.ok) {
    throw new Error(formatBng3HostError(resetResp));
  }

  return runFiniteActionsWithSession(client, entry.handle, params);
};

const touchCachedModel = (modelId: number) => {
  const m = cachedModels.get(modelId);
  if (!m) return;
  // move to the end to mark as recently used
  cachedModels.delete(modelId);
  cachedModels.set(modelId, m);
};

const cacheExpandedModel = (modelId: number, model: BNGLModel): void => {
  expandedCachedModels.delete(modelId);
  expandedCachedModels.set(modelId, model);
  while (expandedCachedModels.size > MAX_EXPANDED_CACHED_MODELS) {
    const oldest = expandedCachedModels.keys().next().value as number | undefined;
    if (oldest === undefined) break;
    expandedCachedModels.delete(oldest);
  }
};

const registerJob = (id: number) => {
  if (typeof id !== 'number' || Number.isNaN(id)) return;
  jobStates.set(id, { cancelled: false, controller: new AbortController() });
};

const markJobComplete = (id: number) => {
  jobStates.delete(id);
};

const cancelJob = (id: number) => {
  const entry = jobStates.get(id);
  if (entry) {
    entry.cancelled = true;
    if (entry.controller) {
      entry.controller.abort();
    }
  }
};

const ensureNotCancelled = (id: number) => {
  const entry = jobStates.get(id);
  if (entry && entry.cancelled) {
    throw new DOMException('Operation cancelled by main thread', 'AbortError');
  }
};

interface QueuedSimulation {
  id: number;
  run: () => Promise<void>;
}

const simulationQueue: QueuedSimulation[] = [];
let simulationQueueHead = 0;
let simulationQueueRunning = false;

const drainSimulationQueue = async (): Promise<void> => {
  if (simulationQueueRunning) return;
  simulationQueueRunning = true;

  try {
    while (simulationQueueHead < simulationQueue.length) {
      const queued = simulationQueue[simulationQueueHead++];
      try {
        await queued.run();
      } catch (error) {
        // Individual jobs normally serialize their own errors. Keep the drain
        // alive even if an unexpected exception escapes that boundary.
        console.error('[Worker] Unexpected simulation queue error for job', queued.id, error);
      }
    }
  } finally {
    if (simulationQueueHead > 0) {
      simulationQueue.splice(0, simulationQueueHead);
      simulationQueueHead = 0;
    }
    simulationQueueRunning = false;
    // Defensive restart in case a future queue producer can run during cleanup.
    if (simulationQueue.length > 0) {
      void drainSimulationQueue();
    }
  }
};

const enqueueSimulation = (id: number, run: () => Promise<void>): void => {
  simulationQueue.push({ id, run });
  void drainSimulationQueue();
};

const serializeError = (error: unknown): SerializedWorkerError => {
  if (error instanceof DOMException) {
    return { name: error.name, message: error.message, stack: error.stack ?? undefined };
  }
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack ?? undefined };
  }
  if (error && typeof error === 'object' && 'message' in error) {
    const message = typeof (error as { message?: unknown }).message === 'string' ? (error as { message: string }).message : 'Unknown error';
    const name = 'name' in error && typeof (error as { name?: unknown }).name === 'string' ? (error as { name: string }).name : undefined;
    const stack = 'stack' in error && typeof (error as { stack?: unknown }).stack === 'string' ? (error as { stack: string }).stack : undefined;
    return { name, message, stack };
  }
  return { message: typeof error === 'string' ? error : 'Unknown error' };
};

// --- Type Guards for Worker Payloads ---

const isSimulateModelPayload = (p: unknown): p is { model: BNGLModel; options: SimulationOptions } => {
  if (!isRecord(p)) return false;
  return 'model' in p && 'options' in p;
};

const isSimulateModelIdPayload = (
  p: unknown
): p is { modelId: number; parameterOverrides?: Record<string, number>; options: SimulationOptions; sharedOutput?: SharedSimulationOutputDescriptor } => {
  if (!isRecord(p)) return false;
  const idVal = (p as Record<string, unknown>).modelId;
  return 'modelId' in p && typeof idVal === 'number' && 'options' in p;
};

const isSharedSimulationOutputDescriptor = (value: unknown): value is SharedSimulationOutputDescriptor => {
  if (!isRecord(value)) return false;
  return typeof value.slot === 'number'
    && typeof value.runCount === 'number'
    && typeof value.rowCount === 'number'
    && typeof value.columnCount === 'number'
    && Array.isArray(value.headers)
    && value.valuesBuffer instanceof SharedArrayBuffer
    && value.completionBuffer instanceof SharedArrayBuffer;
};

const writeResultsToSharedOutput = (
  results: SimulationResults,
  descriptor: SharedSimulationOutputDescriptor
) => {
  if (results.data.length !== descriptor.rowCount) {
    throw new Error(`Shared ensemble row count mismatch: expected ${descriptor.rowCount}, received ${results.data.length}`);
  }

  if (results.headers.length !== descriptor.columnCount) {
    throw new Error(`Shared ensemble column count mismatch: expected ${descriptor.columnCount}, received ${results.headers.length}`);
  }

  const values = new Float64Array(descriptor.valuesBuffer);
  const completion = new Int32Array(descriptor.completionBuffer);
  const runStride = descriptor.rowCount * descriptor.columnCount;
  let offset = descriptor.slot * runStride;

  for (let rowIdx = 0; rowIdx < descriptor.rowCount; rowIdx++) {
    const row = results.data[rowIdx] ?? {};
    for (let colIdx = 0; colIdx < descriptor.columnCount; colIdx++) {
      const header = descriptor.headers[colIdx];
      const rawValue = row[header];
      values[offset++] = typeof rawValue === 'number' ? rawValue : Number(rawValue ?? Number.NaN);
    }
  }

  Atomics.store(completion, descriptor.slot, 1);
};

const isCacheModelPayload = (p: unknown): p is { model: BNGLModel } => {
  return isRecord(p) && 'model' in p;
};

const isReleaseModelPayload = (p: unknown): p is { modelId: number } => {
  if (!isRecord(p) || !('modelId' in p)) return false;
  const idVal = (p as Record<string, unknown>).modelId;
  return typeof idVal === 'number';
};

const safePostMessage = (msg: any) => {
  if (typeof ctx !== 'undefined' && ctx.postMessage) {
    ctx.postMessage(msg);
  }
};

if (typeof ctx.addEventListener === 'function') {
  ctx.addEventListener('error', (event) => {
    const payload: SerializedWorkerError = {
      ...serializeError(event.error ?? event.message ?? 'Unknown worker error'),
      details: {
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      },
    };
    safePostMessage({ id: -1, type: 'worker_internal_error', payload });
    event.preventDefault();
  });
}

if (typeof ctx.addEventListener === 'function') {
  ctx.addEventListener('unhandledrejection', (event) => {
    const payload: SerializedWorkerError = serializeError(event.reason ?? 'Unhandled rejection in worker');
    safePostMessage({ id: -1, type: 'worker_internal_error', payload });
    event.preventDefault();
  });
}

if (typeof ctx.addEventListener === 'function') {
  ctx.addEventListener('messageerror', (event) => {
    const payload: SerializedWorkerError = { message: 'Worker failed to deserialize incoming message' };
    safePostMessage({ id: -1, type: 'worker_internal_error', payload });
    event.preventDefault();
  });
}

// Re-export getCacheSizes or proxy it
export function getCacheSizes() {
  return {};
}

async function parseBNGL(jobId: number, bnglCode: string): Promise<BNGLModel> {
  ensureNotCancelled(jobId);
  workerVerboseLog('[Worker-Debug] parseBNGL called for job', jobId);

  const model = parseBnglModel(bnglCode);

  // 2. Resolve compartmental volumes if needed
  const resolved = requiresCompartmentResolution(model)
    ? await resolveCompartmentVolumes(model)
    : model;

  // 3. Validate real BNGL source against BNG3 when a full model was parsed (skip mock stubs)
  const isRealParsedModel =
    typeof bnglCode === 'string' &&
    bnglCode.trim().length > 0 &&
    isRecord(resolved) &&
    'species' in resolved &&
    'parameters' in resolved;
  if (isRealParsedModel) {
    await inspectAndValidateWithBng3(bnglCode, resolved.name ?? 'inline.bngl');
  }

  return resolved;
}


if (typeof ctx.addEventListener === 'function') {
  ctx.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
    const origin = (event as MessageEvent).origin;
    const expectedOrigin = typeof self.location?.origin === 'string' ? self.location.origin : '';
    if (typeof origin === 'string' && origin.length > 0 && expectedOrigin.length > 0 && origin !== expectedOrigin) {
      console.warn('[Worker] Ignoring message from unexpected origin', origin);
      return;
    }

    const message = event.data;
    if (!message || typeof message !== 'object') {
      console.warn('[Worker] Received malformed message', message);
      return;
    }

    const { id, type, payload } = message;

    if (typeof id !== 'number' || typeof type !== 'string') {
      console.warn('[Worker] Missing id or type on message', message);
      return;
    }

    if (type === 'cancel') {
      const targetId = payload && typeof payload === 'object' ? (payload as { targetId?: unknown }).targetId : undefined;
      if (typeof targetId === 'number') {
        cancelJob(targetId);
      }
      return;
    }

    if (type === 'parse') {
      registerJob(id);
      try {
        const code = typeof payload === 'string' ? payload : '';
        const model = await parseBNGL(id, code);
        const response: WorkerResponse = { id, type: 'parse_success', payload: model };
        ctx.postMessage(response);
      } catch (error) {
        console.error('[Worker] Parse error for job', id, error);
        const response: WorkerResponse = { id, type: 'parse_error', payload: serializeError(error) };
        ctx.postMessage(response);
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if (type === 'atomize') {
      workerVerboseLog(`[Worker] Received atomize request ${id}`);
      registerJob(id);
      try {
        const rawPayload = payload as unknown;
        const sbmlXml = typeof rawPayload === 'string'
          ? rawPayload
          : (isRecord(rawPayload) && typeof rawPayload.sbmlXml === 'string' ? rawPayload.sbmlXml : '');
        const atomizeOpt = isRecord(rawPayload) && typeof rawPayload.atomize === 'boolean'
          ? rawPayload.atomize
          : true;
        const sourceName = isRecord(rawPayload) && typeof rawPayload.sourceName === 'string'
          ? rawPayload.sourceName
          : 'model.sbml';
        const bng2Dialect = isRecord(rawPayload) && typeof rawPayload.bng2Dialect === 'boolean'
          ? rawPayload.bng2Dialect
          : undefined;
        const allowLossy = isRecord(rawPayload) && typeof rawPayload.allowLossy === 'boolean'
          ? rawPayload.allowLossy
          : undefined;
        const useId = isRecord(rawPayload) && typeof rawPayload.useId === 'boolean'
          ? rawPayload.useId
          : undefined;
        const annotation = isRecord(rawPayload) && typeof rawPayload.annotation === 'boolean'
          ? rawPayload.annotation
          : undefined;
        const tEnd = isRecord(rawPayload) && typeof rawPayload.tEnd === 'number'
          ? rawPayload.tEnd
          : undefined;
        const nSteps = isRecord(rawPayload) && typeof rawPayload.nSteps === 'number'
          ? rawPayload.nSteps
          : undefined;
        const actions = isRecord(rawPayload) && typeof rawPayload.actions === 'string'
          ? rawPayload.actions
          : undefined;
        const replaceLocParams = isRecord(rawPayload) && typeof rawPayload.replaceLocParams === 'boolean'
          ? rawPayload.replaceLocParams
          : undefined;

        if (!sbmlXml.trim()) {
          throw new Error('SBML XML input is empty');
        }

        const imported = await sbmlToBnglWithBng3({
          sbmlXml,
          atomize: atomizeOpt,
          sourceName,
          bng2Dialect,
          allowLossy,
          useId,
          annotation,
          tEnd,
          nSteps,
          actions,
          replaceLocParams,
        });
        const response: WorkerResponse = {
          id,
          type: 'atomize_success',
          payload: {
            success: true,
            bngl: imported.bnglSource,
            warnings: imported.warnings,
            diagnostics: imported.diagnostics,
            provenance: imported.provenance,
          } as unknown as import('../types').AtomizerResult,
        };
        ctx.postMessage(response);
      } catch (error) {
        if (error instanceof Bng3UnsupportedSbmlError) {
          const response: WorkerResponse = {
            id,
            type: 'atomize_success',
            payload: {
              success: false,
              bngl: '',
              error: error.message,
              code: error.code,
              status: error.status,
              unsupportedPackages: error.unsupportedPackages,
              nativeRouteHint: error.nativeRouteHint,
              diagnostics: error.diagnostics,
            } as unknown as import('../types').AtomizerResult,
          };
          ctx.postMessage(response);
        } else {
          console.error('[Worker] Atomize error for job', id, error);
          const response: WorkerResponse = { id, type: 'atomize_error', payload: serializeError(error) };
          ctx.postMessage(response);
        }
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if (type === 'simulate') {
      registerJob(id);
      const jobEntry = jobStates.get(id);
      if (!jobEntry) return; // Should not happen
      enqueueSimulation(id, async () => {
        try {
          // A queued request may have been cancelled while another simulation
          // was active. Do not let it touch shared evaluator/JIT state.
          ensureNotCancelled(id);

          if (!payload || typeof payload !== 'object') {
            throw new Error('Simulation payload missing');
          }

          // Backwards-compatible: payload can be { model, options } or { modelId, parameterOverrides?, options }
          const p = payload as unknown;
          let model: BNGLModel | undefined;
          let options: SimulationOptions | undefined;
          let cachedModelId: number | undefined;
          let cachedSourceModel: BNGLModel | undefined;
          let hasParameterOverrides = false;
          let parameterOverrides: Record<string, number> | undefined;

          if (isSimulateModelPayload(p)) {
            model = p.model;
            options = p.options;
          } else if (isSimulateModelIdPayload(p)) {
            const cached = cachedModels.get(p.modelId);
            if (!cached) throw new Error('Cached model not found in worker');
            touchCachedModel(p.modelId);
            cachedModelId = p.modelId;
            cachedSourceModel = cached;
            options = p.options;
            parameterOverrides = p.parameterOverrides;
            hasParameterOverrides = !!p.parameterOverrides && Object.keys(p.parameterOverrides).length > 0;

            if (hasParameterOverrides) {
              model = applyParameterOverrides(cached, p.parameterOverrides!);
            } else {
              // Defer expanded-cache selection until the effective method is
              // known. Pure NFsim must use the compact source rule model and
              // should not make an unused expanded network look recently used.
              model = cached;
            }
          }

          if (!model || !options) {
            throw new Error('Simulation payload incomplete');
          }

          const sharedOutput = isRecord(p) && 'sharedOutput' in p && isSharedSimulationOutputDescriptor((p as Record<string, unknown>).sharedOutput)
            ? (p as { sharedOutput: SharedSimulationOutputDescriptor }).sharedOutput
            : undefined;

          // Determine if this is an NFsim simulation
          const phases = model.simulationPhases || [];

          // Check for mixed-method workflows (phases with different methods)
          const hasMixedMethods = phases.length > 1 &&
            phases.some((ph) => (ph.method === 'nfsim' ? 'nf' : ph.method) !== (phases[0].method === 'nfsim' ? 'nf' : phases[0].method));

          const requestedExplicitMethod = Boolean(options.method && options.method !== 'default');

          // Resolve effective method from 'default' (Auto) to explicit 'ode'/'ssa'/'nf'
          let effectiveMethod: 'ode' | 'ssa' | 'nf' | 'pla' | 'psa' = 'ode';

          if (requestedExplicitMethod) {
            effectiveMethod = options.method === 'nfsim'
              ? 'nf'
              : options.method as 'ode' | 'ssa' | 'nf' | 'pla' | 'psa';
          } else if (phases.length > 0) {
            const m = phases[0].method === 'nfsim' ? 'nf' : phases[0].method;
            if (m === 'nf' || m === 'ssa' || m === 'ode' || m === 'pla' || m === 'psa') {
              effectiveMethod = m;
            }
          }

          // For mixed-method workflows invoked with 'default', preserve 'default' so
          // SimulationLoop dispatches each phase using its own authored method instead
          // of forcing every phase onto phases[0].method.
          if (!(hasMixedMethods && !requestedExplicitMethod)) {
            options.method = effectiveMethod;
          }

          // Fail explicitly on retired legacy ODE solvers (never silently map to CVODE).
          assertSupportedSolver(options.solver);

          activeSimulationJobId = id;
          activeSimulationMethod = effectiveMethod;

          // Merge model action defaults only when the UI did not explicitly override them.
          options = mergeSimulationOptionsWithModelActionDefaults(options, model, effectiveMethod);

          const isNF = effectiveMethod === 'nf' && !hasMixedMethods;
          const bnglSource = extractBnglSource(p, model, cachedModelId);

          const VERBOSE_BNGL_WORKER_DEBUG = false; // enable for extra bngl worker debug
          if (VERBOSE_BNGL_WORKER_DEBUG) {
            workerVerboseLog(
              `[Worker Debug] Resolved method: ${effectiveMethod}, isNF=${isNF}, hasMixedMethods=${hasMixedMethods}, hasSource=${Boolean(bnglSource)}`
            );
          }

          // Delegate to appropriate simulator
          const hasNfPhase = isNF || phases.some((ph) => {
            const m = String(ph.method ?? '').toLowerCase();
            return m === 'nf' || m === 'nfsim';
          });

          const results: Bng3SimulationResults = await (async () => {
            if (hasNfPhase && !bnglSource) {
              throw new Error(
                'NFsim execution via BNG3 (bng3_nf) requires original BNGL source; silent SSA/XML fallback is disabled.',
              );
            }
            if (isNF && !hasMixedMethods) {
              workerVerboseLog('[Worker] Using BNG3 bng3_nf for network-free simulation');

              if (!model) throw new Error('Model missing for NFsim simulation');
              if (!options) throw new Error('Options missing for NFsim simulation');
              if (phases.some((ph) => ph.stop_if)) {
                throw new Error('NFsim does not support stop_if conditions.');
              }
              if (phases.some((ph) => ph.sample_times && ph.sample_times.length > 0)) {
                throw new Error('NFsim does not support nonuniform sample_times.');
              }
              if (!bnglSource) {
                throw new Error(
                  'NFsim execution via BNG3 (bng3_nf) requires original BNGL source; silent SSA/XML fallback is disabled.',
                );
              }

              safePostMessage({
                id,
                type: 'progress',
                payload: { message: 'Running network-free simulation in BNG3 (bng3_nf)...' }
              });

              const hasSpeciesObservables = (model.observables || [])
                .some((obs) => String(obs.type ?? '').toLowerCase() === 'species');

              const partitioned = partitionModelOverrides(cachedSourceModel ?? model, parameterOverrides);
              const nfEngine =
                (options as { nfEngine?: 'auto' | 'nfnext' | 'nfcore' }).nfEngine ?? 'auto';
              const nfResults = await runNfWithBng3({
                bngl_source: bnglSource,
                source_name: model.name ?? 'inline.bngl',
                engine: nfEngine,
                ...(partitioned.parameterOverrides ? { parameter_overrides: partitioned.parameterOverrides } : {}),
                ...(partitioned.speciesOverrides ? { species_overrides: partitioned.speciesOverrides } : {}),
                ...(partitioned.compartmentOverrides ? { compartment_overrides: partitioned.compartmentOverrides } : {}),
                t_end: options.t_end ?? 10,
                n_steps: options.n_steps ?? 100,
                ...(options.seed !== undefined ? { seed: options.seed } : {}),
                ...(options.utl !== undefined ? { utl: options.utl } : {}),
                ...(options.gml !== undefined ? { gml: options.gml } : {}),
                ...(options.equilibrate !== undefined ? { equil: options.equilibrate } : {}),
                ...(hasSpeciesObservables ? { cb: true } : {}),
                ...(options.maxEvents !== undefined ? { max_events: options.maxEvents } : {}),
                ...(options.maxSteps !== undefined ? { max_sim_steps: options.maxSteps } : {}),
              });

              if (nfResults.warnings && nfResults.warnings.length > 0) {
                safePostMessage({
                  id: -1,
                  type: 'warning',
                  payload: { message: `NFsim Warnings:\n• ${nfResults.warnings.join('\n• ')}` }
                });
              }

              return nfResults;
            }

            if (bnglSource) {
              workerVerboseLog('[Worker] Using BNG3 bng3_finite for simulation');

              const hasMultiStageProtocol =
                hasMixedMethods ||
                phases.length > 1 ||
                (model.parameterChanges?.length ?? 0) > 0 ||
                (model.concentrationChanges?.length ?? 0) > 0;

              const matchesProtocolMethod =
                !requestedExplicitMethod ||
                phases.length === 0 ||
                phases.every((ph) => (ph.method === 'nfsim' ? 'nf' : ph.method) === effectiveMethod);

              const singlePhase = phases.length === 1 ? phases[0] : undefined;
              const singlePhaseUnmodified =
                !requestedExplicitMethod &&
                singlePhase !== undefined &&
                (options.t_end === undefined || Math.abs(options.t_end - singlePhase.t_end) <= 1e-12) &&
                (options.n_steps === undefined || options.n_steps === singlePhase.n_steps) &&
                (options.atol === undefined || options.atol === singlePhase.atol) &&
                (options.rtol === undefined || options.rtol === singlePhase.rtol) &&
                (options.seed === undefined || options.seed === singlePhase.seed) &&
                (!options.solver || options.solver === 'auto') &&
                options.steadyState === undefined;

              const hasAuthoredActions =
                (hasMultiStageProtocol && matchesProtocolMethod) ||
                singlePhaseUnmodified ||
                (!requestedExplicitMethod && phases.length === 0 && (model.actions?.length ?? 0) > 0);

              const mode: 'authored' | 'one_phase' = hasAuthoredActions ? 'authored' : 'one_phase';
              const phaseOptions: FinitePhaseOptions | undefined =
                mode === 'one_phase'
                  ? {
                      method: effectiveMethod as FinitePhaseOptions['method'],
                      solver: mapSolverOption(options.solver, options.sparse),
                      t_end: options.t_end ?? 100,
                      n_steps: options.n_steps ?? 100,
                      ...(options.rtol !== undefined ? { rtol: options.rtol } : {}),
                      ...(options.atol !== undefined ? { atol: options.atol } : {}),
                      ...(options.sparse !== undefined ? { sparse: options.sparse } : {}),
                      ...(options.seed !== undefined ? { seed: options.seed } : {}),
                      ...(options.maxEvents !== undefined ? { max_events: options.maxEvents } : {}),
                      ...(options.maxSteps !== undefined ? { max_sim_steps: options.maxSteps } : {}),
                      ...(options.steadyState !== undefined ? { steady_state: options.steadyState } : {}),
                      ...(options.steadyStateTolerance !== undefined ? { steady_state_tol: options.steadyStateTolerance } : {}),
                      ...(options.poplevel !== undefined ? { poplevel: options.poplevel } : {}),
                      ...(options.print_functions !== undefined ? { print_functions: options.print_functions } : {}),
                    }
                  : undefined;

              const actionParams = {
                sourceName: model.name ?? 'inline.bngl',
                mode,
                ...(phaseOptions ? { phaseOptions } : {}),
                includeSpeciesData: options.includeSpeciesData ?? false,
                includeExpandedNetwork: options.includeExpandedNetwork ?? false,
                ...(options.recordFirings !== undefined ? { recordFirings: options.recordFirings } : {}),
                ...(options.maxFiringEvents !== undefined ? { maxFiringEvents: options.maxFiringEvents } : {}),
                ...(options.maxEvents !== undefined ? { maxEvents: options.maxEvents } : {}),
                ...(options.maxSteps !== undefined ? { maxSimSteps: options.maxSteps } : {}),
                ...(options.maxSpecies !== undefined ? { maxSpecies: options.maxSpecies } : {}),
                ...(options.maxIterations !== undefined ? { maxIterations: options.maxIterations } : {}),
                ...((options as SimulationOptions & { maxAgg?: number }).maxAgg !== undefined
                  ? { maxAgg: (options as SimulationOptions & { maxAgg?: number }).maxAgg }
                  : {}),
              };

              const partitioned = partitionModelOverrides(cachedSourceModel ?? model, parameterOverrides);
              const finiteResults = cachedModelId !== undefined
                ? await runWithPersistentSession(
                    cachedModelId,
                    bnglSource,
                    model.name ?? 'inline.bngl',
                    partitioned,
                    actionParams,
                  )
                : await runFiniteActionsWithBng3({
                    bnglSource,
                    ...(partitioned.parameterOverrides ? { parameterOverrides: partitioned.parameterOverrides } : {}),
                    ...(partitioned.speciesOverrides ? { speciesOverrides: partitioned.speciesOverrides } : {}),
                    ...(partitioned.compartmentOverrides ? { compartmentOverrides: partitioned.compartmentOverrides } : {}),
                    ...actionParams,
                  });

              if (finiteResults.warnings && finiteResults.warnings.length > 0) {
                safePostMessage({
                  id: -1,
                  type: 'warning',
                  payload: { message: finiteResults.warnings.join('\n• ') }
                });
              }

              return finiteResults;
            }

            throw new Error(
              'Simulation requires original BNGL source for BNG3 WASM execution; legacy TS simulation fallback has been removed.',
            );
          })();

          if (sharedOutput) {
            writeResultsToSharedOutput(results, sharedOutput);
            const response: WorkerResponse = { id, type: 'simulate_shared_success', payload: { slot: sharedOutput.slot } };
            safePostMessage(response);
          } else {
            const response: WorkerResponse = { id, type: 'simulate_success', payload: results };
            try {
              const compact = toCompactSimulationResult(results);
              if (compact) {
                response.payload = compact;
                ctx.postMessage(response, [compact.values]);
              } else {
                ctx.postMessage(response);
              }
            } catch (postError: any) {
              const msg = postError?.message ?? String(postError ?? '');
              if (/Data cannot be cloned|out of memory/i.test(msg)) {
                console.warn('[Worker] simulate_success payload too large; retrying without speciesData payload');
                const slimResults = {
                  ...(results as any),
                  speciesHeaders: undefined,
                  speciesData: undefined
                };
                const slimResponse: WorkerResponse = { id, type: 'simulate_success', payload: slimResults };
                ctx.postMessage(slimResponse);
              } else {
                throw postError;
              }
            }
          }
        } catch (error) {
          console.error('[Worker] Simulation error for job', id, error);
          const response: WorkerResponse = { id, type: 'simulate_error', payload: serializeError(error) };
          safePostMessage(response);
        } finally {
          markJobComplete(id);
          if (activeSimulationJobId === id) {
            activeSimulationJobId = null;
            activeSimulationMethod = null;
          }
        }
      });
      return;
    }

    if (type === 'cache_model') {
      registerJob(id);
      try {
        const p = payload as unknown;
        const model = isCacheModelPayload(p) ? p.model : undefined;
        if (!model) throw new Error('Cache model payload missing');
        const modelId = nextModelId++;
        // Store a shallow clone to avoid accidental mutation from main thread
        const stored: BNGLModel = {
          ...model,
          parameters: { ...(model.parameters || {}) },
          moleculeTypes: (model.moleculeTypes || []).map((m) => ({ ...m })),
          species: (model.species || []).map((s) => ({ ...s })),
          observables: (model.observables || []).map((o) => ({ ...o })),
          reactions: (model.reactions || []).map((r) => ({ ...r })),
          reactionRules: (model.reactionRules || []).map((r) => ({ ...r })),
          // Preserve action-derived simulation simulationOptions for parity and for simulateCached callers
          simulationOptions: model.simulationOptions ? { ...(model.simulationOptions as any) } : model.simulationOptions,
          simulationPhases: (model.simulationPhases || []).map((p: any) => ({ ...p })),
          concentrationChanges: (model.concentrationChanges || []).map((c: any) => ({ ...c })),
          parameterChanges: (model.parameterChanges || []).map((c: any) => ({ ...c })),
        };
        cachedModels.set(modelId, stored);
        expandedCachedModels.delete(modelId);
        const source = extractBnglSource(p, model);
        if (source) {
          cachedSources.set(modelId, source);
        } else {
          cachedSources.delete(modelId);
        }
        // Enforce LRU eviction if we exceed the cache size
        try {
          if (cachedModels.size > MAX_CACHED_MODELS) {
            const it = cachedModels.keys();
            const oldest = it.next().value as number | undefined;
            if (typeof oldest === 'number') {
              cachedModels.delete(oldest);
              cachedSources.delete(oldest);
              expandedCachedModels.delete(oldest);
              const oldSessId = cachedBng3Sessions.get(oldest);
              if (oldSessId !== undefined) {
                cachedBng3Sessions.delete(oldest);
                void bng3SessionManager.release(oldSessId);
              }
              workerVerboseLog('[Worker] Evicted cached model (LRU) id=', oldest);
            }
          }
        } catch (e) {
          // ignore eviction errors
        }
        const response: WorkerResponse = { id, type: 'cache_model_success', payload: { modelId } };
        safePostMessage(response);
      } catch (error) {
        console.error('[Worker] Cache model error for job', id, error);
        const response: WorkerResponse = { id, type: 'cache_model_error', payload: serializeError(error) };
        safePostMessage(response);
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if (type === 'release_model') {
      registerJob(id);
      try {
        const p = payload as unknown;
        const modelId = isReleaseModelPayload(p) ? p.modelId : undefined;
        if (typeof modelId !== 'number') throw new Error('release_model payload missing modelId');
        cachedModels.delete(modelId);
        cachedSources.delete(modelId);
        expandedCachedModels.delete(modelId);
        const sessId = cachedBng3Sessions.get(modelId);
        if (sessId !== undefined) {
          cachedBng3Sessions.delete(modelId);
          void bng3SessionManager.release(sessId);
        }
        const response: WorkerResponse = { id, type: 'release_model_success', payload: { modelId } };
        safePostMessage(response);
      } catch (error) {
        console.error('[Worker] Release model error for job', id, error);
        const response: WorkerResponse = { id, type: 'release_model_error', payload: serializeError(error) };
        safePostMessage(response);
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if (type === 'get_prepared_network') {
      registerJob(id);
      try {
        const request = payload as { modelId?: unknown; parameterOverrides?: unknown };
        if (typeof request?.modelId !== 'number') throw new Error('get_prepared_network payload missing modelId');
        const source = cachedModels.get(request.modelId);
        if (!source) throw new Error('Cached model not found in worker');
        touchCachedModel(request.modelId);
        const overrides = isRecord(request.parameterOverrides)
          ? request.parameterOverrides as Record<string, number>
          : undefined;
        const bnglSource = extractBnglSource(request, source, request.modelId);
        let prepared = overrides && Object.keys(overrides).length > 0
          ? applyParameterOverrides(source, overrides)
          : source;
        if ((prepared.reactionRules?.length ?? 0) > 0 && (prepared.reactions?.length ?? 0) === 0) {
          if (!bnglSource) {
            throw new Error('get_prepared_network requires original BNGL source for BNG3 WASM expansion.');
          }
          const partitioned = partitionModelOverrides(source, overrides);
          const netText = await exportTextWithBng3({
            bnglSource,
            sourceName: source.name ?? 'inline.bngl',
            format: 'net',
            generateNetwork: true,
            ...(partitioned.parameterOverrides ? { parameterOverrides: partitioned.parameterOverrides } : {}),
            ...(partitioned.speciesOverrides ? { speciesOverrides: partitioned.speciesOverrides } : {}),
            ...(partitioned.compartmentOverrides ? { compartmentOverrides: partitioned.compartmentOverrides } : {}),
          });
          prepared = parseGeneratedNetIntoModel(prepared, netText);
          cacheExpandedModel(request.modelId, prepared);
        }
        safePostMessage({ id, type: 'get_prepared_network_success', payload: prepared } satisfies WorkerResponse);
      } catch (error) {
        safePostMessage({ id, type: 'get_prepared_network_error', payload: serializeError(error) } satisfies WorkerResponse);
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if ((type as string) === 'run_actions') {
      registerJob(id);
      enqueueSimulation(id, async () => {
        try {
          ensureNotCancelled(id);
          if (!isRecord(payload)) {
            throw new Error('run_actions payload missing');
          }
          const p = payload as Record<string, unknown>;
          const bnglSource = extractBnglSource(p);
          if (!bnglSource) {
            throw new Error('run_actions requires original BNGL source');
          }
          const phaseOptions = isRecord(p.phaseOptions)
            ? (p.phaseOptions as unknown as FinitePhaseOptions)
            : undefined;
          assertSupportedSolver(phaseOptions?.solver);

          const results = await runFiniteActionsWithBng3({
            bnglSource,
            sourceName: typeof p.sourceName === 'string' ? p.sourceName : 'inline.bngl',
            ...(isRecord(p.parameterOverrides)
              ? { parameterOverrides: p.parameterOverrides as Record<string, number> }
              : {}),
            ...(isRecord(p.speciesOverrides)
              ? { speciesOverrides: p.speciesOverrides as Record<string, number> }
              : {}),
            ...(isRecord(p.compartmentOverrides)
              ? { compartmentOverrides: p.compartmentOverrides as Record<string, number> }
              : {}),
            ...(Array.isArray(p.actions)
              ? { actions: p.actions as SessionUpdateAction[] }
              : {}),
            ...(p.mode === 'authored' || p.mode === 'one_phase'
              ? { mode: p.mode }
              : {}),
            ...(phaseOptions ? { phaseOptions } : {}),
            ...(typeof p.includeSpeciesData === 'boolean'
              ? { includeSpeciesData: p.includeSpeciesData }
              : {}),
            ...(typeof p.includeExpandedNetwork === 'boolean'
              ? { includeExpandedNetwork: p.includeExpandedNetwork }
              : {}),
            ...(typeof p.recordFirings === 'boolean'
              ? { recordFirings: p.recordFirings }
              : {}),
            ...(typeof p.maxFiringEvents === 'number'
              ? { maxFiringEvents: p.maxFiringEvents }
              : {}),
            ...(typeof p.maxEvents === 'number' ? { maxEvents: p.maxEvents } : {}),
            ...(typeof p.maxSimSteps === 'number' ? { maxSimSteps: p.maxSimSteps } : {}),
            ...(typeof p.maxSpecies === 'number' ? { maxSpecies: p.maxSpecies } : {}),
            ...(typeof p.maxReactions === 'number' ? { maxReactions: p.maxReactions } : {}),
            ...(typeof p.maxIterations === 'number' ? { maxIterations: p.maxIterations } : {}),
          });

          const compact = toCompactSimulationResult(results);
          if (compact) {
            safePostMessage({ id, type: 'run_actions_success', payload: compact });
          } else {
            safePostMessage({ id, type: 'run_actions_success', payload: results });
          }
        } catch (error) {
          console.error('[Worker] run_actions error for job', id, error);
          safePostMessage({ id, type: 'run_actions_error', payload: serializeError(error) });
        } finally {
          markJobComplete(id);
        }
      });
      return;
    }

    if ((type as string) === 'bng3_validate') {
      registerJob(id);
      try {
        if (!isRecord(payload)) throw new Error('bng3_validate payload missing');
        const p = payload as Record<string, unknown>;
        const bnglSource = extractBnglSource(p);
        if (!bnglSource) throw new Error('bng3_validate requires non-empty BNGL source');
        const result = await validateBnglWithBng3(
          bnglSource,
          typeof p.sourceName === 'string' ? p.sourceName : 'inline.bngl',
        );
        safePostMessage({ id, type: 'bng3_validate_success', payload: result });
      } catch (error) {
        safePostMessage({ id, type: 'bng3_validate_error', payload: serializeError(error) });
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if ((type as string) === 'bng3_eval_observable') {
      registerJob(id);
      try {
        if (!isRecord(payload)) throw new Error('bng3_eval_observable payload missing');
        const p = payload as Record<string, unknown>;
        const modelId = typeof p.modelId === 'number' ? p.modelId : undefined;
        const bnglSource = extractBnglSource(p, undefined, modelId);
        if (!bnglSource) throw new Error('bng3_eval_observable requires original BNGL source');
        const pattern = typeof p.pattern === 'string' ? p.pattern : '';
        if (!pattern.trim()) throw new Error('bng3_eval_observable requires non-empty pattern');
        const observableType = p.observableType === 'Species' ? 'Species' : 'Molecules';
        const result = await evalObservableWithBng3({
          bnglSource,
          sourceName: typeof p.sourceName === 'string' ? p.sourceName : 'inline.bngl',
          pattern,
          observableType,
          ...(isRecord(p.parameterOverrides)
            ? { parameterOverrides: p.parameterOverrides as Record<string, number> }
            : {}),
          ...(isRecord(p.speciesOverrides)
            ? { speciesOverrides: p.speciesOverrides as Record<string, number> }
            : {}),
        });
        safePostMessage({ id, type: 'bng3_eval_observable_success', payload: result });
      } catch (error) {
        safePostMessage({ id, type: 'bng3_eval_observable_error', payload: serializeError(error) });
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if ((type as string) === 'bng3_parameter_scan') {
      registerJob(id);
      enqueueSimulation(id, async () => {
        try {
          ensureNotCancelled(id);
          if (!isRecord(payload)) throw new Error('bng3_parameter_scan payload missing');
          const p = payload as Record<string, unknown>;
          const modelId = typeof p.modelId === 'number' ? p.modelId : undefined;
          const bnglSource = extractBnglSource(p, undefined, modelId);
          if (!bnglSource) throw new Error('bng3_parameter_scan requires original BNGL source');
          const phaseOptions = isRecord(p.phaseOptions)
            ? (p.phaseOptions as unknown as FinitePhaseOptions)
            : undefined;
          assertSupportedSolver(phaseOptions?.solver);
          const parameters = Array.isArray(p.parameters)
            ? (p.parameters as SessionParameterScanAxis[])
            : [];
          const result = await parameterScanWithBng3({
            bnglSource,
            sourceName: typeof p.sourceName === 'string' ? p.sourceName : 'inline.bngl',
            parameters,
            ...(isRecord(p.parameterOverrides)
              ? { parameterOverrides: p.parameterOverrides as Record<string, number> }
              : {}),
            ...(p.mode === 'authored' || p.mode === 'one_phase'
              ? { mode: p.mode }
              : {}),
            ...(phaseOptions ? { phaseOptions } : {}),
            ...(typeof p.resetState === 'boolean' ? { resetState: p.resetState } : {}),
            ...(typeof p.steadyState === 'boolean' ? { steadyState: p.steadyState } : {}),
            ...(Array.isArray(p.observableNames)
              ? { observableNames: p.observableNames as string[] }
              : {}),
          });
          safePostMessage({ id, type: 'bng3_parameter_scan_success', payload: result });
        } catch (error) {
          safePostMessage({ id, type: 'bng3_parameter_scan_error', payload: serializeError(error) });
        } finally {
          markJobComplete(id);
        }
      });
      return;
    }

    if ((type as string) === 'bng3_export_text') {
      registerJob(id);
      try {
        if (!isRecord(payload)) throw new Error('bng3_export_text payload missing');
        const p = payload as Record<string, unknown>;
        const modelId = typeof p.modelId === 'number' ? p.modelId : undefined;
        const bnglSource = extractBnglSource(p, undefined, modelId);
        if (!bnglSource) throw new Error('bng3_export_text requires original BNGL source');
        const format = String(p.format ?? 'bngl') as SessionTextExportFormat;
        const outputFormat = p.outputFormat === 'json' || p.outputFormat === 'gml'
          ? p.outputFormat
          : undefined;
        const parameterOverrides = isRecord(p.parameterOverrides)
          ? (p.parameterOverrides as Record<string, number>)
          : undefined;
        const text = await exportTextWithBng3({
          bnglSource,
          sourceName: typeof p.sourceName === 'string' ? p.sourceName : 'inline.bngl',
          format,
          ...(outputFormat ? { outputFormat } : {}),
          ...(parameterOverrides ? { parameterOverrides } : {}),
        });
        safePostMessage({ id, type: 'bng3_export_text_success', payload: { format, text } });
      } catch (error) {
        safePostMessage({ id, type: 'bng3_export_text_error', payload: serializeError(error) });
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if ((type as string) === 'bng3_interchange_export') {
      registerJob(id);
      try {
        if (!isRecord(payload)) throw new Error('bng3_interchange_export payload missing');
        const p = payload as Record<string, unknown>;
        const modelId = typeof p.modelId === 'number' ? p.modelId : undefined;
        const bnglSource = extractBnglSource(p, undefined, modelId);
        if (!bnglSource) throw new Error('bng3_interchange_export requires original BNGL source');
        const format = String(p.format ?? 'sbml') as Bng3InterchangeExportFormat;
        const result = await bnglToExportWithBng3({
          bnglSource,
          sourceName: typeof p.sourceName === 'string' ? p.sourceName : 'model.bngl',
          format,
          parameterOverrides: isRecord(p.parameterOverrides)
            ? (p.parameterOverrides as Record<string, number>)
            : undefined,
          speciesOverrides: isRecord(p.speciesOverrides)
            ? (p.speciesOverrides as Record<string, number>)
            : undefined,
          compartmentOverrides: isRecord(p.compartmentOverrides)
            ? (p.compartmentOverrides as Record<string, number>)
            : undefined,
          options: isRecord(p.options) ? p.options : undefined,
        });
        safePostMessage({ id, type: 'bng3_interchange_export_success', payload: result });
      } catch (error) {
        safePostMessage({ id, type: 'bng3_interchange_export_error', payload: serializeError(error) });
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if ((type as string) === 'bng3_analyze') {
      registerJob(id);
      try {
        if (!isRecord(payload)) throw new Error('bng3_analyze payload missing');
        const p = payload as Record<string, unknown>;
        const analysis = String(p.analysis ?? '') as Bng3AnalysisKind | string;
        if (!analysis) throw new Error('bng3_analyze requires analysis kind');
        const modelId = typeof p.modelId === 'number' ? p.modelId : undefined;
        const bnglSource = extractBnglSource(p, undefined, modelId);
        const result = await analyzeWithBng3({
          analysis,
          ...(bnglSource ? { bnglSource } : {}),
          sourceName: typeof p.sourceName === 'string' ? p.sourceName : 'model.bngl',
          parameterOverrides: isRecord(p.parameterOverrides)
            ? (p.parameterOverrides as Record<string, number>)
            : undefined,
          speciesOverrides: isRecord(p.speciesOverrides)
            ? (p.speciesOverrides as Record<string, number>)
            : undefined,
          compartmentOverrides: isRecord(p.compartmentOverrides)
            ? (p.compartmentOverrides as Record<string, number>)
            : undefined,
          options: isRecord(p.options) ? p.options : undefined,
        });
        safePostMessage({ id, type: 'bng3_analyze_success', payload: result });
      } catch (error) {
        safePostMessage({ id, type: 'bng3_analyze_error', payload: serializeError(error) });
      } finally {
        markJobComplete(id);
      }
      return;
    }

    if (type === 'generate_network') {
      registerJob(id);
      const jobEntry = jobStates.get(id);
      if (!jobEntry) return; // Should not happen
      (async () => {
        try {
          if (!payload || typeof payload !== 'object') {
            throw new Error('Generate network payload missing');
          }

          const p = payload as { model: BNGLModel; options?: NetworkGeneratorOptions };
          const model = p.model;
          let options = p.options;

          if (!model) {
            throw new Error('Model missing in generate_network payload');
          }

          // Check for model-defined generate_network action to override defaults
          if (model.actions) {
             const genAction = model.actions.slice().reverse().find(a => a.type === 'generate_network');
             if (genAction) {
                 const actionMaxIter = Number(genAction.args['max_iter']);
                 if (!isNaN(actionMaxIter)) {
                     workerVerboseLog(`[Worker] Overriding maxIterations with model action value: ${actionMaxIter}`);
                     options = { ...options, maxIterations: actionMaxIter };
                 }
                 
                 const actionMaxAgg = Number(genAction.args['max_agg']);
                 if (!isNaN(actionMaxAgg)) {
                     workerVerboseLog(`[Worker] Overriding maxAgg with model action value: ${actionMaxAgg}`);
                     options = { ...options, maxAgg: actionMaxAgg };
                 }
                 
                 const actionMaxStoich = Number(genAction.args['max_stoich']);
                 if (!isNaN(actionMaxStoich)) {
                    // For simple numeric max_stoich
                     workerVerboseLog(`[Worker] Overriding maxStoich with model action value: ${actionMaxStoich}`);
                     // Note: NetworkGenerator expects Map<string, number> or number, simplified here
                     options = { ...options, maxStoich: actionMaxStoich as any };
                 }
             }
          }

          // Prepare model with merged network options.
          // Preserve parser-populated options (e.g., max_stoich maps) unless explicitly overridden.
          const mergedNetworkOptions: Record<string, any> = { ...(model.networkOptions || {}) };
          if (options?.maxSpecies !== undefined) mergedNetworkOptions.maxSpecies = options.maxSpecies;
          if (options?.maxReactions !== undefined) mergedNetworkOptions.maxReactions = options.maxReactions;
          if (options?.maxIterations !== undefined) mergedNetworkOptions.maxIter = options.maxIterations;
          if (options?.maxAgg !== undefined) mergedNetworkOptions.maxAgg = options.maxAgg;
          if (options?.maxStoich !== undefined) {
            mergedNetworkOptions.maxStoich = options.maxStoich instanceof Map
              ? Object.fromEntries(options.maxStoich.entries())
              : options.maxStoich;
          }

          const modelWithOptions = {
            ...model,
            networkOptions: mergedNetworkOptions
          };

          // Call service
          const bnglSource = extractBnglSource(p, model);
          if (bnglSource) {
            const netResp = await generateNetworkWithBng3({
              bnglSource,
              sourceName: model.name ?? 'inline.bngl',
              ...(mergedNetworkOptions.maxSpecies !== undefined
                ? { maxSpecies: Number(mergedNetworkOptions.maxSpecies) }
                : {}),
              ...(mergedNetworkOptions.maxReactions !== undefined
                ? { maxReactions: Number(mergedNetworkOptions.maxReactions) }
                : {}),
              ...(mergedNetworkOptions.maxIter !== undefined
                ? { maxIterations: Number(mergedNetworkOptions.maxIter) }
                : {}),
              ...(mergedNetworkOptions.maxAgg !== undefined
                ? { maxAgg: Number(mergedNetworkOptions.maxAgg) }
                : {}),
            });
            if (netResp.status === 'limit' || netResp.provenance?.truncated) {
              throw new Error(
                `Network generation budget exceeded (${netResp.provenance?.truncation_reason ?? 'limit'}): ` +
                `${netResp.species_count} species, ${netResp.reaction_count} reactions.`,
              );
            }
            const netText = await exportTextWithBng3({
              bnglSource,
              sourceName: model.name ?? 'inline.bngl',
              format: 'net',
              generateNetwork: true,
              ...(mergedNetworkOptions.maxSpecies !== undefined
                ? { maxSpecies: Number(mergedNetworkOptions.maxSpecies) }
                : {}),
              ...(mergedNetworkOptions.maxReactions !== undefined
                ? { maxReactions: Number(mergedNetworkOptions.maxReactions) }
                : {}),
              ...(mergedNetworkOptions.maxIter !== undefined
                ? { maxIterations: Number(mergedNetworkOptions.maxIter) }
                : {}),
            });
            const generatedModel = parseGeneratedNetIntoModel(modelWithOptions, netText);
            const response: WorkerResponse = { id, type: 'generate_network_success', payload: generatedModel };
            safePostMessage(response);
            return;
          }

          throw new Error(
            'Network generation requires original BNGL source for BNG3 WASM execution; legacy TS expansion has been removed.',
          );
        } catch (error) {
          console.error('[Worker] Generate network error for job', id, error);
          const response: WorkerResponse = { id, type: 'generate_network_error', payload: serializeError(error) };
          safePostMessage(response);
        } finally {
          markJobComplete(id);
        }
      })();
      return;
    }

    if (type === 'analyse_network') {
      workerVerboseLog('[Worker] Received analyse_network request', id);
      registerJob(id);
      try {
        const analysisPayload = payload as NetworkAnalysisPayload;
        if (!analysisPayload || !Array.isArray(analysisPayload.nodeLabels)) {
          throw new Error('analyse_network: invalid or missing NetworkAnalysisPayload');
        }
        const { result: bng3Metrics } = await analyzeWithBng3<{
          numNodes?: number;
          numEdges?: number;
          globalClustering?: number;
          diameter?: number;
          averageShortestPathLength?: number;
          numCommunities?: number;
          modularity?: number;
          numConnectedComponents?: number;
          hubSpeciesIndices?: number[];
        }>({
          analysis: 'network_metrics',
          options: {
            node_labels: analysisPayload.nodeLabels,
            edges: analysisPayload.edges.map((e) => [e.from, e.to]),
            directed: analysisPayload.directed,
            compute_centrality: true,
          },
        });
        const nNodes = analysisPayload.nodeLabels.length;
        const inDegreeMap = new Map<number, number>();
        const outDegreeMap = new Map<number, number>();
        const degreeMap = new Map<number, number>();
        for (const edge of analysisPayload.edges) {
          const from = Number(edge.from);
          const to = Number(edge.to);
          if (Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from < nNodes && to >= 0 && to < nNodes) {
            outDegreeMap.set(from, (outDegreeMap.get(from) ?? 0) + 1);
            inDegreeMap.set(to, (inDegreeMap.get(to) ?? 0) + 1);
            degreeMap.set(from, (degreeMap.get(from) ?? 0) + 1);
            if (!analysisPayload.directed || from !== to) {
              degreeMap.set(to, (degreeMap.get(to) ?? 0) + 1);
            }
          }
        }
        const inDegree = Array.from({ length: nNodes }, (_, i) => inDegreeMap.get(i) ?? 0);
        const outDegree = Array.from({ length: nNodes }, (_, i) => outDegreeMap.get(i) ?? 0);
        const degree = Array.from({ length: nNodes }, (_, i) => degreeMap.get(i) ?? 0);
        const numConnected = Number(bng3Metrics.numConnectedComponents ?? 1);
        const result: import('../types').IgraphAnalysisResult = {
          nodeCount: Number(bng3Metrics.numNodes ?? nNodes),
          edgeCount: Number(bng3Metrics.numEdges ?? analysisPayload.edges.length),
          nodeLabels: analysisPayload.nodeLabels,
          graphType: analysisPayload.graphType,
          degree,
          inDegree,
          outDegree,
          hubNodeIndices: Array.isArray(bng3Metrics.hubSpeciesIndices) ? bng3Metrics.hubSpeciesIndices.map(Number) : [],
          betweenness: [],
          closeness: [],
          pagerank: [],
          localClustering: [],
          communityIds: [],
          globalClustering: Number(bng3Metrics.globalClustering ?? 0),
          diameter: Number(bng3Metrics.diameter ?? 0),
          avgPathLength: Number(bng3Metrics.averageShortestPathLength ?? 0),
          communityCount: Number(bng3Metrics.numCommunities ?? 1),
          modularity: Number(bng3Metrics.modularity ?? 0),
          components: numConnected,
          isConnected: numConnected <= 1,
        };
        const response: WorkerResponse = { id, type: 'analyse_network_success', payload: result };
        safePostMessage(response);
      } catch (error) {
        console.error('[Worker] Analyse network error for job', id, error);
        const response: WorkerResponse = { id, type: 'analyse_network_error', payload: serializeError(error) };
        safePostMessage(response);
      } finally {
        markJobComplete(id);
      }
      return;
    }

    console.warn('[Worker] Unknown message type received:', type);
    const response: WorkerResponse = {
      id,
      type: 'worker_internal_error',
      payload: { message: `Worker received unrecognized message type: ${type}` },
    };
    safePostMessage(response);
  });
}

export { };
