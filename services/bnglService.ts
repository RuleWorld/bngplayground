import type {
  BNGLModel,
  SimulationOptions,
  SimulationResults,
  WorkerRequest,
  WorkerResponse,
  SerializedWorkerError,
  NetworkGeneratorOptions,
  NetworkAnalysisPayload,
  IgraphAnalysisResult,
} from '../types';

type RequestOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
  description?: string;
};

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  cleanup: () => void;
  description?: string;
};

const DEFAULT_TIMEOUT_MS = 300_000;

import { toError } from './workerErrorUtils';
import { materializeSimulationResult, type SimulationResultPayload } from './workerResultTransport';
import { assertSupportedSolver, resolveSupportedFiniteSolver } from './legacySolverGuard';
import { getRegisteredModelSource, registerModelSource as registerSharedModelSource } from './modelSourceRegistry';
import type {
  Bng3AnalysisKind,
  Bng3AnalyzeResult,
  Bng3InterchangeExportFormat,
  Bng3InterchangeExportResult,
  Bng3ParameterScanResults,
  Bng3SimulationResults,
  FinitePhaseOptions,
  SessionEvalObservableResponse,
  SessionParameterScanAxis,
  SessionTextExportFormat,
  SessionUpdateAction,
  SessionValidateResponse,
} from './bng3Loader';

export interface RunActionsOptions {
  sourceName?: string;
  parameterOverrides?: Record<string, number>;
  speciesOverrides?: Record<string, number>;
  compartmentOverrides?: Record<string, number>;
  actions?: SessionUpdateAction[];
  mode?: 'authored' | 'one_phase';
  phaseOptions?: FinitePhaseOptions;
  includeSpeciesData?: boolean;
  includeExpandedNetwork?: boolean;
  recordFirings?: boolean;
  maxFiringEvents?: number;
  maxEvents?: number;
  maxSimSteps?: number;
  maxSpecies?: number;
  maxReactions?: number;
  maxIterations?: number;
}

export interface ParameterScanServiceOptions {
  bnglSource?: string;
  sourceName?: string;
  parameters: SessionParameterScanAxis[];
  parameterOverrides?: Record<string, number>;
  mode?: 'authored' | 'one_phase';
  phaseOptions?: FinitePhaseOptions;
  resetState?: boolean;
  steadyState?: boolean;
  observableNames?: string[];
}

class BnglService {
  private worker?: Worker;
  private messageId = 0;
  private promises = new Map<number, PendingRequest>();
  private ignoredResponseIds = new Set<number>();
  private terminated = false;
  private lastCachedModelId?: number;
  private lastCachedModel?: BNGLModel;
  private lastCachedModelRevision?: number;
  private lastCachedModelPromise?: Promise<number>;
  private modelCacheRequestId = 0;
  private retainedModel?: BNGLModel;
  private retainedSource?: string;
  private retainedParameterOverrides?: Record<string, number>;
  private modelSources = new WeakMap<BNGLModel, string>();
  private modelSpeciesSources = new WeakMap<object, string>();
  private parsedParamSnapshots = new WeakMap<object, Record<string, number>>();
  private progressListeners = new Set<(payload: any) => void>();
  private warningListeners = new Set<(payload: any) => void>();

  constructor() {
    this.initWorker();
  }

