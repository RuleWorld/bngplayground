import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  BNG_HOST_ABI_VERSION,
  BNG_HOST_ERR_OK,
  assertValidWasmManifest,
  decodeFiringLogPairs,
  getBufferDescriptor,
  type ActionYield,
  type ActionYieldNfPhase,
  type AnalyzeRequest,
  type AnalyzeResponse,
  type Bng3AnalysisKind,
  type Bng3Diagnostic,
  type Bng3ExportArchiveFile,
  type Bng3FiringLogEntry,
  type Bng3HostError,
  type Bng3HostRequest,
  type Bng3HostResponseBase,
  type Bng3InterchangeExportFormat,
  type Bng3PhaseSummary,
  type Bng3Provenance,
  type Bng3TerminalState,
  type Bng3WasmFactory,
  type Bng3WasmManifest,
  type BngHostEmscriptenModule,
  type BngHostModuleKind,
  type BnglToExportRequest,
  type BnglToExportResponse,
  type FinitePhaseOptions,
  type HelloResponse,
  type NfRunRequest,
  type NfRunResponse,
  type SessionGenerateNetworkResponse,
  type SessionOpenResponse,
  type SessionParameterScanAxis,
  type SessionParameterScanRequest,
  type SessionParameterScanResponse,
  type SessionResumeRequest,
  type SessionRunActionsRequest,
  type SessionRunActionsResponse,
  type SessionTextExportFormat,
  type SessionValidateResponse,
} from '../../../services/bng3/HostContract.js';

export const RETIRED_LEGACY_SOLVERS = new Set([
  'rosenbrock23',
  'rk45',
  'webgpu_rk4',
]);

export class McpLegacySolverError extends Error {
  public readonly code = 'UNSUPPORTED_LEGACY_SOLVER';
  public readonly solver: string;

  constructor(solver: string) {
    super(
      `UNSUPPORTED_LEGACY_SOLVER: Solver "${solver}" has been retired and is no longer supported. ` +
      'Legacy solvers (rosenbrock23, rk45, webgpu_rk4) are never silently mapped to CVODE; ' +
      'select "auto", "cvode", "cvode_sparse", or "rk4".',
    );
    this.name = 'McpLegacySolverError';
    this.solver = solver;
  }
}

export function assertSupportedMcpSolver(solver?: string): void {
  if (!solver) return;
  const normalized = solver.trim().toLowerCase();
  if (RETIRED_LEGACY_SOLVERS.has(normalized)) {
    throw new McpLegacySolverError(solver.trim());
  }
}

export type Bng3DecodedBuffer = Float64Array | Uint32Array | Int32Array | string | Uint8Array;

export interface Bng3NodeCallResult<TResponse extends Bng3HostResponseBase = Bng3HostResponseBase> {
  response: TResponse;
  buffers: Map<string, Bng3DecodedBuffer>;
}

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

let cachedWasmDir: string | null = null;
let cachedManifestPromise: Promise<Bng3WasmManifest> | null = null;
const clientPromises = new Map<BngHostModuleKind, Promise<Bng3NodeHostClient>>();

export function resolveMcpWasmDir(): string {
  if (cachedWasmDir) return cachedWasmDir;
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth++) {
    const candidate = join(dir, 'wasm');
    if (existsSync(join(candidate, 'bng3-wasm-manifest.json'))) {
      cachedWasmDir = candidate;
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    'Unable to locate packages/mcp-server/wasm/bng3-wasm-manifest.json for offline BNG3 execution.',
  );
}

export async function loadPinnedMcpManifest(): Promise<Bng3WasmManifest> {
  if (!cachedManifestPromise) {
    cachedManifestPromise = (async () => {
      const wasmDir = resolveMcpWasmDir();
      const raw = await readFile(join(wasmDir, 'bng3-wasm-manifest.json'), 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      assertValidWasmManifest(parsed);
      return parsed;
    })();
  }
  return cachedManifestPromise;
}

export async function getBng3NodeProvenance(): Promise<{
  bng3_commit: string;
  abi_version: number;
}> {
  const manifest = await loadPinnedMcpManifest();
  return {
    bng3_commit: manifest.bng3_commit,
    abi_version: manifest.abi_version,
  };
}

function sha256HexSync(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function verifyNodeArtifactDigests(
  moduleKind: BngHostModuleKind,
  jsPath: string,
  wasmPath: string,
  manifest: Bng3WasmManifest,
): Promise<void> {
  const entry = manifest.modules[moduleKind];
  if (!entry) {
    throw new Error(`WASM_MANIFEST_MISMATCH: manifest missing module '${moduleKind}'`);
  }
  const [jsBytes, wasmBytes] = await Promise.all([readFile(jsPath), readFile(wasmPath)]);
  if (jsBytes.byteLength !== entry.js.bytes) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: ${moduleKind}.mjs length ${jsBytes.byteLength} !== expected ${entry.js.bytes}`,
    );
  }
  if (wasmBytes.byteLength !== entry.wasm.bytes) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: ${moduleKind}.wasm length ${wasmBytes.byteLength} !== expected ${entry.wasm.bytes}`,
    );
  }
  const jsHash = sha256HexSync(jsBytes);
  const wasmHash = sha256HexSync(wasmBytes);
  if (jsHash !== entry.js.sha256) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: ${moduleKind}.mjs sha256 ${jsHash} !== expected ${entry.js.sha256}`,
    );
  }
  if (wasmHash !== entry.wasm.sha256) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: ${moduleKind}.wasm sha256 ${wasmHash} !== expected ${entry.wasm.sha256}`,
    );
  }
}

