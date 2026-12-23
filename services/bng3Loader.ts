/**
 * services/bng3Loader.ts — Lazy loader, Host C ABI v1 client, manifest verifier,
 * and result mapper for upstream RuleWorld/BNG3 WebAssembly modules
 * (`bng3_finite`, `bng3_nf`, `bng3_interchange`).
 *
 * Enforces strict runtime manifest verification (bng3_commit, abi_version, and
 * WebCrypto SHA-256 of fetched .mjs/.wasm artifacts) with zero legacy TS/SSA fallbacks.
 */

import pinnedManifestJson from '../src/config/bng3-wasm-manifest.json';
import type { ReactionFiringEvent, SimulationResults } from '../types';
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
  type Bng3BufferDescriptor,
  type Bng3Diagnostic,
  type Bng3ExportArchiveFile,
  type Bng3HostError,
  type Bng3HostRequest,
  type Bng3HostResponseBase,
  type Bng3InterchangeExportFormat,
  type Bng3PhaseSummary,
  type Bng3Provenance,
  type Bng3TerminalState,
  type Bng3TruncationReason,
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
  type SbmlToBnglOptions,
  type SbmlToBnglRequest,
  type SbmlToBnglResponse,
  type SessionEvalObservableRequest,
  type SessionEvalObservableResponse,
  type SessionExportTextRequest,
  type SessionExportTextResponse,
  type SessionGenerateNetworkRequest,
  type SessionGenerateNetworkResponse,
  type SessionOpenRequest,
  type SessionOpenResponse,
  type SessionParameterScanAxis,
  type SessionParameterScanRequest,
  type SessionParameterScanResponse,
  type SessionResumeRequest,
  type SessionRunActionsRequest,
  type SessionRunActionsResponse,
  type SessionTextExportFormat,
  type SessionUpdateAction,
  type SessionUpdateRequest,
  type SessionUpdateResponse,
  type SessionValidateRequest,
  type SessionValidateResponse,
} from './bng3/HostContract';

export * from './bng3/HostContract';

export interface Bng3SimulationResults extends SimulationResults {
  provenance?: Bng3Provenance;
  truncated?: boolean;
  truncationReason?: Bng3TruncationReason | null;
  lastValidTime?: number | null;
  phasesExecuted?: number;
  phasesRequested?: number;
  terminalState?: Bng3TerminalState;
  phases?: Bng3PhaseSummary[];
  warnings?: string[];
  diagnostics?: Bng3Diagnostic[];
  reactionLabels?: string[];
}

export interface Bng3ParameterScanPoint {
  parameters: Record<string, number>;
  observables: Record<string, number>;
  statusCode: number;
}

export interface Bng3ParameterScanResults {
  dimensions: 1 | 2;
  scanParameters: SessionParameterScanAxis[];
  observableNames: string[];
  pointCount: number;
  statusCodes: Uint32Array;
  points: Bng3ParameterScanPoint[];
  oneD?: {
    parameterName: string;
    values: Array<{ parameterValue: number; observables: Record<string, number> }>;
  };
  twoD?: {
    parameterNames: [string, string];
    xValues: number[];
    yValues: number[];
    grid: Record<string, number[][]>;
  };
  pointErrors?: Array<{ point_index: number; error: Bng3HostError }>;
  provenance: Bng3Provenance;
}

export type Bng3DecodedBuffer = Float64Array | Uint32Array | Int32Array | string | Uint8Array;

export interface Bng3HostCallResult<TResponse extends Bng3HostResponseBase = Bng3HostResponseBase> {
  response: TResponse;
  buffers: Map<string, Bng3DecodedBuffer>;
}

export interface Bng3LoadOptions {
  baseUrl?: string;
  manifest?: Bng3WasmManifest;
  verifyManifest?: boolean;
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

const factoryOverrides = new Map<BngHostModuleKind, Bng3WasmFactory>();
const clientPromises = new Map<BngHostModuleKind, Promise<Bng3HostClient>>();

const DEFAULT_PINNED_MANIFEST: Bng3WasmManifest = (() => {
  assertValidWasmManifest(pinnedManifestJson);
  return pinnedManifestJson as Bng3WasmManifest;
})();

let activeManifest: Bng3WasmManifest | null = DEFAULT_PINNED_MANIFEST;
let explicitManifestOverride = false;

export function getPinnedBng3Manifest(): Bng3WasmManifest {
  return DEFAULT_PINNED_MANIFEST;
}

export function setBng3ModuleFactoryOverride(
  moduleKind: BngHostModuleKind,
  factory: Bng3WasmFactory | null,
): void {
  if (factory) {
    factoryOverrides.set(moduleKind, factory);
  } else {
    factoryOverrides.delete(moduleKind);
  }
  clientPromises.delete(moduleKind);
}

export function setBng3Manifest(manifest: Bng3WasmManifest | null): void {
  if (manifest !== null) {
    assertValidWasmManifest(manifest);
    activeManifest = manifest;
    explicitManifestOverride = true;
  } else {
    activeManifest = DEFAULT_PINNED_MANIFEST;
    explicitManifestOverride = false;
  }
  clientPromises.clear();
}

export function resetBng3Loaders(): void {
  for (const promise of clientPromises.values()) {
    void promise.then((client) => client.close()).catch(() => undefined);
  }
  clientPromises.clear();
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '/';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function isHttpWorkerOrBrowser(): boolean {
  if (typeof self === 'undefined' || !self.location) return false;
  const proto = self.location.protocol;
  return (
    proto === 'http:' ||
    proto === 'https:' ||
    (proto === 'blob:' && typeof self.location.origin === 'string' && self.location.origin.startsWith('http'))
  );
}

export function resolveBng3BaseUrl(baseUrlOverride?: string): string {
  if (baseUrlOverride) {
    return normalizeBaseUrl(baseUrlOverride);
  }

  const metaEnvBase =
    typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL;

  if (isHttpWorkerOrBrowser()) {
    let base = typeof metaEnvBase === 'string' && metaEnvBase.length > 0 ? metaEnvBase : '/';
    if (base === '/') {
      if (self.location.pathname.includes('/bngplayground/')) {
        base = '/bngplayground/';
      } else if (self.location.hostname.endsWith('.github.io')) {
        const firstSegment = self.location.pathname.split('/').filter(Boolean)[0];
        if (firstSegment) {
          base = `/${firstSegment}/`;
        }
      }
    }
    return normalizeBaseUrl(base);
  }

  return typeof metaEnvBase === 'string' && metaEnvBase.length > 0
    ? normalizeBaseUrl(metaEnvBase)
    : '/';
}

export function resolveBng3AssetUrl(filename: string, baseUrlOverride?: string): string {
  if (isHttpWorkerOrBrowser()) {
    const base = resolveBng3BaseUrl(baseUrlOverride);
    const relativeOrAbsolute = `${base}bng3/${filename}`;
    return new URL(relativeOrAbsolute, self.location.origin).href;
  }

  if (baseUrlOverride) {
    const base = normalizeBaseUrl(baseUrlOverride);
    return `${base}bng3/${filename}`;
  }

  const relPath = ['..', 'public', 'bng3', filename].join('/');
  return new URL(relPath, import.meta.url).href;
}

function resolveLocateFilePath(filename: string, baseUrlOverride?: string): string {
  const resolved = resolveBng3AssetUrl(filename, baseUrlOverride);
  if (resolved.startsWith('file://')) {
    return decodeURIComponent(new URL(resolved).pathname);
  }
  return resolved;
}

function extractFactoryExport(moduleLike: unknown, moduleKind: BngHostModuleKind): Bng3WasmFactory {
  if (typeof moduleLike === 'function') {
    return moduleLike as Bng3WasmFactory;
  }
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
      if (typeof candidate === 'function') {
        return candidate as Bng3WasmFactory;
      }
    }
  }
  throw new Error(`BNG3 module '${moduleKind}' did not export a callable Emscripten factory`);
}