  private initWorker() {
    this.terminated = false;
    this.messageId = 0;
    this.promises = new Map();
    this.ignoredResponseIds = new Set();
    this.clearModelCache();
    if (typeof Worker === 'undefined') {
      this.worker = undefined;
      return;
    }
    // Vite needs the URL construction inline so it treats this import as a worker entry.
    this.worker = new Worker(new URL('./bnglWorker.ts', import.meta.url), { type: 'module' });

    this.worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
      const { id, type, payload } = event.data ?? {};

      // Handle progress/warning notifications separately and do not resolve/reject any pending promise
      if (type === 'progress' || type === 'generate_network_progress') {
        const progressPayload = payload ?? {};
        for (const cb of this.progressListeners) {
          try {
            cb(progressPayload);
          } catch (e) {
            console.warn('[BnglService] progress listener error', e);
          }
        }
        if (progressPayload && typeof progressPayload === 'object' && 'warning' in progressPayload) {
          for (const cb of this.warningListeners) {
            try {
              cb(progressPayload);
            } catch (e) {
              console.warn('[BnglService] warning listener error', e);
            }
          }
        }
        return;
      }

      if (type === 'warning') {
        for (const cb of this.warningListeners) {
          try {
            cb(payload);
          } catch (e) {
            console.warn('[BnglService] warning listener error', e);
          }
        }
        return;
      }

      if (type === 'worker_internal_error') {
        const err = toError('worker_internal_error', payload);
        if (err.stack) {
          console.error(`[Worker] ${err.message}\n${err.stack}`);
        } else {
          console.error(`[Worker] ${err.message}`);
        }
        if (typeof id === 'number' && id !== -1 && this.promises.has(id)) {
          const pending = this.promises.get(id)!;
          this.promises.delete(id);
          pending.cleanup();
          pending.reject(err);
          if (/wasm|oom|out of memory|unreachable|trap|memory/i.test(err.message)) {
            this.restart();
          }
          return;
        }
        this.rejectAllPending(err);
        this.restart();
        return;
      }

      if (typeof id !== 'number') {
        console.warn('[BnglService] Received response without numeric id:', event.data);
        return;
      }

      if (!this.promises.has(id)) {
        if (this.ignoredResponseIds.has(id)) {
          this.ignoredResponseIds.delete(id);
          return;
        }
        console.warn('[BnglService] Received response for unknown message id:', event.data);
        return;
      }

      const pending = this.promises.get(id)!;
      this.promises.delete(id);
      pending.cleanup();

      if (
        type === 'parse_success' ||
        type === 'simulate_success' ||
        type === 'generate_network_success' ||
        type === 'atomize_success' ||
        type === 'analyse_network_success' ||
        type === 'get_prepared_network_success' ||
        (type as string) === 'run_actions_success' ||
        (type as string) === 'bng3_validate_success' ||
        (type as string) === 'bng3_eval_observable_success' ||
        (type as string) === 'bng3_parameter_scan_success' ||
        (type as string) === 'bng3_export_text_success' ||
        (type as string) === 'bng3_interchange_export_success' ||
        (type as string) === 'bng3_analyze_success'
      ) {
        pending.resolve(payload);
        return;
      }
      // handle cache model responses as well
      if (type === 'cache_model_success' || type === 'release_model_success') {
        pending.resolve(payload);
        return;
      }

      if (
        type === 'parse_error' ||
        type === 'simulate_error' ||
        type === 'cache_model_error' ||
        type === 'release_model_error' ||
        type === 'get_prepared_network_error' ||
        type === 'generate_network_error' ||
        type === 'atomize_error' ||
        type === 'analyse_network_error' ||
        (type as string) === 'run_actions_error' ||
        (type as string) === 'bng3_validate_error' ||
        (type as string) === 'bng3_eval_observable_error' ||
        (type as string) === 'bng3_parameter_scan_error' ||
        (type as string) === 'bng3_export_text_error' ||
        (type as string) === 'bng3_interchange_export_error' ||
        (type as string) === 'bng3_analyze_error'
      ) {
        const errType = type === 'parse_error' ? 'parse'
          : type === 'simulate_error' ? 'simulate'
          : (type as string) === 'run_actions_error' ? 'run_actions'
          : (type as string) === 'bng3_validate_error' ? 'bng3_validate'
          : (type as string) === 'bng3_eval_observable_error' ? 'bng3_eval_observable'
          : (type as string) === 'bng3_parameter_scan_error' ? 'bng3_parameter_scan'
          : (type as string) === 'bng3_export_text_error' ? 'bng3_export_text'
          : (type as string) === 'bng3_interchange_export_error' ? 'bng3_interchange_export'
          : (type as string) === 'bng3_analyze_error' ? 'bng3_analyze'
          : type === 'atomize_error' ? 'atomize'
          : type === 'generate_network_error' ? 'generate_network'
          : type === 'analyse_network_error' ? 'analyse_network'
          : type === 'release_model_error' ? 'release_model'
          : type === 'get_prepared_network_error' ? 'get_prepared_network'
          : 'cache_model';
        const err = toError(errType, payload);
        pending.reject(err);
        return;
      }

      console.warn('[BnglService] Received response with unexpected type:', event.data);
      pending.reject(new Error('Unexpected worker response type'));
    });

    this.worker.addEventListener('error', (event) => {
      const baseMessage = event.message || (event.error && event.error.message) || 'unknown error';
      const details = `Worker error: ${baseMessage} at ${event.filename ?? 'unknown file'}:${event.lineno ?? '?'}:${event.colno ?? '?'}`;
      if (event.error && event.error.stack) {
        console.error(details, '\n', event.error.stack);
      } else {
        console.error(details, event);
      }
      this.rejectAllPending(details);
      this.restart();
    });

    this.worker.addEventListener('messageerror', (event) => {
      console.error('[BnglService] Worker failed to deserialize message:', event.data);
      this.rejectAllPending('Worker posted an unserializable message');
      this.restart();
    });
  }

  public restart() {
    console.warn('[BnglService] Restarting worker...');
    this.terminate('Restarting', false);
    this.initWorker();
  }

  private sendCancel(targetId: number) {
    if (this.terminated || !this.worker) return;
    try {
      const cancelRequest: WorkerRequest = { id: this.messageId++, type: 'cancel', payload: { targetId } };
      this.worker.postMessage(cancelRequest);
    } catch (error) {
      console.warn('[BnglService] Failed to post cancel message', error);
    }
  }

  private markResponseAsIgnorable(id: number) {
    this.ignoredResponseIds.add(id);
    if (this.ignoredResponseIds.size > 2048) {
      const oldest = this.ignoredResponseIds.values().next().value;
      if (typeof oldest === 'number') {
        this.ignoredResponseIds.delete(oldest);
      }
    }
  }

  private rejectAllPending(reason: string | Error) {
    const err = reason instanceof Error ? reason : new Error(reason);
    this.promises.forEach((pending, requestId) => {
      this.promises.delete(requestId);
      this.markResponseAsIgnorable(requestId);
      pending.cleanup();
      pending.reject(err);
    });
  }

  private postMessage<T>(type: WorkerRequest['type'], payload: WorkerRequest['payload'], options?: RequestOptions): Promise<T> {
    if (this.terminated) {
      return Promise.reject(new Error('Worker has been terminated'));
    }
    if (!this.worker) {
      if (typeof Worker === 'undefined') {
        return Promise.reject(new Error('Web Worker is unavailable in this environment'));
      }
      this.initWorker();
    }
    const id = this.messageId++;
    return new Promise<T>((resolve, reject) => {
      const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const signal = options?.signal ?? null;
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      let abortHandler: (() => void) | undefined;

      const cleanup = () => {
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = undefined;
        }
        if (signal && abortHandler) {
          signal.removeEventListener('abort', abortHandler);
          abortHandler = undefined;
        }
      };

      const pending: PendingRequest = {
        resolve: (value) => resolve(value as T),
        reject,
        cleanup,
        description: options?.description,
      };

      this.promises.set(id, pending);

      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        timeoutId = setTimeout(() => {
          if (!this.promises.has(id)) {
            return;
          }
          this.promises.delete(id);
          this.markResponseAsIgnorable(id);
          cleanup();
          this.sendCancel(id);
          const timeoutError = new Error(`${options?.description ?? type} timed out after ${timeoutMs} ms`);
          timeoutError.name = 'TimeoutError';
          reject(timeoutError);
        }, timeoutMs);
      }

      if (signal) {
        if (signal.aborted) {
          this.promises.delete(id);
          this.markResponseAsIgnorable(id);
          cleanup();
          this.sendCancel(id);
          reject(new DOMException(signal.reason ?? 'The operation was aborted.', 'AbortError'));
          return;
        }

        abortHandler = () => {
          if (!this.promises.has(id)) {
            return;
          }
          this.promises.delete(id);
          this.markResponseAsIgnorable(id);
          cleanup();
          this.sendCancel(id);
          reject(new DOMException(signal.reason ?? 'The operation was aborted.', 'AbortError'));
        };

        signal.addEventListener('abort', abortHandler);
      }

      let request: WorkerRequest;
      if (type === 'parse') {
        request = { id, type, payload: payload as string };
      } else if (type === 'simulate') {
        // payload may be one of the allowed simulate payload shapes (full model or modelId + overrides)
        request = { id, type, payload: payload as any };
      } else if (type === 'cache_model') {
        request = { id, type, payload: payload as { model: BNGLModel } };
      } else if (type === 'get_prepared_network') {
        request = { id, type, payload: payload as { modelId: number; parameterOverrides?: Record<string, number> } };
      } else {
        request = { id, type, payload } as WorkerRequest;
      }

      try {
        this.worker!.postMessage(request);
      } catch (error) {
        this.promises.delete(id);
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  public terminate(reason?: string, clearRetained = true) {
    if (this.terminated) return;
    this.terminated = true;
    try {
      this.worker?.terminate();
    } catch (error) {
      console.warn('[BnglService] Error terminating worker', error);
    }
    this.worker = undefined;
    this.clearModelCache(clearRetained);
    this.rejectAllPending(reason ?? 'Worker terminated');
  }

  public cancelAllPending(reason?: string) {
    const cancellation = new DOMException(reason ?? 'Requests cancelled', 'AbortError');
    this.promises.forEach((pending, requestId) => {
      this.promises.delete(requestId);
      this.markResponseAsIgnorable(requestId);
      this.sendCancel(requestId);
      pending.cleanup();
      pending.reject(cancellation);
    });
  }

  public async parse(code: string, options?: RequestOptions): Promise<BNGLModel> {
    const model = await this.postMessage<BNGLModel>('parse', code, { ...options, description: options?.description ?? 'Parse request' });
    this.registerModelSource(model, code);
    this.retainedModel = model;
    this.retainedSource = code;
    this.retainedParameterOverrides = undefined;
    return model;
  }

  public registerModelSource(model: BNGLModel, code: string): void {
    if (!model || typeof code !== 'string') return;
    this.modelSources.set(model, code);
    registerSharedModelSource(model, code);
    if (Array.isArray(model.species)) {
      this.modelSpeciesSources.set(model.species, code);
      this.parsedParamSnapshots.set(model.species, { ...(model.parameters || {}) });
    }
  }

  public getModelSource(model?: BNGLModel | null): string | undefined {
    if (!model) return this.retainedSource;
    return this.resolveModelSource(model) ?? getRegisteredModelSource(model) ?? this.retainedSource;
  }

  /** Return only slider changes belonging to the requested BNGL source. */
  public getParameterOverridesForSource(source?: string): Record<string, number> | undefined {
    return source === this.retainedSource && this.retainedParameterOverrides
      ? { ...this.retainedParameterOverrides }
      : undefined;
  }

  private resolveModelSource(model: BNGLModel): string | undefined {
    const inline = (model as { bnglSource?: unknown; source?: unknown }).bnglSource
      ?? (model as { source?: unknown }).source;
    if (typeof inline === 'string' && inline.trim().length > 0) {
      return inline;
    }
    return this.modelSources.get(model)
      ?? (Array.isArray(model.species) ? this.modelSpeciesSources.get(model.species) : undefined)
      ?? (this.retainedModel === model ? this.retainedSource : undefined);
  }

  private resolveInferredParameterOverrides(model: BNGLModel): Record<string, number> | undefined {
    if (!Array.isArray(model.species)) return undefined;
    const baseline = this.parsedParamSnapshots.get(model.species);
    if (!baseline || !model.parameters) return undefined;
    const changed: Record<string, number> = {};
    let hasChanges = false;
    for (const [k, v] of Object.entries(model.parameters)) {
      if (typeof v === 'number' && Number.isFinite(v) && baseline[k] !== v) {
        changed[k] = v;
        hasChanges = true;
      }
    }
    return hasChanges ? changed : undefined;
  }

  public simulate(model: BNGLModel, options: SimulationOptions, requestOptions?: RequestOptions): Promise<Bng3SimulationResults> {
    try {
      assertSupportedSolver(options?.solver);
    } catch (err) {
      return Promise.reject(err);
    }
    const inferredOverrides = this.resolveInferredParameterOverrides(model);
    const resolvedSrc = this.resolveModelSource(model);
    this.retainedModel = model;
    this.retainedSource = resolvedSrc;
    this.retainedParameterOverrides = inferredOverrides ? { ...inferredOverrides } : undefined;
    return this.prepareModel(model, requestOptions).then((modelId) =>
      this.simulateCached(modelId, inferredOverrides, options, requestOptions)
    );
  }

  public simulateWithSourceOverrides(
    bnglSource: string,
    parameterOverrides: Record<string, number> | undefined,
    options: SimulationOptions,
    requestOptions?: RequestOptions,
  ): Promise<Bng3SimulationResults> {
    let resolvedSolver: ReturnType<typeof resolveSupportedFiniteSolver>;
    try {
      resolvedSolver = resolveSupportedFiniteSolver(options?.solver, options?.sparse);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.runActions(bnglSource, {
      parameterOverrides,
      mode: 'one_phase',
      phaseOptions: {
        method: (options.method === 'default' || !options.method ? 'ode' : options.method) as FinitePhaseOptions['method'],
        solver: resolvedSolver,
        t_end: options.t_end ?? 100,
        n_steps: options.n_steps ?? 100,
        ...(options.rtol !== undefined ? { rtol: options.rtol } : {}),
        ...(options.atol !== undefined ? { atol: options.atol } : {}),
        ...(options.seed !== undefined ? { seed: options.seed } : {}),
      },
      includeSpeciesData: options.includeSpeciesData ?? false,
      includeExpandedNetwork: options.includeExpandedNetwork ?? false,
    }, requestOptions);
  }

  public runActions(
    source: string,
    options?: RunActionsOptions,
    requestOptions?: RequestOptions,
  ): Promise<Bng3SimulationResults> {
    try {
      assertSupportedSolver(options?.phaseOptions?.solver);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.postMessage<SimulationResultPayload>(
      'run_actions' as WorkerRequest['type'],
      { source, ...(options ?? {}) } as unknown as WorkerRequest['payload'],
      {
        ...requestOptions,
        description: requestOptions?.description ?? 'BNG3 authored actions',
      },
    ).then((payload) => materializeSimulationResult(payload) as Bng3SimulationResults);
  }

  public validate(
    source: string,
    sourceName?: string,
    requestOptions?: RequestOptions,
  ): Promise<SessionValidateResponse> {
    return this.postMessage<SessionValidateResponse>(
      'bng3_validate' as WorkerRequest['type'],
      { source, ...(sourceName ? { sourceName } : {}) } as unknown as WorkerRequest['payload'],
      {
        ...requestOptions,
        description: requestOptions?.description ?? 'Validate BNGL via BNG3',
      },
    );
  }

  public evalObservable(
    pattern: string,
    observableType: 'Molecules' | 'Species' = 'Molecules',
    overrides?: Record<string, number>,
    requestOptions?: RequestOptions,
    bnglSource?: string,
  ): Promise<SessionEvalObservableResponse> {
    const source = bnglSource ?? this.retainedSource;
    const modelId = this.lastCachedModelId;
    return this.postMessage<SessionEvalObservableResponse>(
      'bng3_eval_observable' as WorkerRequest['type'],
      {
        ...(source ? { source } : {}),
        ...(typeof modelId === 'number' ? { modelId } : {}),
        pattern,
        observableType,
        parameterOverrides: overrides ?? this.getParameterOverridesForSource(source),
      } as unknown as WorkerRequest['payload'],
      {
        ...requestOptions,
        description: requestOptions?.description ?? `Evaluate observable (${pattern})`,
      },
    );
  }

  public parameterScan(
    options: ParameterScanServiceOptions,
    requestOptions?: RequestOptions,
  ): Promise<Bng3ParameterScanResults> {
    try {
      assertSupportedSolver(options.phaseOptions?.solver);
    } catch (err) {
      return Promise.reject(err);
    }
    const source = options.bnglSource ?? this.retainedSource;
    const modelId = this.lastCachedModelId;
    return this.postMessage<Bng3ParameterScanResults>(
      'bng3_parameter_scan' as WorkerRequest['type'],
      {
        ...options,
        ...(source ? { source } : {}),
        ...(typeof modelId === 'number' ? { modelId } : {}),
      } as unknown as WorkerRequest['payload'],
      {
        ...requestOptions,
        description: requestOptions?.description ?? 'BNG3 Parameter Scan',
      },
    );
  }

  public exportText(
    format: SessionTextExportFormat,
    requestOptions?: RequestOptions & {
      outputFormat?: 'gml' | 'json';
      parameterOverrides?: Record<string, number>;
    },
    bnglSource?: string,
  ): Promise<{ format: SessionTextExportFormat; text: string }> {
    const source = bnglSource ?? this.retainedSource;
    const modelId = this.lastCachedModelId;
    const outputFormat = requestOptions?.outputFormat;
    const parameterOverrides = requestOptions?.parameterOverrides ?? this.getParameterOverridesForSource(source);
    return this.postMessage<{ format: SessionTextExportFormat; text: string }>(
      'bng3_export_text' as WorkerRequest['type'],
      {
        ...(source ? { source } : {}),
        ...(typeof modelId === 'number' ? { modelId } : {}),
        format,
        ...(outputFormat ? { outputFormat } : {}),
        ...(parameterOverrides ? { parameterOverrides } : {}),
      } as unknown as WorkerRequest['payload'],
      {
        ...requestOptions,
        description: requestOptions?.description ?? `BNG3 export (${format})`,
      },
    );
  }

  public interchangeExport(
    format: Bng3InterchangeExportFormat,
    options?: {
      bnglSource?: string;
      sourceName?: string;
      parameterOverrides?: Record<string, number>;
      speciesOverrides?: Record<string, number>;
      compartmentOverrides?: Record<string, number>;
      exportOptions?: Record<string, unknown>;
    },
    requestOptions?: RequestOptions,
  ): Promise<Bng3InterchangeExportResult> {
    const source = options?.bnglSource ?? this.retainedSource;
    const modelId = this.lastCachedModelId;
    return this.postMessage<Bng3InterchangeExportResult>(
      'bng3_interchange_export' as WorkerRequest['type'],
      {
        ...(source ? { source } : {}),
        ...(typeof modelId === 'number' ? { modelId } : {}),
        ...(options?.sourceName ? { sourceName: options.sourceName } : {}),
        format,
        parameterOverrides: options?.parameterOverrides ?? this.getParameterOverridesForSource(source),
        ...(options?.speciesOverrides ? { speciesOverrides: options.speciesOverrides } : {}),
        ...(options?.compartmentOverrides ? { compartmentOverrides: options.compartmentOverrides } : {}),
        ...(options?.exportOptions ? { options: options.exportOptions } : {}),
      } as unknown as WorkerRequest['payload'],
      {
        ...requestOptions,
        description: requestOptions?.description ?? `BNG3 interchange export (${format})`,
      },
    );
  }

  public analyze<TResult extends Record<string, unknown> = Record<string, unknown>>(
    analysis: Bng3AnalysisKind | string,
    options?: {
      bnglSource?: string;
      sourceName?: string;
      parameterOverrides?: Record<string, number>;
      speciesOverrides?: Record<string, number>;
      compartmentOverrides?: Record<string, number>;
      analysisOptions?: Record<string, unknown>;
    },
    requestOptions?: RequestOptions,
  ): Promise<Bng3AnalyzeResult<TResult>> {
    const source = options?.bnglSource ?? this.retainedSource;
    const modelId = this.lastCachedModelId;
    return this.postMessage<Bng3AnalyzeResult<TResult>>(
      'bng3_analyze' as WorkerRequest['type'],
      {
        analysis,
        ...(source ? { source } : {}),
        ...(typeof modelId === 'number' ? { modelId } : {}),
        ...(options?.sourceName ? { sourceName: options.sourceName } : {}),
        parameterOverrides: options?.parameterOverrides ?? this.getParameterOverridesForSource(source),
        ...(options?.speciesOverrides ? { speciesOverrides: options.speciesOverrides } : {}),
        ...(options?.compartmentOverrides ? { compartmentOverrides: options.compartmentOverrides } : {}),
        ...(options?.analysisOptions ? { options: options.analysisOptions } : {}),
      } as unknown as WorkerRequest['payload'],
      {
        ...requestOptions,
        description: requestOptions?.description ?? `BNG3 analyze (${analysis})`,
      },
    );
  }

  public atomize(
    sbmlCode: string,
    requestOptions?: RequestOptions & {
      atomize?: boolean;
      sourceName?: string;
      bng2Dialect?: boolean;
      allowLossy?: boolean;
      useId?: boolean;
      annotation?: boolean;
      tEnd?: number;
      nSteps?: number;
      actions?: string;
      replaceLocParams?: boolean;
    },
  ): Promise<import('../types').AtomizerResult & {
    code?: string;
    unsupportedPackages?: string[];
    nativeRouteHint?: string;
  }> {
    const payload: import('../types').AtomizeWorkerPayload = {
      sbmlXml: sbmlCode,
      atomize: requestOptions?.atomize ?? true,
      ...(requestOptions?.sourceName ? { sourceName: requestOptions.sourceName } : {}),
      ...(requestOptions?.bng2Dialect !== undefined ? { bng2Dialect: requestOptions.bng2Dialect } : {}),
      ...(requestOptions?.allowLossy !== undefined ? { allowLossy: requestOptions.allowLossy } : {}),
      ...(requestOptions?.useId !== undefined ? { useId: requestOptions.useId } : {}),
      ...(requestOptions?.annotation !== undefined ? { annotation: requestOptions.annotation } : {}),
      ...(requestOptions?.tEnd !== undefined ? { tEnd: requestOptions.tEnd } : {}),
      ...(requestOptions?.nSteps !== undefined ? { nSteps: requestOptions.nSteps } : {}),
      ...(requestOptions?.actions !== undefined ? { actions: requestOptions.actions } : {}),
      ...(requestOptions?.replaceLocParams !== undefined ? { replaceLocParams: requestOptions.replaceLocParams } : {}),
    };
    return this.postMessage<import('../types').AtomizerResult & {
      code?: string;
      unsupportedPackages?: string[];
      nativeRouteHint?: string;
    }>('atomize', payload, {
      ...requestOptions,
      description: requestOptions?.description ?? 'Atomize SBML',
    });
  }

  public generateNetwork(model: BNGLModel, options?: NetworkGeneratorOptions, requestOptions?: RequestOptions): Promise<BNGLModel> {
    const source = this.resolveModelSource(model);
    const payload = source !== undefined ? { model, options, source } : { model, options };
    return this.postMessage<BNGLModel>(
      'generate_network',
      payload as { model: BNGLModel; options?: NetworkGeneratorOptions },
      {
        ...requestOptions,
        description: requestOptions?.description ?? 'Network Generation'
      },
    );
  }

  public analyseNetwork(payload: NetworkAnalysisPayload, requestOptions?: RequestOptions): Promise<IgraphAnalysisResult> {
    return this.postMessage<IgraphAnalysisResult>('analyse_network', payload, {
      ...requestOptions,
      description: requestOptions?.description ?? `Network Analysis (${payload.graphType})`,
    });
  }

  /**
   * Cache a parsed/expanded model in the worker to avoid re-serializing/passing the full model
   * for each simulation run. Returns a numeric modelId that can be used with simulateCached.
   */
  public prepareModel(model: BNGLModel, requestOptions?: RequestOptions): Promise<number> {
    if (
      this.lastCachedModel === model
      && this.lastCachedModelRevision === model.cacheRevision
      && this.lastCachedModelPromise
    ) {
      return this.lastCachedModelPromise;
    }

    const previousPromise = this.lastCachedModelPromise;
    const previousId = this.lastCachedModelId;
    const cacheRequestId = ++this.modelCacheRequestId;
    this.lastCachedModel = model;
    this.lastCachedModelRevision = model.cacheRevision;

    const cachePromise = (async () => {
      let modelIdToRelease = previousId;
      if (previousPromise) {
        try {
          modelIdToRelease = await previousPromise;
        } catch {
          modelIdToRelease = undefined;
        }
      }

      if (typeof modelIdToRelease === 'number') {
        try {
          await this.postMessage<{ modelId: number }>(
            'release_model',
            { modelId: modelIdToRelease },
            { description: 'Release cached model' },
          );
        } catch (error) {
          console.warn('[BnglService] Failed to release previous cached model', modelIdToRelease, error);
        }
      }

      const source = this.resolveModelSource(model);
      const cachePayload = source !== undefined ? { model, source } : { model };
      const response = await this.postMessage<{ modelId: number }>(
        'cache_model',
        cachePayload as unknown as { model: BNGLModel },
        { ...requestOptions, description: 'Cache model' },
      );
      const modelId = response.modelId;
      if (this.modelCacheRequestId === cacheRequestId) {
        this.lastCachedModelId = modelId;
      }
      return modelId;
    })().catch((error) => {
      if (this.modelCacheRequestId === cacheRequestId) this.clearModelCache();
      throw error;
    });
    this.lastCachedModelPromise = cachePromise;
    return cachePromise;
  }

  /**
   * Simulate using a cached model id and optional parameter overrides. This sends only the modelId and overrides
   * to the worker (much smaller payload), so repeated runs are cheaper on the main thread.
   */
  public simulateCached(modelId: number, parameterOverrides: Record<string, number> | undefined, options: SimulationOptions, requestOptions?: RequestOptions): Promise<Bng3SimulationResults> {
    try {
      assertSupportedSolver(options?.solver);
    } catch (err) {
      return Promise.reject(err);
    }
    // A cached scan point is transient. Only simulate and explicit slider
    // updates own the overrides retained for analysis and export.
    return this.postMessage<SimulationResultPayload>('simulate', { modelId, parameterOverrides, options }, {
      ...requestOptions,
      description: requestOptions?.description ?? `Simulation (${options.method}) (cached)`,
    }).then((payload) => materializeSimulationResult(payload) as Bng3SimulationResults);
  }

  /** Re-run the last prepared source model with numeric parameter overrides (re-hydrates after worker restart). */
  public simulatePreparedWithOverrides(
    parameterOverrides: Record<string, number>,
    options: SimulationOptions,
    requestOptions?: RequestOptions,
    sourceModel?: BNGLModel,
  ): Promise<Bng3SimulationResults> {
    try {
      assertSupportedSolver(options?.solver);
    } catch (err) {
      return Promise.reject(err);
    }
    const prepared = this.resolvePreparedModel(sourceModel, requestOptions);
    if (!prepared) {
      return Promise.reject(new Error('No prepared model is available for parameter update'));
    }
    if (sourceModel) {
      const source = this.resolveModelSource(sourceModel);
      this.retainedModel = sourceModel;
      this.retainedSource = source;
    }
    this.retainedParameterOverrides = { ...parameterOverrides };
    return prepared.then((modelId) =>
      this.simulateCached(modelId, parameterOverrides, options, requestOptions),
    );
  }

  /** Fetch expanded topology only when a network view, flux view, or export needs it. */
  public async getPreparedNetwork(
    parameterOverrides?: Record<string, number>,
    requestOptions?: RequestOptions,
    sourceModel?: BNGLModel,
  ): Promise<BNGLModel> {
    const prepared = this.resolvePreparedModel(sourceModel, requestOptions);
    if (!prepared) throw new Error('No prepared model is available for network retrieval');
    const modelId = await prepared;
    return this.postMessage<BNGLModel>('get_prepared_network', { modelId, parameterOverrides }, {
      ...requestOptions,
      description: requestOptions?.description ?? 'Retrieve prepared network',
    });
  }

  private resolvePreparedModel(model?: BNGLModel, requestOptions?: RequestOptions): Promise<number> | undefined {
    // A parse can change the active model while the worker still has its predecessor.
    // Let prepareModel check both identity and revision before reusing a transfer.
    const target = model ?? this.retainedModel ?? this.lastCachedModel;
    return target ? this.prepareModel(target, requestOptions) : undefined;
  }

  /**
   * Release a previously cached model in the worker to free memory.
   */
  public releaseModel(modelId: number, requestOptions?: RequestOptions): Promise<{ modelId: number } | void> {
    if (this.lastCachedModelId === modelId) {
      this.clearModelCache();
    }
    return this.postMessage<{ modelId: number }>('release_model', { modelId }, { ...requestOptions, description: 'Release cached model' });
  }

  private clearModelCache(clearRetained = false) {
    this.modelCacheRequestId++;
    this.lastCachedModelId = undefined;
    this.lastCachedModel = undefined;
    this.lastCachedModelRevision = undefined;
    this.lastCachedModelPromise = undefined;
    if (clearRetained) {
      this.retainedModel = undefined;
      this.retainedSource = undefined;
      this.retainedParameterOverrides = undefined;
    }
  }

  /**
   * Register a progress listener for long-running worker tasks. Returns an unsubscribe function.
   */
  public onProgress(cb: (payload: any) => void): () => void {
    this.progressListeners.add(cb);
    return () => this.progressListeners.delete(cb);
  }

  /**
   * Register a warning listener for worker warnings. Returns an unsubscribe function.
   */
  public onWarning(cb: (payload: any) => void): () => void {
    this.warningListeners.add(cb);
    return () => this.warningListeners.delete(cb);
  }
}

export const bnglService = new BnglService();