function extractFactoryExport(moduleLike: unknown, moduleKind: BngHostModuleKind): Bng3WasmFactory {
  if (typeof moduleLike === 'function') return moduleLike as Bng3WasmFactory;
  if (moduleLike && typeof moduleLike === 'object') {
    const rec = moduleLike as Record<string, unknown>;
    const candidates = [
      rec.default,
      rec.createModule,
      rec[moduleKind],
      rec.Module,
      rec.default && typeof rec.default === 'object' ? (rec.default as Record<string, unknown>).default : undefined,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'function') return candidate as Bng3WasmFactory;
    }
  }
  throw new Error(`BNG3 module '${moduleKind}' did not export a callable Emscripten factory`);
}

export class Bng3NodeHostClient {
  private readonly mod: BngHostEmscriptenModule;
  private ctx: number;
  public readonly moduleKind: BngHostModuleKind;

  private constructor(mod: BngHostEmscriptenModule, ctx: number, moduleKind: BngHostModuleKind) {
    this.mod = mod;
    this.ctx = ctx;
    this.moduleKind = moduleKind;
  }

  static async create(
    moduleKind: BngHostModuleKind,
    factory: Bng3WasmFactory,
    wasmPath: string,
  ): Promise<Bng3NodeHostClient> {
    const mod = await factory({
      locateFile: (filePath: string) => (filePath.endsWith('.wasm') ? wasmPath : filePath),
      print: () => {},
      printErr: () => {},
    });
    if (!mod || typeof mod._bng_host_abi !== 'function' || typeof mod._bng_host_open !== 'function') {
      throw new Error(`Invalid BNG3 WASM module '${moduleKind}': missing bng_host_* exports`);
    }
    const abi = mod._bng_host_abi();
    if (abi !== BNG_HOST_ABI_VERSION) {
      throw new Error(
        `WASM_MANIFEST_MISMATCH: '${moduleKind}' reported ABI 0x${abi.toString(16)}, expected 0x${BNG_HOST_ABI_VERSION.toString(16)}`,
      );
    }
    const ctx = mod._bng_host_open();
    if (!ctx) {
      throw new Error(`bng_host_open failed for '${moduleKind}'`);
    }
    return new Bng3NodeHostClient(mod, ctx, moduleKind);
  }

  private copyBufferBytes(respHandle: number, bufferIndex: number): Uint8Array {
    const sizePtr = this.mod._bng_host_alloc(4);
    if (!sizePtr) throw new Error(`BNG3 WASM OOM querying buffer size (${this.moduleKind})`);
    try {
      const rc = this.mod._bng_host_buffer_size(this.ctx, respHandle, bufferIndex, sizePtr);
      if (rc !== BNG_HOST_ERR_OK) {
        throw new Error(`bng_host_buffer_size(${bufferIndex}) failed rc=${rc}`);
      }
      const size = this.mod.HEAPU32[sizePtr >>> 2];
      if (size === 0) return new Uint8Array(0);
      const dstPtr = this.mod._bng_host_alloc(size);
      if (!dstPtr) throw new Error(`BNG3 WASM OOM allocating ${size} bytes (${this.moduleKind})`);
      try {
        const crc = this.mod._bng_host_copy(this.ctx, respHandle, bufferIndex, 0, dstPtr, size);
        if (crc !== BNG_HOST_ERR_OK) {
          throw new Error(`bng_host_copy(${bufferIndex}) failed rc=${crc}`);
        }
        return new Uint8Array(this.mod.HEAPU8.slice(dstPtr, dstPtr + size));
      } finally {
        this.mod._bng_host_free(dstPtr);
      }
    } finally {
      this.mod._bng_host_free(sizePtr);
    }
  }

  public call<TResponse extends Bng3HostResponseBase = Bng3HostResponseBase>(
    req: Bng3HostRequest | Record<string, unknown>,
  ): Bng3NodeCallResult<TResponse> {
    if (!this.ctx) throw new Error(`Bng3NodeHostClient (${this.moduleKind}) is closed`);
    const payload = encoder.encode(JSON.stringify(req));
    const reqPtr = this.mod._bng_host_alloc(Math.max(1, payload.length));
    const respPtr = this.mod._bng_host_alloc(4);
    if (!reqPtr || !respPtr) {
      if (reqPtr) this.mod._bng_host_free(reqPtr);
      if (respPtr) this.mod._bng_host_free(respPtr);
      throw new Error(`BNG3 WASM OOM (${this.moduleKind})`);
    }
    let respHandle = 0;
    try {
      this.mod.HEAPU8.set(payload, reqPtr);
      const rc = this.mod._bng_host_call(this.ctx, reqPtr, payload.length, respPtr);
      if (rc !== BNG_HOST_ERR_OK) {
        throw new Error(`bng_host_call(${String((req as { op?: string }).op)}) failed rc=${rc}`);
      }
      respHandle = this.mod.HEAPU32[respPtr >>> 2];
    } finally {
      this.mod._bng_host_free(reqPtr);
      this.mod._bng_host_free(respPtr);
    }

    try {
      const response = JSON.parse(decoder.decode(this.copyBufferBytes(respHandle, 0))) as TResponse;
      const buffers = new Map<string, Bng3DecodedBuffer>();
      for (const desc of response.buffers ?? []) {
        if (desc.index === 0) continue;
        const bytes = this.copyBufferBytes(respHandle, desc.index);
        let decoded: Bng3DecodedBuffer = bytes;
        if (desc.dtype === 'utf8') {
          decoded = decoder.decode(bytes);
        } else if (desc.dtype === 'f64_le') {
          decoded = new Float64Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 8);
        } else if (desc.dtype === 'u32_le') {
          decoded = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
        } else if (desc.dtype === 'i32_le') {
          decoded = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
        }
        const key = desc.name || desc.role || `buffer_${desc.index}`;
        buffers.set(key, decoded);
        if (desc.role && desc.role !== key && !buffers.has(desc.role)) {
          buffers.set(desc.role, decoded);
        }
      }
      return { response, buffers };
    } finally {
      if (respHandle) this.mod._bng_host_release(this.ctx, respHandle);
    }
  }

  public releaseHandle(handle: number): void {
    if (this.ctx && handle) this.mod._bng_host_release(this.ctx, handle);
  }

  public close(): void {
    if (this.ctx) {
      this.mod._bng_host_close(this.ctx);
      this.ctx = 0;
    }
  }

  public hello(): HelloResponse {
    return this.call<HelloResponse>({ op: 'hello' }).response;
  }
}