async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error('WASM_MANIFEST_MISMATCH: WebCrypto subtle.digest is unavailable for SHA-256 verification');
  }
  const source: BufferSource =
    bytes instanceof Uint8Array
      ? (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
      : bytes;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', source);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function readAssetBytes(urlOrPath: string): Promise<Uint8Array> {
  if (isHttpWorkerOrBrowser() || urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://')) {
    const resp = await fetch(urlOrPath, { credentials: 'same-origin' });
    if (!resp.ok) {
      throw new Error(`WASM_MANIFEST_MISMATCH: failed to fetch ${urlOrPath} (HTTP ${resp.status})`);
    }
    return new Uint8Array(await resp.arrayBuffer());
  }

  const isNode = typeof globalThis.process !== 'undefined' && Boolean(globalThis.process?.versions?.node);
  if (isNode) {
    const filePath = urlOrPath.startsWith('file://')
      ? decodeURIComponent(new URL(urlOrPath).pathname)
      : urlOrPath;
    const nodeFsModule = `node:${'fs/promises'}`;
    const fsPromises = await import(/* @vite-ignore */ nodeFsModule) as {
      readFile: (path: string) => Promise<Uint8Array>;
    };
    const data = await fsPromises.readFile(filePath);
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }

  const resp = await fetch(urlOrPath);
  if (!resp.ok) {
    throw new Error(`WASM_MANIFEST_MISMATCH: failed to fetch ${urlOrPath} (HTTP ${resp.status})`);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

async function verifyAssetDigests(
  moduleKind: BngHostModuleKind,
  jsUrl: string,
  wasmUrl: string,
  manifest: Bng3WasmManifest,
): Promise<void> {
  assertValidWasmManifest(manifest);
  const entry = manifest.modules[moduleKind];
  if (!entry) {
    throw new Error(`WASM_MANIFEST_MISMATCH: manifest missing module '${moduleKind}'`);
  }

  const [jsBytes, wasmBytes] = await Promise.all([readAssetBytes(jsUrl), readAssetBytes(wasmUrl)]);
  if (jsBytes.byteLength !== entry.js.bytes) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: ${moduleKind}.js byte length ${jsBytes.byteLength} !== expected ${entry.js.bytes}`,
    );
  }
  if (wasmBytes.byteLength !== entry.wasm.bytes) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: ${moduleKind}.wasm byte length ${wasmBytes.byteLength} !== expected ${entry.wasm.bytes}`,
    );
  }

  const [jsHash, wasmHash] = await Promise.all([sha256Hex(jsBytes), sha256Hex(wasmBytes)]);
  if (jsHash !== entry.js.sha256) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: ${moduleKind}.js sha256 ${jsHash} !== expected ${entry.js.sha256}`,
    );
  }
  if (wasmHash !== entry.wasm.sha256) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: ${moduleKind}.wasm sha256 ${wasmHash} !== expected ${entry.wasm.sha256}`,
    );
  }
}

function assertHelloMatchesManifest(
  moduleKind: BngHostModuleKind,
  hello: HelloResponse,
  manifest: Bng3WasmManifest | null,
): void {
  if (hello.abi_version !== BNG_HOST_ABI_VERSION) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: '${moduleKind}' hello abi_version=0x${hello.abi_version.toString(16)} !== 0x${BNG_HOST_ABI_VERSION.toString(16)}`,
    );
  }
  if (hello.module_kind && hello.module_kind !== moduleKind) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: expected module_kind '${moduleKind}', got '${hello.module_kind}'`,
    );
  }
  if (manifest) {
    if (hello.abi_version !== manifest.abi_version) {
      throw new Error(
        `WASM_MANIFEST_MISMATCH: '${moduleKind}' hello abi_version=${hello.abi_version} !== manifest ${manifest.abi_version}`,
      );
    }
    if (hello.bng3_commit !== manifest.bng3_commit) {
      throw new Error(
        `WASM_MANIFEST_MISMATCH: '${moduleKind}' commit '${hello.bng3_commit}' !== manifest '${manifest.bng3_commit}'`,
      );
    }
  }
}

const ANTLR_STDERR_LINE_RE = /^line\s+(\d+):(\d+)\s+(.+)$/i;
const VERBOSE_EXPECTING_RE = /\bexpecting\s+\{[^}]{100,}\}/;

function formatAntlrDiagnosticMessage(rawMessage: string): string {
  return rawMessage.trim().replace(VERBOSE_EXPECTING_RE, 'expecting valid BNGL syntax');
}

export function parseBng3StderrDiagnostics(stderrLines: readonly string[]): Bng3Diagnostic[] {
  const diagnostics: Bng3Diagnostic[] = [];
  const seen = new Set<string>();

  for (const rawLine of stderrLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const match = trimmed.match(ANTLR_STDERR_LINE_RE);
    if (!match) continue;

    const line = Number(match[1]);
    const column = Number(match[2]);
    const message = formatAntlrDiagnosticMessage(match[3]);
    const key = `${line}:${column}:${message}`;
    if (seen.has(key)) continue;
    seen.add(key);

    diagnostics.push({
      severity: 'error',
      stage: 'parse',
      line,
      column,
      message,
    });
  }

  return diagnostics;
}

export class Bng3HostClient {
  private readonly mod: BngHostEmscriptenModule;
  private ctx: number;
  public readonly moduleKind: BngHostModuleKind;
  private readonly setStderrCapture: (target: string[] | null) => void;

  private constructor(
    mod: BngHostEmscriptenModule,
    ctx: number,
    moduleKind: BngHostModuleKind,
    setStderrCapture: (target: string[] | null) => void,
  ) {
    this.mod = mod;
    this.ctx = ctx;
    this.moduleKind = moduleKind;
    this.setStderrCapture = setStderrCapture;
  }

  static async create(
    moduleKind: BngHostModuleKind,
    factory: Bng3WasmFactory,
    moduleOverrides?: Record<string, unknown>,
  ): Promise<Bng3HostClient> {
    let activeStderrCapture: string[] | null = null;
    const existingPrintErr =
      typeof moduleOverrides?.printErr === 'function'
        ? (moduleOverrides.printErr as (text: string) => void)
        : undefined;

    const mergedOverrides: Record<string, unknown> = {
      ...(moduleOverrides ?? {}),
      printErr: (text: string) => {
        if (activeStderrCapture !== null && typeof text === 'string') {
          activeStderrCapture.push(text);
        }
        if (existingPrintErr) {
          existingPrintErr(text);
        } else {
          console.error(text);
        }
      },
    };

    const mod = await factory(mergedOverrides);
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
      throw new Error(`bng_host_open failed (returned 0) for '${moduleKind}'`);
    }
    return new Bng3HostClient(mod, ctx, moduleKind, (target) => {
      activeStderrCapture = target;
    });
  }

  private callRaw(req: Bng3HostRequest): number {
    if (!this.ctx) {
      throw new Error(`Bng3HostClient (${this.moduleKind}) is closed`);
    }
    const payload = encoder.encode(JSON.stringify(req));
    const reqPtr = this.mod._bng_host_alloc(Math.max(1, payload.length));
    const respPtr = this.mod._bng_host_alloc(4);
    if (!reqPtr || !respPtr) {
      if (reqPtr) this.mod._bng_host_free(reqPtr);
      if (respPtr) this.mod._bng_host_free(respPtr);
      throw new Error(`BNG3 WASM OOM during _bng_host_alloc (${this.moduleKind})`);
    }
    try {
      if (payload.length > 0) {
        this.mod.HEAPU8.set(payload, reqPtr);
      }
      const rc = this.mod._bng_host_call(this.ctx, reqPtr, payload.length, respPtr);
      if (rc !== BNG_HOST_ERR_OK) {
        throw new Error(`bng_host_call(${req.op}) failed with rc=${rc}`);
      }
      const handle = this.mod.HEAPU32[respPtr >>> 2];
      if (!handle) {
        throw new Error(`bng_host_call(${req.op}) returned zero response handle`);
      }
      return handle;
    } finally {
      this.mod._bng_host_free(reqPtr);
      this.mod._bng_host_free(respPtr);
    }
  }

  private copyBufferBytes(respHandle: number, bufferIndex: number): Uint8Array {
    const sizePtr = this.mod._bng_host_alloc(4);
    if (!sizePtr) {
      throw new Error(`BNG3 WASM OOM during buffer size query (${this.moduleKind})`);
    }
    try {
      const rc = this.mod._bng_host_buffer_size(this.ctx, respHandle, bufferIndex, sizePtr);
      if (rc !== BNG_HOST_ERR_OK) {
        throw new Error(`bng_host_buffer_size(${bufferIndex}) failed with rc=${rc}`);
      }
      const size = this.mod.HEAPU32[sizePtr >>> 2];
      if (size === 0) return new Uint8Array(0);
      const dstPtr = this.mod._bng_host_alloc(size);
      if (!dstPtr) {
        throw new Error(`BNG3 WASM OOM allocating ${size} bytes for buffer ${bufferIndex}`);
      }
      try {
        const crc = this.mod._bng_host_copy(this.ctx, respHandle, bufferIndex, 0, dstPtr, size);
        if (crc !== BNG_HOST_ERR_OK) {
          throw new Error(`bng_host_copy(${bufferIndex}) failed with rc=${crc}`);
        }
        return new Uint8Array(this.mod.HEAPU8.slice(dstPtr, dstPtr + size));
      } finally {
        this.mod._bng_host_free(dstPtr);
      }
    } finally {
      this.mod._bng_host_free(sizePtr);
    }
  }

  private decodeBuffer(respHandle: number, desc: Bng3BufferDescriptor): Bng3DecodedBuffer {
    const bytes = this.copyBufferBytes(respHandle, desc.index);
    const key = desc.name || desc.role || `buffer_${desc.index}`;

    if (desc.dtype === 'utf8') {
      return decoder.decode(bytes);
    }

    if (desc.dtype === 'f64_le') {
      const expectedBytes = desc.rows * desc.cols * 8;
      if (bytes.byteLength !== expectedBytes) {
        throw new Error(
          `Buffer '${key}' (index ${desc.index}) byteLength=${bytes.byteLength} !== expected ${expectedBytes} (${desc.rows}x${desc.cols} f64_le)`,
        );
      }
      return new Float64Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 8);
    }

    if (desc.dtype === 'u32_le') {
      const expectedBytes = desc.rows * desc.cols * 4;
      if (bytes.byteLength !== expectedBytes) {
        throw new Error(
          `Buffer '${key}' (index ${desc.index}) byteLength=${bytes.byteLength} !== expected ${expectedBytes} (${desc.rows}x${desc.cols} u32_le)`,
        );
      }
      return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    }

    if (desc.dtype === 'i32_le') {
      const expectedBytes = desc.rows * desc.cols * 4;
      if (bytes.byteLength !== expectedBytes) {
        throw new Error(
          `Buffer '${key}' (index ${desc.index}) byteLength=${bytes.byteLength} !== expected ${expectedBytes} (${desc.rows}x${desc.cols} i32_le)`,
        );
      }
      return new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    }

    return bytes;
  }

  public call<TResponse extends Bng3HostResponseBase = Bng3HostResponseBase>(
    req: Bng3HostRequest,
  ): Bng3HostCallResult<TResponse> {
    const capturedStderr: string[] = [];
    this.setStderrCapture(capturedStderr);
    let respHandle: number;
    try {
      respHandle = this.callRaw(req);
    } finally {
      this.setStderrCapture(null);
    }
    try {
      const metaBytes = this.copyBufferBytes(respHandle, 0);
      const response = JSON.parse(decoder.decode(metaBytes)) as TResponse;
      if (
        !response.ok &&
        (req.op === 'session_open' || req.op === 'session_validate') &&
        capturedStderr.length > 0
      ) {
        const hasLineDiagnostic = (response.diagnostics ?? []).some(
          (d) => d.severity === 'error' && d.line !== undefined,
        );
        if (!hasLineDiagnostic) {
          const parsedDiags = parseBng3StderrDiagnostics(capturedStderr);
          if (parsedDiags.length > 0) {
            response.diagnostics = [...(response.diagnostics ?? []), ...parsedDiags];
          }
        }
      }
      const buffers = new Map<string, Bng3DecodedBuffer>();
      for (const desc of response.buffers ?? []) {
        if (desc.index === 0) continue;
        const decoded = this.decodeBuffer(respHandle, desc);
        const primaryKey = desc.name || desc.role || `buffer_${desc.index}`;
        buffers.set(primaryKey, decoded);
        if (desc.role && desc.role !== primaryKey && !buffers.has(desc.role)) {
          buffers.set(desc.role, decoded);
        }
      }
      return { response, buffers };
    } finally {
      this.releaseHandle(respHandle);
    }
  }

  public releaseHandle(handle: number): void {
    if (!this.ctx || !handle) return;
    this.mod._bng_host_release(this.ctx, handle);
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

  public nfRun(req: Omit<NfRunRequest, 'op'>): Bng3HostCallResult<NfRunResponse> {
    return this.call<NfRunResponse>({ op: 'nf_run', ...req });
  }

  public sessionOpen(req: Omit<SessionOpenRequest, 'op'>): SessionOpenResponse {
    return this.call<SessionOpenResponse>({ op: 'session_open', ...req }).response;
  }

  public sessionValidate(req: Omit<SessionValidateRequest, 'op'>): SessionValidateResponse {
    return this.call<SessionValidateResponse>({ op: 'session_validate', ...req }).response;
  }

  public sessionUpdate(req: Omit<SessionUpdateRequest, 'op'>): SessionUpdateResponse {
    return this.call<SessionUpdateResponse>({ op: 'session_update', ...req }).response;
  }

  public sessionGenerateNetwork(
    req: Omit<SessionGenerateNetworkRequest, 'op'>,
  ): SessionGenerateNetworkResponse {
    return this.call<SessionGenerateNetworkResponse>({
      op: 'session_generate_network',
      ...req,
    }).response;
  }

  public sessionRunActions(
    req: Omit<SessionRunActionsRequest, 'op'>,
  ): Bng3HostCallResult<SessionRunActionsResponse> {
    return this.call<SessionRunActionsResponse>({ op: 'session_run_actions', ...req });
  }

  public sessionResume(
    req: Omit<SessionResumeRequest, 'op'>,
  ): Bng3HostCallResult<SessionRunActionsResponse> {
    return this.call<SessionRunActionsResponse>({ op: 'session_resume', ...req });
  }

  public sessionEvalObservable(
    req: Omit<SessionEvalObservableRequest, 'op'>,
  ): SessionEvalObservableResponse {
    return this.call<SessionEvalObservableResponse>({
      op: 'session_eval_observable',
      ...req,
    }).response;
  }

  public sessionParameterScan(
    req: Omit<SessionParameterScanRequest, 'op'>,
  ): Bng3HostCallResult<SessionParameterScanResponse> {
    return this.call<SessionParameterScanResponse>({
      op: 'session_parameter_scan',
      ...req,
    });
  }

  public sessionExportText(
    req: Omit<SessionExportTextRequest, 'op'> & { output_format?: 'gml' | 'json'; graph_format?: 'gml' | 'json' },
  ): Bng3HostCallResult<SessionExportTextResponse> {
    return this.call<SessionExportTextResponse>({
      op: 'session_export_text',
      ...req,
    } as SessionExportTextRequest);
  }

  public sbmlToBngl(
    req: Omit<SbmlToBnglRequest, 'op'>,
  ): Bng3HostCallResult<SbmlToBnglResponse> {
    return this.call<SbmlToBnglResponse>({ op: 'sbml_to_bngl', ...req });
  }

  public bnglToExport(
    req: Omit<BnglToExportRequest, 'op'>,
  ): Bng3HostCallResult<BnglToExportResponse> {
    return this.call<BnglToExportResponse>({ op: 'bngl_to_export', ...req });
  }

  public analyze<TResult extends Record<string, unknown> = Record<string, unknown>>(
    req: Omit<AnalyzeRequest, 'op'>,
  ): Bng3HostCallResult<AnalyzeResponse<TResult>> {
    return this.call<AnalyzeResponse<TResult>>({ op: 'analyze', ...req });
  }
}