export async function getBng3NodeClient(moduleKind: BngHostModuleKind): Promise<Bng3NodeHostClient> {
  let promise = clientPromises.get(moduleKind);
  if (!promise) {
    promise = (async () => {
      const manifest = await loadPinnedMcpManifest();
      const wasmDir = resolveMcpWasmDir();
      const jsPath = resolve(wasmDir, `${moduleKind}.mjs`);
      const wasmPath = resolve(wasmDir, `${moduleKind}.wasm`);
      await verifyNodeArtifactDigests(moduleKind, jsPath, wasmPath, manifest);

      const moduleLike = await import(pathToFileURL(jsPath).href);
      const factory = extractFactoryExport(moduleLike, moduleKind);
      const client = await Bng3NodeHostClient.create(moduleKind, factory, wasmPath);
      const hello = client.hello();
      if (hello.abi_version !== manifest.abi_version || hello.bng3_commit !== manifest.bng3_commit) {
        client.close();
        throw new Error(
          `WASM_MANIFEST_MISMATCH: '${moduleKind}' hello (${hello.bng3_commit}) !== manifest (${manifest.bng3_commit})`,
        );
      }
      return client;
    })().catch((err) => {
      clientPromises.delete(moduleKind);
      throw err;
    });
    clientPromises.set(moduleKind, promise);
  }
  return promise;
}

export function formatBng3Error(resp: Pick<Bng3HostResponseBase, 'error' | 'diagnostics' | 'status'>): string {
  if (resp.error?.message) {
    const prefix = resp.error.code ? `[${resp.error.code}] ` : '';
    return `${prefix}${resp.error.message}`;
  }
  const errDiag = resp.diagnostics?.find((d) => d.severity === 'error');
  if (errDiag?.message) return errDiag.message;
  return `BNG3 execution ${resp.status}`;
}

function buildRowsFromBuffers(
  headers: string[],
  timeArr: Float64Array | undefined,
  matrixArr: Float64Array | undefined,
  sampleCount: number,
  colCount: number,
): Array<Record<string, number>> {
  const rows: Array<Record<string, number>> = new Array(sampleCount);
  for (let r = 0; r < sampleCount; r++) {
    const row: Record<string, number> = { time: timeArr ? timeArr[r] : r };
    for (let c = 0; c < colCount; c++) {
      const name = headers[c] ?? `col_${c}`;
      row[name] = matrixArr ? matrixArr[c * sampleCount + r] : 0;
    }
    rows[r] = row;
  }
  return rows;
}

function buildTerminalStateMaps(resp: NfRunResponse): {
  finalObservables?: Record<string, number>;
  finalSpecies?: Record<string, number>;
} {
  const ts = resp.terminal_state;
  if (!ts) return {};
  const finalObservables: Record<string, number> = {};
  for (let i = 0; i < ts.observable_names.length; i++) {
    const k = ts.observable_names[i];
    if (k) finalObservables[k] = ts.observable_values[i];
  }
  const finalSpecies: Record<string, number> = {};
  for (let i = 0; i < ts.species_names.length; i++) {
    const k = ts.species_names[i];
    if (k) finalSpecies[k] = ts.species_concentrations[i];
  }
  return { finalObservables, finalSpecies };
}

export interface Bng3NodeSimOptions {
  method?: 'default' | 'ode' | 'ssa' | 'pla' | 'psa' | 'nf' | 'nfsim';
  solver?: string;
  t_start?: number;
  t_end?: number;
  n_steps?: number;
  atol?: number;
  rtol?: number;
  max_steps?: number;
  max_events?: number;
  seed?: number;
  sparse?: boolean;
  steady_state?: boolean;
  includeSpeciesData?: boolean;
  includeExpandedNetwork?: boolean;
  recordFirings?: boolean;
  maxFiringEvents?: number;
  parameterOverrides?: Record<string, number>;
  speciesOverrides?: Record<string, number>;
  maxSpecies?: number;
  maxReactions?: number;
  maxIterations?: number;
  maxAgg?: number;
  authoredActions?: boolean;
}

export interface Bng3NodeSimResult {
  headers: string[];
  data: Array<Record<string, number>>;
  dataBySuffix?: Record<string, Array<Record<string, number>>>;
  speciesHeaders?: string[];
  speciesData?: Array<Record<string, number>>;
  firingLog?: Array<{ time: number; reactionIndex: number; ruleIndex?: number }>;
  terminalState?: Bng3TerminalState;
  truncated?: boolean;
  truncationReason?: string | null;
  lastValidTime?: number | null;
  phasesExecuted?: number;
  phasesRequested?: number;
  provenance: Bng3Provenance;
  warnings: string[];
  diagnostics: Bng3Diagnostic[];
  reachedRequestedEnd: boolean;
}

const finiteSimSessionCache = new Map<string, { client: Bng3NodeHostClient; sessionHandle: number }>();

export async function bng3NodeSimulate(
  bnglSource: string,
  options: Bng3NodeSimOptions = {},
): Promise<Bng3NodeSimResult> {
  assertSupportedMcpSolver(options.solver);

  const methodRaw = (options.method ?? 'ode').toLowerCase();
  if (methodRaw === 'nf' || methodRaw === 'nfsim') {
    const nfClient = await getBng3NodeClient('bng3_nf');
    const req: NfRunRequest = {
      op: 'nf_run',
      bngl_source: bnglSource,
      source_name: 'mcp.bngl',
      engine: 'nfcore',
      t_end: options.t_end ?? 10,
      n_steps: options.n_steps ?? 100,
      ...(options.t_start !== undefined ? { t_start: options.t_start } : {}),
      ...(options.seed !== undefined ? { seed: options.seed } : {}),
      ...(options.max_events !== undefined ? { max_events: options.max_events } : {}),
      ...(options.max_steps !== undefined ? { max_sim_steps: options.max_steps } : {}),
      ...(options.parameterOverrides ? { parameter_overrides: options.parameterOverrides } : {}),
      ...(options.speciesOverrides ? { species_overrides: options.speciesOverrides } : {}),
    };
    const { response, buffers } = nfClient.call<NfRunResponse>(req);
    if (!response.ok || response.status === 'failed' || response.status === 'unsupported') {
      throw new Error(formatBng3Error(response));
    }
    const obsHeaders = response.observable_names ?? [];
    const headers = ['time', ...obsHeaders.filter((h) => h !== 'time')];
    const sampleCount = response.sample_count ?? 0;
    const obsCount = response.observable_count ?? obsHeaders.length;
    const timeBuf = buffers.get('time') as Float64Array | undefined;
    const obsBuf = buffers.get('observables') as Float64Array | undefined;
    const data = buildRowsFromBuffers(obsHeaders, timeBuf, obsBuf, sampleCount, obsCount);

    let speciesHeaders: string[] | undefined;
    let speciesData: Array<Record<string, number>> | undefined;
    if (options.includeSpeciesData && response.species_names && buffers.has('species')) {
      speciesHeaders = response.species_names;
      speciesData = buildRowsFromBuffers(
        speciesHeaders,
        timeBuf,
        buffers.get('species') as Float64Array | undefined,
        sampleCount,
        speciesHeaders.length,
      );
    }

    return {
      headers,
      data,
      speciesHeaders,
      speciesData,
      terminalState: response.terminal_state,
      truncated: Boolean(response.provenance.truncated),
      truncationReason: response.provenance.truncation_reason ?? null,
      lastValidTime: response.provenance.last_valid_time ?? response.final_time ?? null,
      phasesExecuted: response.provenance.phases_executed ?? 1,
      phasesRequested: response.provenance.phases_requested ?? 1,
      provenance: response.provenance,
      warnings: response.warnings ?? [],
      diagnostics: response.diagnostics ?? [],
      reachedRequestedEnd: Boolean(response.reached_requested_end ?? !response.provenance.truncated),
    };
  }

  const client = await getBng3NodeClient('bng3_finite');
  const canReuseSession =
    !options.authoredActions &&
    !options.speciesOverrides &&
    options.maxSpecies === undefined &&
    options.maxReactions === undefined &&
    options.maxIterations === undefined &&
    options.maxAgg === undefined;

  let sessionHandle = 0;
  let ownsHandle = true;

  if (canReuseSession) {
    const cached = finiteSimSessionCache.get(bnglSource);
    if (cached && cached.client === client) {
      finiteSimSessionCache.delete(bnglSource);
      finiteSimSessionCache.set(bnglSource, cached);
      const updResp = client.call<Bng3HostResponseBase>({
        op: 'session_update',
        session_handle: cached.sessionHandle,
        actions: [
          { op: 'resetParameters', label: '__mcp_base' },
          { op: 'resetConcentrations', label: '__mcp_base' },
        ],
        ...(options.parameterOverrides ? { parameter_overrides: options.parameterOverrides } : {}),
      }).response;
      if (updResp.ok) {
        sessionHandle = cached.sessionHandle;
        ownsHandle = false;
      } else {
        finiteSimSessionCache.delete(bnglSource);
        try { client.releaseHandle(cached.sessionHandle); } catch { /* ignore */ }
      }
    }
  }

  if (!sessionHandle) {
    const openResp = client.call<SessionOpenResponse>({
      op: 'session_open',
      bngl_source: bnglSource,
      source_name: 'mcp.bngl',
      ...(canReuseSession ? {} : (options.parameterOverrides ? { parameter_overrides: options.parameterOverrides } : {})),
      ...(options.speciesOverrides ? { species_overrides: options.speciesOverrides } : {}),
    }).response;
    if (!openResp.ok || !openResp.session_handle) {
      throw new Error(formatBng3Error(openResp));
    }
    sessionHandle = openResp.session_handle;

    if (canReuseSession) {
      const saveParamResp = client.call<Bng3HostResponseBase>({
        op: 'session_update',
        session_handle: sessionHandle,
        actions: [{ op: 'saveParameters', label: '__mcp_base' }],
      }).response;
      const netResp = saveParamResp.ok
        ? client.call<SessionGenerateNetworkResponse>({
            op: 'session_generate_network',
            session_handle: sessionHandle,
          }).response
        : null;
      const saveConcResp = netResp && netResp.ok && netResp.status !== 'limit'
        ? client.call<Bng3HostResponseBase>({
            op: 'session_update',
            session_handle: sessionHandle,
            actions: [
              { op: 'saveConcentrations', label: '__mcp_base' },
            ],
            ...(options.parameterOverrides ? { parameter_overrides: options.parameterOverrides } : {}),
          }).response
        : null;
      if (saveConcResp?.ok) {
        if (finiteSimSessionCache.size >= 8) {
          const oldest = finiteSimSessionCache.keys().next().value;
          if (oldest !== undefined) {
            const evicted = finiteSimSessionCache.get(oldest);
            finiteSimSessionCache.delete(oldest);
            if (evicted) {
              try { evicted.client.releaseHandle(evicted.sessionHandle); } catch { /* ignore */ }
            }
          }
        }
        finiteSimSessionCache.set(bnglSource, { client, sessionHandle });
        ownsHandle = false;
      } else if (options.parameterOverrides) {
        client.call({
          op: 'session_update',
          session_handle: sessionHandle,
          parameter_overrides: options.parameterOverrides,
        });
      }
    }
  }

  try {
    const solverMap = (s?: string): FinitePhaseOptions['solver'] => {
      if (!s) return undefined;
      const lower = s.trim().toLowerCase();
      if (lower === 'cvode_auto' || lower === 'cvode_jac') return 'cvode';
      if (lower === 'auto' || lower === 'cvode' || lower === 'cvode_sparse' || lower === 'rk4' || lower === 'euler') {
        return lower;
      }
      return undefined;
    };

    const phaseOptions: FinitePhaseOptions | undefined = options.authoredActions
      ? undefined
      : {
          method: (methodRaw === 'ssa' || methodRaw === 'pla' || methodRaw === 'psa' || methodRaw === 'ode')
            ? methodRaw
            : 'ode',
          ...(options.solver ? { solver: solverMap(options.solver) } : {}),
          ...(options.t_start !== undefined ? { t_start: options.t_start } : {}),
          t_end: options.t_end ?? 10,
          n_steps: options.n_steps ?? 100,
          ...(options.atol !== undefined ? { atol: options.atol } : {}),
          ...(options.rtol !== undefined ? { rtol: options.rtol } : {}),
          ...(options.sparse !== undefined ? { sparse: options.sparse } : {}),
          ...(options.seed !== undefined ? { seed: options.seed } : {}),
          ...(options.max_steps !== undefined ? { max_num_steps: options.max_steps } : {}),
          ...(options.steady_state !== undefined ? { steady_state: options.steady_state } : {}),
        };

    const runReq: SessionRunActionsRequest = {
      op: 'session_run_actions',
      session_handle: sessionHandle,
      mode: options.authoredActions ? 'authored' : 'one_phase',
      ...(phaseOptions ? { phase_options: phaseOptions } : {}),
      include_species_data: options.includeSpeciesData ?? false,
      include_expanded_network: options.includeExpandedNetwork ?? false,
      ...(options.recordFirings !== undefined ? { record_firings: options.recordFirings } : {}),
      ...(options.maxFiringEvents !== undefined ? { max_firing_events: options.maxFiringEvents } : {}),
      ...(options.max_events !== undefined ? { max_events: options.max_events } : {}),
      ...(options.max_steps !== undefined ? { max_sim_steps: options.max_steps } : {}),
      ...(options.maxSpecies !== undefined ? { max_species: options.maxSpecies } : {}),
      ...(options.maxReactions !== undefined ? { max_reactions: options.maxReactions } : {}),
      ...(options.maxIterations !== undefined ? { max_iterations: options.maxIterations } : {}),
      ...(options.maxAgg !== undefined ? { max_agg: options.maxAgg } : {}),
    };

    let { response, buffers } = client.call<SessionRunActionsResponse>(runReq);

    let yieldIterations = 0;
    while (response.status === 'yield' && response.yield) {
      yieldIterations++;
      if (yieldIterations > 64) {
        throw new Error('Exceeded maximum YIELD_NF_PHASE handoff cycles');
      }
      const y: ActionYield = response.yield;
      if (y.status === 'YIELD_INTERCHANGE_OP') {
        const interClient = await getBng3NodeClient('bng3_interchange');
        const exportRes = interClient.call<BnglToExportResponse>({
          op: 'bngl_to_export',
          bngl_source: y.bngl_source,
          source_name: 'mcp.bngl',
          format: y.format as Bng3InterchangeExportFormat,
          ...(y.parameter_overrides ? { parameter_overrides: y.parameter_overrides } : {}),
          ...(y.species_overrides ? { species_overrides: y.species_overrides } : {}),
          ...(y.options ? { options: y.options } : {}),
        }).response;
        if (!exportRes.ok || exportRes.status === 'failed' || exportRes.status === 'unsupported') {
          throw new Error(formatBng3Error(exportRes));
        }
        ({ response, buffers } = client.call<SessionRunActionsResponse>({
          op: 'session_resume',
          session_handle: sessionHandle,
          yield_id: y.yield_id,
          ok: true,
          completed: true,
          truncated: false,
          truncation_reason: null,
        }));
        continue;
      }
      if (y.status !== 'YIELD_NF_PHASE') {
        break;
      }
      const nfYield: ActionYieldNfPhase = y;
      const nfClient = await getBng3NodeClient('bng3_nf');
      const nfResult = nfClient.call<NfRunResponse>({
        op: 'nf_run',
        bngl_source: nfYield.bngl_source,
        source_name: 'mcp.bngl',
        engine: nfYield.phase_options.engine ?? 'nfcore',
        parameter_overrides: nfYield.parameter_overrides,
        species_overrides: nfYield.species_overrides,
        ...(nfYield.compartment_overrides ? { compartment_overrides: nfYield.compartment_overrides } : {}),
        t_start: nfYield.phase_options.t_start,
        t_end: nfYield.phase_options.t_end,
        n_steps: nfYield.phase_options.n_steps,
        ...(nfYield.phase_options.seed !== undefined ? { seed: nfYield.phase_options.seed } : {}),
        ...(nfYield.phase_options.utl !== undefined ? { utl: nfYield.phase_options.utl } : {}),
        ...(nfYield.phase_options.gml !== undefined ? { gml: nfYield.phase_options.gml } : {}),
        ...(nfYield.phase_options.cb !== undefined ? { cb: nfYield.phase_options.cb } : {}),
        ...(nfYield.phase_options.equil !== undefined ? { equil: nfYield.phase_options.equil } : {}),
        ...(nfYield.phase_options.max_events !== undefined ? { max_events: nfYield.phase_options.max_events } : {}),
        ...(nfYield.phase_options.max_sim_steps !== undefined ? { max_sim_steps: nfYield.phase_options.max_sim_steps } : {}),
        ...(nfYield.phase_options.continue !== undefined ? { continue: nfYield.phase_options.continue } : {}),
      });
      const nfResp = nfResult.response;
      if (!nfResp.ok) {
        throw new Error(formatBng3Error(nfResp));
      }
      const nfTruncated = Boolean(nfResp.provenance?.truncated);
      const { finalObservables, finalSpecies } = buildTerminalStateMaps(nfResp);
      const resumeReq: SessionResumeRequest = {
        op: 'session_resume',
        session_handle: sessionHandle,
        yield_id: nfYield.yield_id,
        ok: true,
        completed: !nfTruncated,
        truncated: nfTruncated,
        truncation_reason: nfTruncated ? (nfResp.provenance?.truncation_reason ?? null) : null,
        last_valid_time: nfResp.provenance?.last_valid_time ?? nfResp.final_time ?? null,
        final_observables: finalObservables,
        final_species: finalSpecies,
      };
      ({ response, buffers } = client.call<SessionRunActionsResponse>(resumeReq));
      if (nfTruncated) break;
    }

    if (!response.ok || response.status === 'failed' || response.status === 'unsupported') {
      throw new Error(formatBng3Error(response));
    }

    const obsHeaders = response.observable_names ?? [];
    const headers = ['time', ...obsHeaders.filter((h) => h !== 'time')];
    const sampleCount = response.sample_count ?? 0;
    const obsCount = response.observable_count ?? obsHeaders.length;
    const timeBuf = buffers.get('time') as Float64Array | undefined;
    const obsBuf = buffers.get('observables') as Float64Array | undefined;
    const data = buildRowsFromBuffers(obsHeaders, timeBuf, obsBuf, sampleCount, obsCount);

    let dataBySuffix: Record<string, Array<Record<string, number>>> | undefined;
    if (response.phases && response.phases.length > 0) {
      const grouped: Record<string, Array<Record<string, number>>> = {};
      let hasNamedSuffix = false;
      for (const phase of response.phases) {
        const suffix = phase.suffix ?? '';
        if (suffix) hasNamedSuffix = true;
        const key = suffix || 'default';
        const slice = data.slice(phase.row_start, phase.row_start + phase.row_count);
        grouped[key] = grouped[key] ? grouped[key].concat(slice) : slice;
      }
      if (hasNamedSuffix) {
        dataBySuffix = grouped;
      }
    }

    let speciesHeaders: string[] | undefined;
    let speciesData: Array<Record<string, number>> | undefined;
    if (options.includeSpeciesData && response.species_names && buffers.has('species')) {
      speciesHeaders = response.species_names;
      speciesData = buildRowsFromBuffers(
        speciesHeaders,
        timeBuf,
        buffers.get('species') as Float64Array | undefined,
        sampleCount,
        speciesHeaders.length,
      );
    }

    let firingLog: Array<{ time: number; reactionIndex: number; ruleIndex?: number }> | undefined;
    const firingDesc = getBufferDescriptor(response, 'firing_log');
    const firingBuf = buffers.get('firing_log');
    if (firingDesc && firingBuf instanceof Uint8Array) {
      firingLog = decodeFiringLogPairs(firingBuf, firingDesc.rows).map((entry: Bng3FiringLogEntry) => ({
        time: entry.time,
        reactionIndex: entry.reaction_index,
        ...(entry.rule_index !== undefined ? { ruleIndex: entry.rule_index } : {}),
      }));
    }

    return {
      headers,
      data,
      dataBySuffix,
      speciesHeaders,
      speciesData,
      firingLog,
      terminalState: response.terminal_state,
      truncated: Boolean(response.provenance.truncated),
      truncationReason: response.provenance.truncation_reason ?? null,
      lastValidTime: response.provenance.last_valid_time ?? response.final_time ?? null,
      phasesExecuted: response.provenance.phases_executed ?? response.phases?.length ?? 1,
      phasesRequested: response.provenance.phases_requested ?? response.phases?.length ?? 1,
      provenance: response.provenance,
      warnings: response.warnings ?? [],
      diagnostics: response.diagnostics ?? [],
      reachedRequestedEnd: Boolean(response.reached_requested_end ?? !response.provenance.truncated),
    };
  } catch (err) {
    if (!ownsHandle) {
      finiteSimSessionCache.delete(bnglSource);
      ownsHandle = true;
    }
    throw err;
  } finally {
    if (ownsHandle) {
      client.releaseHandle(sessionHandle);
    }
  }
}