async function loadBng3ModuleClient(
  moduleKind: BngHostModuleKind,
  options?: Bng3LoadOptions,
): Promise<Bng3HostClient> {
  const overrideFactory = factoryOverrides.get(moduleKind);
  if (overrideFactory) {
    const client = await Bng3HostClient.create(moduleKind, overrideFactory);
    const hello = client.hello();
    const effectiveManifest =
      options?.verifyManifest === false
        ? null
        : (options?.manifest ?? (explicitManifestOverride ? activeManifest : null));
    try {
      assertHelloMatchesManifest(moduleKind, hello, effectiveManifest);
    } catch (err) {
      client.close();
      throw err;
    }
    return client;
  }

  const jsFilename = `${moduleKind}.mjs`;
  const wasmFilename = `${moduleKind}.wasm`;
  const jsUrl = resolveBng3AssetUrl(jsFilename, options?.baseUrl);
  const wasmUrl = resolveLocateFilePath(wasmFilename, options?.baseUrl);

  const manifest = options?.verifyManifest === false ? null : (options?.manifest ?? activeManifest);
  if (manifest) {
    await verifyAssetDigests(moduleKind, jsUrl, wasmUrl, manifest);
  }

  let moduleLike: unknown;
  try {
    moduleLike = await import(/* @vite-ignore */ jsUrl);
  } catch (err) {
    throw new Error(
      `Failed to load BNG3 module '${moduleKind}' from ${jsUrl}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  const factory = extractFactoryExport(moduleLike, moduleKind);
  const client = await Bng3HostClient.create(moduleKind, factory, {
    locateFile: (filePath: string) => (filePath.endsWith('.wasm') ? wasmUrl : filePath),
  });

  const hello = client.hello();
  try {
    assertHelloMatchesManifest(moduleKind, hello, manifest);
  } catch (err) {
    client.close();
    throw err;
  }

  return client;
}

export async function getBng3Client(
  moduleKind: BngHostModuleKind,
  options?: Bng3LoadOptions,
): Promise<Bng3HostClient> {
  const existing = clientPromises.get(moduleKind);
  if (existing && !options?.manifest && !options?.baseUrl && options?.verifyManifest === undefined) {
    return existing;
  }

  const pending = loadBng3ModuleClient(moduleKind, options).catch((err) => {
    if (clientPromises.get(moduleKind) === pending) {
      clientPromises.delete(moduleKind);
    }
    throw err;
  });

  if (!options?.manifest && !options?.baseUrl && options?.verifyManifest === undefined) {
    clientPromises.set(moduleKind, pending);
  }
  return pending;
}

export function formatBng3HostError(
  response: Pick<Bng3HostResponseBase, 'op' | 'status' | 'error' | 'diagnostics'>,
): string {
  const code = response.error?.code ? `[${response.error.code}] ` : '';
  const stage = response.error?.stage ? `(${response.error.stage}) ` : '';
  const msg = response.error?.message || `BNG3 ${response.op} returned status '${response.status}'`;
  const diagErrors = (response.diagnostics ?? [])
    .filter((d) => d.severity === 'error' && d.message && d.message !== response.error?.message)
    .map((d) => {
      if (d.line !== undefined) {
        const loc = d.column !== undefined ? `Line ${d.line}:${d.column}` : `Line ${d.line}`;
        return `${loc}: ${d.message}`;
      }
      return d.message;
    });
  return diagErrors.length > 0
    ? `${code}${stage}${msg}\n• ${diagErrors.join('\n• ')}`
    : `${code}${stage}${msg}`;
}

function makeRowObject(): Record<string, number> {
  return {};
}

function setRowField(row: Record<string, number>, key: string, value: number): void {
  if (!key || UNSAFE_KEYS.has(key)) return;
  row[key] = value;
}

function readColumnMajorRows(
  arr: Float64Array,
  rows: number,
  cols: number,
  headers: string[],
  timeArr?: Float64Array,
): Record<string, number>[] {
  const out: Record<string, number>[] = new Array(rows);
  for (let r = 0; r < rows; r++) {
    const row = makeRowObject();
    if (timeArr) {
      setRowField(row, 'time', timeArr[r]);
    }
    for (let c = 0; c < cols; c++) {
      const name = headers[c] ?? `col_${c}`;
      setRowField(row, name, arr[c * rows + r]);
    }
    out[r] = row;
  }
  return out;
}

export function mapHostResponseToSimulationResults(
  response: NfRunResponse | SessionRunActionsResponse,
  buffers: Map<string, Bng3DecodedBuffer>,
): Bng3SimulationResults {
  const timeDesc = getBufferDescriptor(response, 'time');
  const obsDesc = getBufferDescriptor(response, 'observables');
  const spDesc = getBufferDescriptor(response, 'species');
  const firingDesc = getBufferDescriptor(response, 'firing_log');

  const timeBuf = buffers.get('time');
  const timeArr = timeBuf instanceof Float64Array ? timeBuf : new Float64Array(0);
  const rowCount = timeDesc?.rows ?? timeArr.length;

  const obsBuf = buffers.get('observables');
  const obsArr = obsBuf instanceof Float64Array ? obsBuf : new Float64Array(0);
  const obsCols = obsDesc?.cols ?? 0;
  const obsNames =
    obsDesc?.headers && obsDesc.headers.length > 0
      ? obsDesc.headers
      : (response.observable_names ?? []).slice(0, obsCols);

  const headers = ['time', ...obsNames];
  const data =
    rowCount > 0
      ? readColumnMajorRows(obsArr, rowCount, obsCols, obsNames, timeArr)
      : [];

  let speciesHeaders: string[] | undefined;
  let speciesData: Record<string, number>[] | undefined;
  const spBuf = buffers.get('species');
  if (spDesc && spBuf instanceof Float64Array && spDesc.cols > 0) {
    speciesHeaders =
      spDesc.headers && spDesc.headers.length > 0
        ? spDesc.headers
        : (response.species_names ?? []).slice(0, spDesc.cols);
    speciesData =
      rowCount > 0
        ? readColumnMajorRows(spBuf, rowCount, spDesc.cols, speciesHeaders)
        : [];
  }

  let dataBySuffix: Record<string, Record<string, number>[]> | undefined;
  let speciesDataBySuffix: Record<string, Record<string, number>[]> | undefined;
  const phases = 'phases' in response ? response.phases : undefined;
  if (phases && phases.length > 0 && phases.some((p) => Boolean(p.suffix))) {
    dataBySuffix = {};
    if (speciesData) speciesDataBySuffix = {};
    for (const phase of phases) {
      const key = phase.suffix || '__default__';
      const start = Math.max(0, phase.row_start);
      const end = Math.min(data.length, start + Math.max(0, phase.row_count));
      if (!dataBySuffix[key]) dataBySuffix[key] = [];
      dataBySuffix[key].push(...data.slice(start, end));
      if (speciesData && speciesDataBySuffix) {
        if (!speciesDataBySuffix[key]) speciesDataBySuffix[key] = [];
        speciesDataBySuffix[key].push(...speciesData.slice(start, end));
      }
    }
  }

  const reactionLabels = 'reaction_labels' in response ? response.reaction_labels : undefined;
  let firingLog: ReactionFiringEvent[] | undefined;
  const firingBuf = buffers.get('firing_log');
  if (firingBuf instanceof Uint8Array && firingBuf.byteLength > 0) {
    const entries = decodeFiringLogPairs(firingBuf, firingDesc?.rows);
    firingLog = entries.map((entry) => ({
      time: entry.time,
      reactionIndex: entry.reaction_index,
      ...(reactionLabels?.[entry.reaction_index]
        ? { ruleName: reactionLabels[entry.reaction_index] }
        : entry.rule_index !== undefined
          ? { ruleName: `Rule_${entry.rule_index}` }
          : {}),
      propensity: 1,
    }));
  } else if (typeof firingBuf === 'string' && firingBuf.trim().length > 0) {
    try {
      const parsed = JSON.parse(firingBuf);
      if (Array.isArray(parsed)) {
        firingLog = parsed as ReactionFiringEvent[];
      }
    } catch {
      // Ignore malformed legacy text firing_log
    }
  }

  const lastValidTime =
    response.provenance?.last_valid_time ??
    response.final_time ??
    (timeArr.length > 0 ? timeArr[timeArr.length - 1] : null);

  return {
    headers,
    data,
    ...(dataBySuffix ? { dataBySuffix } : {}),
    ...(speciesHeaders ? { speciesHeaders } : {}),
    ...(speciesData ? { speciesData } : {}),
    ...(speciesDataBySuffix ? { speciesDataBySuffix } : {}),
    ...(firingLog ? { firingLog } : {}),
    ...(reactionLabels ? { reactionLabels } : {}),
    provenance: response.provenance,
    truncated: response.provenance?.truncated ?? false,
    truncationReason: response.provenance?.truncation_reason ?? null,
    lastValidTime,
    phasesExecuted: response.provenance?.phases_executed,
    phasesRequested: response.provenance?.phases_requested,
    terminalState: response.terminal_state,
    ...(phases ? { phases } : {}),
    ...(response.warnings && response.warnings.length > 0 ? { warnings: response.warnings } : {}),
    ...(response.diagnostics && response.diagnostics.length > 0
      ? { diagnostics: response.diagnostics }
      : {}),
  };
}

export function mapParameterScanResponse(
  response: SessionParameterScanResponse,
  buffers: Map<string, Bng3DecodedBuffer>,
): Bng3ParameterScanResults {
  const dims = response.dimensions;
  const pointCount = response.point_count;
  const obsNames = response.observable_names ?? [];
  const obsCount = obsNames.length;

  const gridBuf = buffers.get('scan_grid');
  const gridArr = gridBuf instanceof Float64Array ? gridBuf : new Float64Array(0);
  const obsBuf = buffers.get('observables');
  const obsArr = obsBuf instanceof Float64Array ? obsBuf : new Float64Array(0);
  const statusBuf = buffers.get('scan_status');
  if (!(statusBuf instanceof Uint32Array) || statusBuf.length !== pointCount ||
      gridArr.length !== dims * pointCount || obsArr.length !== obsCount * pointCount ||
      response.scan_parameters.length !== dims ||
      response.scan_parameters.reduce((n, axis) => n * axis.values.length, 1) !== pointCount) {
    throw new Error('Incomplete BNG3 parameter scan buffers or dimensions.');
  }
  const statusCodes = statusBuf;

  const axisNames = response.scan_parameters.map((ax) => ax.name);
  const points: Bng3ParameterScanPoint[] = new Array(pointCount);
  for (let ptIdx = 0; ptIdx < pointCount; ptIdx++) {
    const parameters: Record<string, number> = {};
    for (let d = 0; d < dims; d++) {
      const name = axisNames[d];
      if (name && !UNSAFE_KEYS.has(name)) {
        parameters[name] = gridArr[d * pointCount + ptIdx];
      }
    }
    const observables: Record<string, number> = {};
    for (let k = 0; k < obsCount; k++) {
      const obsName = obsNames[k];
      if (obsName && !UNSAFE_KEYS.has(obsName)) {
        observables[obsName] = obsArr[k * pointCount + ptIdx];
      }
    }
    points[ptIdx] = {
      parameters,
      observables,
      statusCode: statusCodes[ptIdx],
    };
  }

  let oneD: Bng3ParameterScanResults['oneD'];
  let twoD: Bng3ParameterScanResults['twoD'];
  if (dims === 1 && response.scan_parameters[0]) {
    const axis0 = response.scan_parameters[0];
    oneD = {
      parameterName: axis0.name,
      values: points.map((pt, idx) => ({
        parameterValue: pt.parameters[axis0.name] ?? axis0.values[idx],
        observables: pt.observables,
      })),
    };
  } else if (dims === 2 && response.scan_parameters[0] && response.scan_parameters[1]) {
    const axis0 = response.scan_parameters[0];
    const axis1 = response.scan_parameters[1];
    const n0 = axis0.values.length;
    const n1 = axis1.values.length;
    const grid: Record<string, number[][]> = {};
    for (let k = 0; k < obsCount; k++) {
      const obsName = obsNames[k];
      if (!obsName || UNSAFE_KEYS.has(obsName)) continue;
      // ParameterScanTab uses grid[obs][yi][xi] where yValues = parameter2, xValues = parameter1
      const matrix: number[][] = Array.from({ length: n1 }, () => new Array<number>(n0).fill(0));
      for (let i = 0; i < n0; i++) {
        for (let j = 0; j < n1; j++) {
          const ptIdx = i * n1 + j;
          const v = obsArr[k * pointCount + ptIdx];
          matrix[j][i] = Number.isFinite(v) ? v : Number.NaN;
        }
      }
      grid[obsName] = matrix;
    }
    twoD = {
      parameterNames: [axis0.name, axis1.name],
      xValues: [...axis0.values],
      yValues: [...axis1.values],
      grid,
    };
  }

  return {
    dimensions: dims,
    scanParameters: response.scan_parameters,
    observableNames: obsNames,
    pointCount,
    statusCodes,
    points,
    ...(oneD ? { oneD } : {}),
    ...(twoD ? { twoD } : {}),
    ...(response.point_errors ? { pointErrors: response.point_errors } : {}),
    provenance: response.provenance,
  };
}

export async function runNfWithBng3(
  req: Omit<NfRunRequest, 'op'>,
  loadOptions?: Bng3LoadOptions,
): Promise<Bng3SimulationResults> {
  const client = await getBng3Client('bng3_nf', loadOptions);
  const { response, buffers } = client.nfRun(req);
  if (
    !response.ok ||
    response.status === 'failed' ||
    response.status === 'unsupported' ||
    response.status === 'cancelled'
  ) {
    throw new Error(formatBng3HostError(response));
  }
  const results = mapHostResponseToSimulationResults(response, buffers);
  if (results.provenance) {
    results.provenance = {
      ...results.provenance,
      network_free: true,
      xml_bypassed: true,
      fallback_used: results.provenance.fallback_used ?? false,
    };
  }
  return results;
}

export interface RunFiniteActionsParams {
  bnglSource: string;
  sourceName?: string;
  parameterOverrides?: Record<string, number>;
  speciesOverrides?: Record<string, number>;
  compartmentOverrides?: Record<string, number>;
  actions?: SessionUpdateAction[];
  mode?: SessionRunActionsRequest['mode'];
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
  maxAgg?: number;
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
    if (k && !UNSAFE_KEYS.has(k)) {
      finalObservables[k] = ts.observable_values[i];
    }
  }
  const finalSpecies: Record<string, number> = {};
  for (let i = 0; i < ts.species_names.length; i++) {
    const k = ts.species_names[i];
    if (k && !UNSAFE_KEYS.has(k)) {
      finalSpecies[k] = ts.species_concentrations[i];
    }
  }
  return { finalObservables, finalSpecies };
}

export async function runFiniteActionsWithSession(
  client: Bng3HostClient,
  sessionHandle: number,
  params: Omit<RunFiniteActionsParams, 'bnglSource' | 'parameterOverrides' | 'speciesOverrides' | 'compartmentOverrides'>,
  loadOptions?: Bng3LoadOptions,
): Promise<Bng3SimulationResults> {
  if (params.actions && params.actions.length > 0) {
    const updated = client.sessionUpdate({
      session_handle: sessionHandle,
      actions: params.actions,
    });
    if (!updated.ok) {
      throw new Error(formatBng3HostError(updated));
    }
  }

  let callResult = client.sessionRunActions({
    session_handle: sessionHandle,
    ...(params.mode ? { mode: params.mode } : {}),
    ...(params.phaseOptions ? { phase_options: params.phaseOptions } : {}),
    ...(params.includeSpeciesData !== undefined
      ? { include_species_data: params.includeSpeciesData }
      : {}),
    ...(params.includeExpandedNetwork !== undefined
      ? { include_expanded_network: params.includeExpandedNetwork }
      : {}),
    ...(params.recordFirings !== undefined ? { record_firings: params.recordFirings } : {}),
    ...(params.maxFiringEvents !== undefined
      ? { max_firing_events: params.maxFiringEvents }
      : {}),
    ...(params.maxEvents !== undefined ? { max_events: params.maxEvents } : {}),
    ...(params.maxSimSteps !== undefined ? { max_sim_steps: params.maxSimSteps } : {}),
    ...(params.maxSpecies !== undefined ? { max_species: params.maxSpecies } : {}),
    ...(params.maxReactions !== undefined ? { max_reactions: params.maxReactions } : {}),
    ...(params.maxIterations !== undefined ? { max_iterations: params.maxIterations } : {}),
    ...(params.maxAgg !== undefined ? { max_agg: params.maxAgg } : {}),
  });

  while (callResult.response.status === 'yield' && callResult.response.yield) {
    const y: ActionYield = callResult.response.yield;
    if (y.status === 'YIELD_NF_PHASE') {
      const nfYield: ActionYieldNfPhase = y;
      const nfClient = await getBng3Client('bng3_nf', loadOptions);
      const nfCall = nfClient.nfRun({
        bngl_source: nfYield.bngl_source,
        source_name: params.sourceName ?? 'inline.bngl',
        engine: nfYield.phase_options.engine ?? 'auto',
        parameter_overrides: nfYield.parameter_overrides,
        species_overrides: nfYield.species_overrides,
        ...(nfYield.compartment_overrides
          ? { compartment_overrides: nfYield.compartment_overrides }
          : {}),
        t_start: nfYield.phase_options.t_start,
        t_end: nfYield.phase_options.t_end,
        n_steps: nfYield.phase_options.n_steps,
        ...(nfYield.phase_options.seed !== undefined ? { seed: nfYield.phase_options.seed } : {}),
        ...(nfYield.phase_options.utl !== undefined ? { utl: nfYield.phase_options.utl } : {}),
        ...(nfYield.phase_options.gml !== undefined ? { gml: nfYield.phase_options.gml } : {}),
        ...(nfYield.phase_options.cb !== undefined ? { cb: nfYield.phase_options.cb } : {}),
        ...(nfYield.phase_options.equil !== undefined ? { equil: nfYield.phase_options.equil } : {}),
        ...(nfYield.phase_options.max_events !== undefined
          ? { max_events: nfYield.phase_options.max_events }
          : {}),
        ...(nfYield.phase_options.max_sim_steps !== undefined
          ? { max_sim_steps: nfYield.phase_options.max_sim_steps }
          : {}),
        ...(nfYield.phase_options.continue !== undefined
          ? { continue: nfYield.phase_options.continue }
          : {}),
      });

      const nfResp = nfCall.response;
      if (!nfResp.ok) {
        throw new Error(formatBng3HostError(nfResp));
      }

      const nfTruncated = Boolean(nfResp.provenance?.truncated);
      const { finalObservables, finalSpecies } = buildTerminalStateMaps(nfResp);
      callResult = client.sessionResume({
        session_handle: sessionHandle,
        yield_id: nfYield.yield_id,
        ok: true,
        completed: !nfTruncated,
        truncated: nfTruncated,
        truncation_reason: nfTruncated ? (nfResp.provenance?.truncation_reason ?? null) : null,
        last_valid_time: nfResp.provenance?.last_valid_time ?? nfResp.final_time ?? null,
        final_observables: finalObservables,
        final_species: finalSpecies,
      });
      if (nfTruncated) {
        break;
      }
      continue;
    }

    if (y.status === 'YIELD_INTERCHANGE_OP') {
      const interClient = await getBng3Client('bng3_interchange', loadOptions);
      const exportCall = interClient.bnglToExport({
        bngl_source: y.bngl_source,
        source_name: params.sourceName ?? 'inline.bngl',
        format: y.format as Bng3InterchangeExportFormat,
        ...(y.parameter_overrides ? { parameter_overrides: y.parameter_overrides } : {}),
        ...(y.species_overrides ? { species_overrides: y.species_overrides } : {}),
        ...(y.options ? { options: y.options } : {}),
      });
      if (!exportCall.response.ok || exportCall.response.status === 'failed' || exportCall.response.status === 'unsupported') {
        throw new Error(formatBng3HostError(exportCall.response));
      }
      callResult = client.sessionResume({
        session_handle: sessionHandle,
        yield_id: y.yield_id,
        ok: true,
        completed: true,
        truncated: false,
        truncation_reason: null,
      });
      continue;
    }

    break;
  }

  const resp = callResult.response;
  if (
    !resp.ok ||
    resp.status === 'failed' ||
    resp.status === 'unsupported' ||
    resp.status === 'cancelled'
  ) {
    throw new Error(formatBng3HostError(resp));
  }

  return mapHostResponseToSimulationResults(resp, callResult.buffers);
}

export async function runFiniteActionsWithBng3(
  params: RunFiniteActionsParams,
  loadOptions?: Bng3LoadOptions,
): Promise<Bng3SimulationResults> {
  const client = await getBng3Client('bng3_finite', loadOptions);
  const opened = client.sessionOpen({
    bngl_source: params.bnglSource,
    source_name: params.sourceName ?? 'inline.bngl',
    ...(params.parameterOverrides ? { parameter_overrides: params.parameterOverrides } : {}),
    ...(params.speciesOverrides ? { species_overrides: params.speciesOverrides } : {}),
    ...(params.compartmentOverrides ? { compartment_overrides: params.compartmentOverrides } : {}),
  });

  if (!opened.ok || !opened.session_handle) {
    throw new Error(formatBng3HostError(opened));
  }

  const sessionHandle = opened.session_handle;
  try {
    return await runFiniteActionsWithSession(client, sessionHandle, params, loadOptions);
  } finally {
    client.releaseHandle(sessionHandle);
  }
}

export async function inspectAndValidateWithBng3(
  bnglSource: string,
  sourceName = 'inline.bngl',
  loadOptions?: Bng3LoadOptions,
): Promise<{
  open: SessionOpenResponse;
  validate: SessionValidateResponse;
}> {
  const client = await getBng3Client('bng3_finite', loadOptions);
  const opened = client.sessionOpen({
    bngl_source: bnglSource,
    source_name: sourceName,
  });
  if (!opened.ok || !opened.session_handle) {
    throw new Error(formatBng3HostError(opened));
  }
  try {
    const validated = client.sessionValidate({ session_handle: opened.session_handle });
    if (!validated.ok) {
      throw new Error(formatBng3HostError(validated));
    }
    return { open: opened, validate: validated };
  } finally {
    client.releaseHandle(opened.session_handle);
  }
}

export async function validateBnglWithBng3(
  bnglSource: string,
  sourceName = 'inline.bngl',
  loadOptions?: Bng3LoadOptions,
): Promise<SessionValidateResponse> {
  const client = await getBng3Client('bng3_finite', loadOptions);
  const resp = client.sessionValidate({
    bngl_source: bnglSource,
    source_name: sourceName,
  });
  return resp;
}

export async function generateNetworkWithBng3(
  params: {
    bnglSource: string;
    sourceName?: string;
    parameterOverrides?: Record<string, number>;
    speciesOverrides?: Record<string, number>;
    compartmentOverrides?: Record<string, number>;
    maxSpecies?: number;
    maxReactions?: number;
    maxIterations?: number;
    maxAgg?: number;
    maxStoich?: number | Record<string, number>;
  },
  loadOptions?: Bng3LoadOptions,
): Promise<SessionGenerateNetworkResponse> {
  const client = await getBng3Client('bng3_finite', loadOptions);
  const opened = client.sessionOpen({
    bngl_source: params.bnglSource,
    source_name: params.sourceName ?? 'inline.bngl',
    ...(params.parameterOverrides ? { parameter_overrides: params.parameterOverrides } : {}),
    ...(params.speciesOverrides ? { species_overrides: params.speciesOverrides } : {}),
    ...(params.compartmentOverrides ? { compartment_overrides: params.compartmentOverrides } : {}),
  });
  if (!opened.ok || !opened.session_handle) {
    throw new Error(formatBng3HostError(opened));
  }
  try {
    const netResp = client.sessionGenerateNetwork({
      session_handle: opened.session_handle,
      ...(params.maxSpecies !== undefined ? { max_species: params.maxSpecies } : {}),
      ...(params.maxReactions !== undefined ? { max_reactions: params.maxReactions } : {}),
      ...(params.maxIterations !== undefined ? { max_iterations: params.maxIterations } : {}),
      ...(params.maxAgg !== undefined ? { max_agg: params.maxAgg } : {}),
      ...(params.maxStoich !== undefined ? { max_stoich: params.maxStoich } : {}),
    });
    if (!netResp.ok) {
      throw new Error(formatBng3HostError(netResp));
    }
    return netResp;
  } finally {
    client.releaseHandle(opened.session_handle);
  }
}

export async function evalObservableWithBng3(
  params: {
    bnglSource: string;
    sourceName?: string;
    pattern: string;
    observableType?: 'Molecules' | 'Species';
    parameterOverrides?: Record<string, number>;
    speciesOverrides?: Record<string, number>;
    compartmentOverrides?: Record<string, number>;
  },
  loadOptions?: Bng3LoadOptions,
): Promise<SessionEvalObservableResponse> {
  const client = await getBng3Client('bng3_finite', loadOptions);
  const opened = client.sessionOpen({
    bngl_source: params.bnglSource,
    source_name: params.sourceName ?? 'inline.bngl',
    ...(params.parameterOverrides ? { parameter_overrides: params.parameterOverrides } : {}),
    ...(params.speciesOverrides ? { species_overrides: params.speciesOverrides } : {}),
    ...(params.compartmentOverrides ? { compartment_overrides: params.compartmentOverrides } : {}),
  });
  if (!opened.ok || !opened.session_handle) {
    throw new Error(formatBng3HostError(opened));
  }
  try {
    const evalResp = client.sessionEvalObservable({
      session_handle: opened.session_handle,
      pattern: params.pattern,
      observable_type: params.observableType ?? 'Molecules',
    });
    if (!evalResp.ok) {
      throw new Error(formatBng3HostError(evalResp));
    }
    return evalResp;
  } finally {
    client.releaseHandle(opened.session_handle);
  }
}

export async function parameterScanWithBng3(
  params: {
    bnglSource: string;
    sourceName?: string;
    parameters: SessionParameterScanAxis[];
    parameterOverrides?: Record<string, number>;
    speciesOverrides?: Record<string, number>;
    compartmentOverrides?: Record<string, number>;
    mode?: 'authored' | 'one_phase';
    phaseOptions?: FinitePhaseOptions;
    resetState?: boolean;
    steadyState?: boolean;
    observableNames?: string[];
    maxScanPts?: number;
    maxEvents?: number;
    maxSimSteps?: number;
    maxSpecies?: number;
    maxReactions?: number;
    maxIterations?: number;
  },
  loadOptions?: Bng3LoadOptions,
): Promise<Bng3ParameterScanResults> {
  const client = await getBng3Client('bng3_finite', loadOptions);
  const opened = client.sessionOpen({
    bngl_source: params.bnglSource,
    source_name: params.sourceName ?? 'inline.bngl',
    ...(params.parameterOverrides ? { parameter_overrides: params.parameterOverrides } : {}),
    ...(params.speciesOverrides ? { species_overrides: params.speciesOverrides } : {}),
    ...(params.compartmentOverrides ? { compartment_overrides: params.compartmentOverrides } : {}),
  });
  if (!opened.ok || !opened.session_handle) {
    throw new Error(formatBng3HostError(opened));
  }
  try {
    const { response, buffers } = client.sessionParameterScan({
      session_handle: opened.session_handle,
      parameters: params.parameters,
      ...(params.mode ? { mode: params.mode } : {}),
      ...(params.phaseOptions ? { phase_options: params.phaseOptions } : {}),
      ...(params.resetState !== undefined ? { reset_state: params.resetState } : {}),
      ...(params.steadyState !== undefined ? { steady_state: params.steadyState } : {}),
      ...(params.observableNames ? { observable_names: params.observableNames } : {}),
      ...(params.maxScanPts !== undefined ? { max_scan_pts: params.maxScanPts } : {}),
      ...(params.maxEvents !== undefined ? { max_events: params.maxEvents } : {}),
      ...(params.maxSimSteps !== undefined ? { max_sim_steps: params.maxSimSteps } : {}),
      ...(params.maxSpecies !== undefined ? { max_species: params.maxSpecies } : {}),
      ...(params.maxReactions !== undefined ? { max_reactions: params.maxReactions } : {}),
      ...(params.maxIterations !== undefined ? { max_iterations: params.maxIterations } : {}),
    });
    if (!response.ok || response.status === 'failed' || response.status === 'unsupported') {
      throw new Error(formatBng3HostError(response));
    }
    return mapParameterScanResponse(response, buffers);
  } finally {
    client.releaseHandle(opened.session_handle);
  }
}

export async function exportTextWithBng3(
  params: {
    bnglSource: string;
    sourceName?: string;
    format: SessionTextExportFormat;
    outputFormat?: 'gml' | 'json';
    generateNetwork?: boolean;
    maxSpecies?: number;
    maxReactions?: number;
    maxIterations?: number;
    parameterOverrides?: Record<string, number>;
    speciesOverrides?: Record<string, number>;
    compartmentOverrides?: Record<string, number>;
  },
  loadOptions?: Bng3LoadOptions,
): Promise<string> {
  const client = await getBng3Client('bng3_finite', loadOptions);
  const opened = client.sessionOpen({
    bngl_source: params.bnglSource,
    source_name: params.sourceName ?? 'inline.bngl',
    ...(params.parameterOverrides ? { parameter_overrides: params.parameterOverrides } : {}),
    ...(params.speciesOverrides ? { species_overrides: params.speciesOverrides } : {}),
    ...(params.compartmentOverrides ? { compartment_overrides: params.compartmentOverrides } : {}),
  });
  if (!opened.ok || !opened.session_handle) {
    throw new Error(formatBng3HostError(opened));
  }
  try {
    const needsNetwork =
      params.generateNetwork ??
      (params.format === 'net' ||
        params.format === 'rinf' ||
        params.format === 'reaction_network' ||
        params.format === 'process');
    if (needsNetwork) {
      const netResp = client.sessionGenerateNetwork({
        session_handle: opened.session_handle,
        ...(params.maxSpecies !== undefined ? { max_species: params.maxSpecies } : {}),
        ...(params.maxReactions !== undefined ? { max_reactions: params.maxReactions } : {}),
        ...(params.maxIterations !== undefined ? { max_iterations: params.maxIterations } : {}),
      });
      if (!netResp.ok) {
        throw new Error(formatBng3HostError(netResp));
      }
    }
    const { response, buffers } = client.sessionExportText({
      session_handle: opened.session_handle,
      format: params.format,
      ...(params.outputFormat ? { output_format: params.outputFormat } : {}),
    });
    if (!response.ok) {
      throw new Error(formatBng3HostError(response));
    }
    const textBuf = buffers.get('text');
    if (typeof textBuf === 'string') return textBuf;
    for (const buf of buffers.values()) {
      if (typeof buf === 'string') return buf;
    }
    return response.text ?? '';
  } finally {
    client.releaseHandle(opened.session_handle);
  }
}

export class Bng3UnsupportedSbmlError extends Error {
  public readonly code: string;
  public readonly status: string;
  public readonly unsupportedPackages: string[];
  public readonly nativeRouteHint?: string;
  public readonly diagnostics: Bng3Diagnostic[];

  constructor(response: Pick<SbmlToBnglResponse, 'status' | 'error' | 'diagnostics' | 'unsupported_packages' | 'native_route_hint'>) {
    const baseMsg = response.error?.message || 'SBML construct is unsupported in browser WASM';
    const hintSuffix = response.native_route_hint
      ? ` Native Python route: ${response.native_route_hint}`
      : '';
    super(`${baseMsg}${hintSuffix}`);
    this.name = 'Bng3UnsupportedSbmlError';
    this.code = response.error?.code || 'UNSUPPORTED_SBML_FEATURE';
    this.status = response.status;
    this.unsupportedPackages = [...(response.unsupported_packages ?? [])];
    this.nativeRouteHint = response.native_route_hint;
    this.diagnostics = [...(response.diagnostics ?? [])];
  }
}

export interface Bng3SbmlImportResult {
  bnglSource: string;
  warnings: string[];
  diagnostics: Bng3Diagnostic[];
  provenance: Bng3Provenance;
}

export async function sbmlToBnglWithBng3(
  params: {
    sbmlXml: string;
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
  loadOptions?: Bng3LoadOptions,
): Promise<Bng3SbmlImportResult> {
  const client = await getBng3Client('bng3_interchange', loadOptions);
  const options: SbmlToBnglOptions = {
    ...(params.atomize !== undefined ? { atomize: params.atomize } : {}),
    ...(params.sourceName ? { source_name: params.sourceName } : {}),
    ...(params.bng2Dialect !== undefined ? { bng2_dialect: params.bng2Dialect } : {}),
    ...(params.allowLossy !== undefined ? { allow_lossy: params.allowLossy } : {}),
    ...(params.useId !== undefined ? { use_id: params.useId } : {}),
    ...(params.annotation !== undefined ? { annotation: params.annotation } : {}),
    ...(params.tEnd !== undefined ? { t_end: params.tEnd } : {}),
    ...(params.nSteps !== undefined ? { n_steps: params.nSteps } : {}),
    ...(params.actions !== undefined ? { actions: params.actions } : {}),
    ...(params.replaceLocParams !== undefined ? { replace_loc_params: params.replaceLocParams } : {}),
  };
  const { response, buffers } = client.sbmlToBngl({
    sbml_xml: params.sbmlXml,
    ...(Object.keys(options).length > 0 ? { options } : {}),
  });
  if (!response.ok || response.status === 'failed' || response.status === 'unsupported') {
    if (
      response.status === 'unsupported' ||
      response.native_route_hint ||
      (response.unsupported_packages && response.unsupported_packages.length > 0)
    ) {
      throw new Bng3UnsupportedSbmlError(response);
    }
    throw new Error(formatBng3HostError(response));
  }
  const bufBngl = buffers.get('bngl');
  const bnglSource = response.bngl_source ?? (typeof bufBngl === 'string' ? bufBngl : '');
  if (!bnglSource.trim()) {
    throw new Error('BNG3 sbml_to_bngl returned empty BNGL source');
  }
  return {
    bnglSource,
    warnings: [...(response.warnings ?? [])],
    diagnostics: [...(response.diagnostics ?? [])],
    provenance: response.provenance,
  };
}

export interface Bng3InterchangeExportResult {
  format: Bng3InterchangeExportFormat | string;
  text: string;
  files: Bng3ExportArchiveFile[];
  warnings: string[];
  diagnostics: Bng3Diagnostic[];
  provenance: Bng3Provenance;
}

export async function bnglToExportWithBng3(
  params: {
    bnglSource: string;
    sourceName?: string;
    format: Bng3InterchangeExportFormat;
    parameterOverrides?: Record<string, number>;
    speciesOverrides?: Record<string, number>;
    compartmentOverrides?: Record<string, number>;
    options?: Record<string, unknown>;
  },
  loadOptions?: Bng3LoadOptions,
): Promise<Bng3InterchangeExportResult> {
  const client = await getBng3Client('bng3_interchange', loadOptions);
  const { response, buffers } = client.bnglToExport({
    bngl_source: params.bnglSource,
    source_name: params.sourceName ?? 'model.bngl',
    format: params.format,
    ...(params.parameterOverrides ? { parameter_overrides: params.parameterOverrides } : {}),
    ...(params.speciesOverrides ? { species_overrides: params.speciesOverrides } : {}),
    ...(params.compartmentOverrides ? { compartment_overrides: params.compartmentOverrides } : {}),
    ...(params.options ? { options: params.options } : {}),
  });
  if (!response.ok || response.status === 'failed' || response.status === 'unsupported') {
    throw new Error(formatBng3HostError(response));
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
  return {
    format: response.format,
    text,
    files: [...(response.files ?? [])],
    warnings: [...(response.warnings ?? [])],
    diagnostics: [...(response.diagnostics ?? [])],
    provenance: response.provenance,
  };
}

export interface Bng3AnalyzeResult<TResult extends Record<string, unknown> = Record<string, unknown>> {
  analysis: Bng3AnalysisKind | string;
  result: TResult;
  warnings: string[];
  diagnostics: Bng3Diagnostic[];
  provenance: Bng3Provenance;
}

export async function analyzeWithBng3<
  TResult extends Record<string, unknown> = Record<string, unknown>,
>(
  params: {
    analysis: Bng3AnalysisKind | string;
    bnglSource?: string;
    sourceName?: string;
    parameterOverrides?: Record<string, number>;
    speciesOverrides?: Record<string, number>;
    compartmentOverrides?: Record<string, number>;
    options?: Record<string, unknown>;
  },
  loadOptions?: Bng3LoadOptions,
): Promise<Bng3AnalyzeResult<TResult>> {
  const client = await getBng3Client('bng3_interchange', loadOptions);
  const { response, buffers } = client.analyze<TResult>({
    analysis: params.analysis,
    ...(params.bnglSource !== undefined ? { bngl_source: params.bnglSource } : {}),
    ...(params.sourceName ? { source_name: params.sourceName } : {}),
    ...(params.parameterOverrides ? { parameter_overrides: params.parameterOverrides } : {}),
    ...(params.speciesOverrides ? { species_overrides: params.speciesOverrides } : {}),
    ...(params.compartmentOverrides ? { compartment_overrides: params.compartmentOverrides } : {}),
    ...(params.options ? { options: params.options } : {}),
  });
  if (!response.ok || response.status === 'failed' || response.status === 'unsupported') {
    throw new Error(formatBng3HostError(response));
  }
  let result = response.result;
  if (!result) {
    const raw = buffers.get('result');
    if (typeof raw === 'string' && raw.trim()) {
      result = JSON.parse(raw) as TResult;
    }
  }
  if (!result) {
    throw new Error(`BNG3 analyze('${params.analysis}') returned empty result`);
  }
  return {
    analysis: response.analysis,
    result,
    warnings: [...(response.warnings ?? [])],
    diagnostics: [...(response.diagnostics ?? [])],
    provenance: response.provenance,
  };
}

export interface RetainedSessionState {
  bnglSource: string;
  sourceName?: string;
  parameterOverrides?: Record<string, number>;
  speciesOverrides?: Record<string, number>;
  compartmentOverrides?: Record<string, number>;
  actions?: SessionUpdateAction[];
}

/**
 * Worker-side persistent BNG3 session holder with automatic handle lifecycle.
 */
export class Bng3WorkerSessionManager {
  private sessions = new Map<number, {
    handle: number;
    state: RetainedSessionState;
  }>();
  private nextClientId = 1;

  public async open(
    state: RetainedSessionState,
    loadOptions?: Bng3LoadOptions,
  ): Promise<{ clientSessionId: number; open: SessionOpenResponse; validate: SessionValidateResponse }> {
    const client = await getBng3Client('bng3_finite', loadOptions);
    const open = client.sessionOpen({
      bngl_source: state.bnglSource,
      source_name: state.sourceName ?? 'inline.bngl',
      ...(state.parameterOverrides ? { parameter_overrides: state.parameterOverrides } : {}),
      ...(state.speciesOverrides ? { species_overrides: state.speciesOverrides } : {}),
      ...(state.compartmentOverrides ? { compartment_overrides: state.compartmentOverrides } : {}),
    });
    if (!open.ok || !open.session_handle) {
      throw new Error(formatBng3HostError(open));
    }
    const validate = client.sessionValidate({ session_handle: open.session_handle });
    const clientSessionId = this.nextClientId++;
    this.sessions.set(clientSessionId, {
      handle: open.session_handle,
      state: {
        bnglSource: state.bnglSource,
        sourceName: state.sourceName,
        parameterOverrides: state.parameterOverrides ? { ...state.parameterOverrides } : undefined,
        speciesOverrides: state.speciesOverrides ? { ...state.speciesOverrides } : undefined,
        compartmentOverrides: state.compartmentOverrides ? { ...state.compartmentOverrides } : undefined,
        actions: state.actions ? [...state.actions] : undefined,
      },
    });
    return { clientSessionId, open, validate };
  }

  public async update(
    clientSessionId: number,
    updates: Partial<Omit<RetainedSessionState, 'bnglSource' | 'sourceName'>>,
    loadOptions?: Bng3LoadOptions,
  ): Promise<SessionUpdateResponse> {
    const entry = this.sessions.get(clientSessionId);
    if (!entry) {
      throw new Error(`BNG3 worker session ${clientSessionId} not found`);
    }
    const client = await getBng3Client('bng3_finite', loadOptions);
    const resp = client.sessionUpdate({
      session_handle: entry.handle,
      ...(updates.parameterOverrides ? { parameter_overrides: updates.parameterOverrides } : {}),
      ...(updates.speciesOverrides ? { species_overrides: updates.speciesOverrides } : {}),
      ...(updates.compartmentOverrides ? { compartment_overrides: updates.compartmentOverrides } : {}),
      ...(updates.actions ? { actions: updates.actions } : {}),
    });
    if (!resp.ok) {
      throw new Error(formatBng3HostError(resp));
    }
    if (updates.parameterOverrides) {
      entry.state.parameterOverrides = { ...entry.state.parameterOverrides, ...updates.parameterOverrides };
    }
    if (updates.speciesOverrides) {
      entry.state.speciesOverrides = { ...entry.state.speciesOverrides, ...updates.speciesOverrides };
    }
    if (updates.compartmentOverrides) {
      entry.state.compartmentOverrides = { ...entry.state.compartmentOverrides, ...updates.compartmentOverrides };
    }
    if (updates.actions) {
      entry.state.actions = [...(entry.state.actions ?? []), ...updates.actions];
    }
    return resp;
  }

  public getEntry(clientSessionId: number): { handle: number; state: RetainedSessionState } | undefined {
    return this.sessions.get(clientSessionId);
  }

  public async release(clientSessionId: number, loadOptions?: Bng3LoadOptions): Promise<void> {
    const entry = this.sessions.get(clientSessionId);
    if (!entry) return;
    this.sessions.delete(clientSessionId);
    try {
      const client = await getBng3Client('bng3_finite', loadOptions);
      client.releaseHandle(entry.handle);
    } catch {
      // Ignore release failure if worker/module already closed
    }
  }

  public clear(): void {
    this.sessions.clear();
  }
}