export async function bng3NodeParameterScan(
  bnglSource: string,
  params: {
    parameter: string;
    start: number;
    end: number;
    steps: number;
    logarithmic?: boolean;
    parameter2?: string;
    start2?: number;
    end2?: number;
    steps2?: number;
    logarithmic2?: boolean;
    method?: 'ode' | 'ssa' | 'pla' | 'psa' | 'default';
    solver?: string;
    t_end?: number;
    n_steps?: number;
    steadyState?: boolean;
    values?: number[];
    resetState?: boolean;
    observableNames?: string[];
  },
): Promise<{
  mode: '1d' | '2d';
  xValues: number[];
  yValues?: number[];
  parameter: string;
  parameter2?: string;
  observables: Record<string, number[] | number[][]>;
  provenance: Bng3Provenance;
}> {
  assertSupportedMcpSolver(params.solver);

  const buildAxis = (name: string, start: number, end: number, steps: number, log?: boolean): SessionParameterScanAxis => {
    const count = Math.max(2, steps);
    const values: number[] = [];
    for (let i = 0; i < count; i++) {
      const frac = i / (count - 1);
      if (log && start > 0 && end > 0) {
        values.push(start * Math.pow(end / start, frac));
      } else {
        values.push(start + (end - start) * frac);
      }
    }
    return { name, values };
  };

  const axis1: SessionParameterScanAxis = params.values && params.values.length > 0
    ? { name: params.parameter, values: params.values }
    : buildAxis(params.parameter, params.start, params.end, params.steps, params.logarithmic);
  const axes: SessionParameterScanAxis[] = [axis1];
  let axis2: SessionParameterScanAxis | undefined;
  if (params.parameter2 !== undefined && params.start2 !== undefined && params.end2 !== undefined && params.steps2 !== undefined) {
    axis2 = buildAxis(params.parameter2, params.start2, params.end2, params.steps2, params.logarithmic2);
    axes.push(axis2);
  }

  const client = await getBng3NodeClient('bng3_finite');
  const openResp = client.call<SessionOpenResponse>({
    op: 'session_open',
    bngl_source: bnglSource,
    source_name: 'mcp_scan.bngl',
  }).response;
  if (!openResp.ok || !openResp.session_handle) {
    throw new Error(formatBng3Error(openResp));
  }
  const sessionHandle = openResp.session_handle;

  const mapScanSolver = (s?: string): FinitePhaseOptions['solver'] | undefined => {
    if (!s) return undefined;
    const lower = s.trim().toLowerCase();
    if (lower === 'cvode_auto' || lower === 'cvode_jac') return 'cvode';
    if (lower === 'cvode_sparse' || lower === 'cvode_spgmr') return 'cvode_sparse';
    if (lower === 'auto' || lower === 'cvode' || lower === 'rk4' || lower === 'euler') {
      return lower;
    }
    throw new Error(`Unsupported solver '${s}' for parameter_scan`);
  };

  try {
    const mappedSolver = mapScanSolver(params.solver);
    const req: SessionParameterScanRequest = {
      op: 'session_parameter_scan',
      session_handle: sessionHandle,
      parameters: axes,
      mode: 'one_phase',
      phase_options: {
        method: params.method ?? 'ode',
        ...(mappedSolver ? { solver: mappedSolver } : {}),
        t_end: params.t_end ?? 100,
        n_steps: params.n_steps ?? 50,
      },
      reset_state: params.resetState ?? true,
      ...(params.observableNames ? { observable_names: params.observableNames } : {}),
      ...(params.steadyState !== undefined ? { steady_state: params.steadyState } : {}),
    };
    const { response, buffers } = client.call<SessionParameterScanResponse>(req);
    if (!response.ok || response.status === 'failed' || response.status === 'unsupported') {
      throw new Error(formatBng3Error(response));
    }

    const obsNames = response.observable_names ?? [];
    const pointCount = response.point_count;
    const obsBuf = buffers.get('observables') as Float64Array | undefined;
    const observables: Record<string, number[] | number[][]> = {};

    if (response.dimensions === 2 && axis2) {
      const nx = axis1.values.length;
      const ny = axis2.values.length;
      for (let o = 0; o < obsNames.length; o++) {
        // grid[yi][xi] where yValues = parameter2, xValues = parameter1
        const grid: number[][] = Array.from({ length: ny }, () => new Array<number>(nx).fill(0));
        for (let ix = 0; ix < nx; ix++) {
          for (let iy = 0; iy < ny; iy++) {
            const ptIdx = ix * ny + iy;
            grid[iy][ix] = obsBuf ? obsBuf[o * pointCount + ptIdx] : 0;
          }
        }
        observables[obsNames[o]] = grid;
      }
      return {
        mode: '2d',
        xValues: axis1.values,
        yValues: axis2.values,
        parameter: params.parameter,
        parameter2: params.parameter2,
        observables,
        provenance: response.provenance,
      };
    }

    for (let o = 0; o < obsNames.length; o++) {
      const series: number[] = [];
      for (let i = 0; i < pointCount; i++) {
        series.push(obsBuf ? obsBuf[o * pointCount + i] : 0);
      }
      observables[obsNames[o]] = series;
    }

    return {
      mode: '1d',
      xValues: axis1.values,
      parameter: params.parameter,
      observables,
      provenance: response.provenance,
    };
  } finally {
    client.releaseHandle(sessionHandle);
  }
}

export async function bng3NodeGenerateNetwork(
  bnglSource: string,
  options?: {
    maxSpecies?: number;
    maxReactions?: number;
    maxIterations?: number;
    maxAgg?: number;
  },
): Promise<{
  speciesCount: number;
  reactionCount: number;
  speciesNames: string[];
  netText: string;
  provenance: Bng3Provenance;
}> {
  const client = await getBng3NodeClient('bng3_finite');
  const openResp = client.call<SessionOpenResponse>({
    op: 'session_open',
    bngl_source: bnglSource,
    source_name: 'mcp.bngl',
  }).response;
  if (!openResp.ok || !openResp.session_handle) {
    throw new Error(formatBng3Error(openResp));
  }
  const sessionHandle = openResp.session_handle;
  try {
    const netResp = client.call<SessionGenerateNetworkResponse>({
      op: 'session_generate_network',
      session_handle: sessionHandle,
      ...(options?.maxSpecies !== undefined ? { max_species: options.maxSpecies } : {}),
      ...(options?.maxReactions !== undefined ? { max_reactions: options.maxReactions } : {}),
      ...(options?.maxIterations !== undefined ? { max_iterations: options.maxIterations } : {}),
      ...(options?.maxAgg !== undefined ? { max_agg: options.maxAgg } : {}),
    }).response;
    if (!netResp.ok) {
      throw new Error(formatBng3Error(netResp));
    }
    if (netResp.status === 'limit' || netResp.provenance?.truncated) {
      throw new Error(
        `Network generation limit exceeded (${netResp.provenance?.truncation_reason ?? 'limit'}): ` +
        `generated ${netResp.species_count} species and ${netResp.reaction_count} reactions.`,
      );
    }
    const { response: exportResp, buffers } = client.call<{
      ok: boolean;
      status: any;
      text?: string;
      buffers: any[];
      error?: Bng3HostError;
      diagnostics: any[];
      provenance: Bng3Provenance;
      op: string;
      abi_version: number;
      warnings: any[];
    }>({
      op: 'session_export_text',
      session_handle: sessionHandle,
      format: 'net',
    });
    if (!exportResp.ok) {
      throw new Error(formatBng3Error(exportResp));
    }
    let netText = exportResp.text ?? '';
    if (!netText) {
      const txt = buffers.get('text');
      if (typeof txt === 'string') netText = txt;
      else {
        for (const buf of buffers.values()) {
          if (typeof buf === 'string') {
            netText = buf;
            break;
          }
        }
      }
    }
    return {
      speciesCount: netResp.species_count,
      reactionCount: netResp.reaction_count,
      speciesNames: netResp.species_names ?? [],
      netText,
      provenance: netResp.provenance,
    };
  } finally {
    client.releaseHandle(sessionHandle);
  }
}

export async function bng3NodeExportText(
  bnglSource: string,
  format: SessionTextExportFormat,
  options?: { outputFormat?: 'gml' | 'json'; generateNetwork?: boolean; maxSpecies?: number; maxReactions?: number; maxIterations?: number },
): Promise<string> {
  const client = await getBng3NodeClient('bng3_finite');
  const openResp = client.call<SessionOpenResponse>({
    op: 'session_open',
    bngl_source: bnglSource,
    source_name: 'mcp.bngl',
  }).response;
  if (!openResp.ok || !openResp.session_handle) {
    throw new Error(formatBng3Error(openResp));
  }
  const sessionHandle = openResp.session_handle;

  try {
    const needsNet =
      options?.generateNetwork ??
      (format === 'net' || format === 'rinf' || format === 'reaction_network' || format === 'process');
    if (needsNet) {
      const netResp = client.call<SessionGenerateNetworkResponse>({
        op: 'session_generate_network',
        session_handle: sessionHandle,
        ...(options?.maxSpecies !== undefined ? { max_species: options.maxSpecies } : {}),
        ...(options?.maxReactions !== undefined ? { max_reactions: options.maxReactions } : {}),
        ...(options?.maxIterations !== undefined ? { max_iterations: options.maxIterations } : {}),
      }).response;
      if (!netResp.ok) {
        throw new Error(formatBng3Error(netResp));
      }
    }
    const { response, buffers } = client.call<{ ok: boolean; status: any; text?: string; buffers: any[]; error?: Bng3HostError; diagnostics: any[]; provenance: any; op: string; abi_version: number; warnings: any[] }>({
      op: 'session_export_text',
      session_handle: sessionHandle,
      format,
      ...(options?.outputFormat ? { output_format: options.outputFormat } : {}),
    });
    if (!response.ok) {
      throw new Error(formatBng3Error(response));
    }
    const txt = buffers.get('text');
    if (typeof txt === 'string') return txt;
    for (const buf of buffers.values()) {
      if (typeof buf === 'string') return buf;
    }
    return response.text ?? '';
  } finally {
    client.releaseHandle(sessionHandle);
  }
}

export async function bng3NodeOpenSession(bnglSource: string): Promise<SessionOpenResponse> {
  const client = await getBng3NodeClient('bng3_finite');
  const openResp = client.call<SessionOpenResponse>({
    op: 'session_open',
    bngl_source: bnglSource,
    source_name: 'mcp.bngl',
  }).response;
  if (openResp.session_handle) {
    client.releaseHandle(openResp.session_handle);
  }
  return openResp;
}

export async function bng3NodeValidate(bnglSource: string): Promise<SessionValidateResponse> {
  const client = await getBng3NodeClient('bng3_finite');
  const openResp = client.call<SessionOpenResponse>({
    op: 'session_open',
    bngl_source: bnglSource,
    source_name: 'mcp.bngl',
  }).response;
  if (!openResp.ok || !openResp.session_handle) {
    throw new Error(formatBng3Error(openResp));
  }
  try {
    return client.call<SessionValidateResponse>({
      op: 'session_validate',
      session_handle: openResp.session_handle,
    }).response;
  } finally {
    client.releaseHandle(openResp.session_handle);
  }
}

export async function bng3NodeInterchangeExport(
  bnglSource: string,
  format: Bng3InterchangeExportFormat,
  options?: Record<string, unknown>,
): Promise<{
  text: string;
  files: Bng3ExportArchiveFile[];
  archive?: Uint8Array;
  provenance: Bng3Provenance;
}> {
  const client = await getBng3NodeClient('bng3_interchange');
  const req: BnglToExportRequest = {
    op: 'bngl_to_export',
    bngl_source: bnglSource,
    source_name: 'model.bngl',
    format,
    ...(options ? { options } : {}),
  };
  const { response, buffers } = client.call<BnglToExportResponse>(req);
  if (!response.ok || response.status === 'failed' || response.status === 'unsupported') {
    throw new Error(formatBng3Error(response));
  }
  let text = response.text ?? '';
  if (!text) {
    for (const buf of buffers.values()) {
      if (typeof buf === 'string') {
        text = buf;
        break;
      }
    }
  }
  const files = response.files ?? [];
  let archive: Uint8Array | undefined;
  if (format === 'omex' && files.length > 0) {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    for (const f of files) {
      zip.file(f.path, f.content);
    }
    archive = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  }
  return { text, files, archive, provenance: response.provenance };
}

export async function bng3NodeAnalyze<TResult extends Record<string, unknown> = Record<string, unknown>>(
  analysis: Bng3AnalysisKind | string,
  bnglSource?: string,
  options?: Record<string, unknown>,
): Promise<TResult> {
  const client = await getBng3NodeClient('bng3_interchange');
  const req: AnalyzeRequest = {
    op: 'analyze',
    analysis,
    ...(bnglSource !== undefined ? { bngl_source: bnglSource } : {}),
    source_name: 'model.bngl',
    ...(options ? { options } : {}),
  };
  const { response, buffers } = client.call<AnalyzeResponse<TResult>>(req);
  if (!response.ok || response.status === 'failed' || response.status === 'unsupported') {
    throw new Error(formatBng3Error(response));
  }
  if (response.result) return response.result;
  const raw = buffers.get('result');
  if (typeof raw === 'string' && raw.trim()) {
    return JSON.parse(raw) as TResult;
  }
  throw new Error(`BNG3 analyze('${analysis}') returned empty result`);
}
