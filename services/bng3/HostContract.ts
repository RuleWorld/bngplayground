/**
 * HostContract.ts — Strictly typed TypeScript mirror of BNG3 Host C ABI v1 (0x00010000).
 *
 * Canonical wire contract shared across:
 *   - Upstream BNG3 C++ host modules (`cpp/host/host_abi.h`)
 *   - Pinned release manifest (`bng3-wasm-manifest.json`)
 *   - Playground Web Worker & Node loaders (`services/bng3Loader.ts`, `Bng3HostClient`)
 *
 * All wire JSON keys use snake_case matching `cpp/host/host_abi.h`.
 */

export const BNG_HOST_ABI_MAJOR = 1 as const;
export const BNG_HOST_ABI_MINOR = 0 as const;
export const BNG_HOST_ABI_VERSION = 0x00010000 as const;

export const BNG_HOST_MANIFEST_SCHEMA_VERSION = '1.0.0' as const;

export const BNG_HOST_FIRING_LOG_RECORD_BYTES = 16 as const;
export const BNG_HOST_UNATTRIBUTED_RULE_INDEX = 0xffffffff as const;

export const BNG_HOST_ERR_OK = 0 as const;
export const BNG_HOST_ERR_INVALID_CTX = -1 as const;
export const BNG_HOST_ERR_INVALID_HANDLE = -2 as const;
export const BNG_HOST_ERR_INVALID_ARG = -3 as const;
export const BNG_HOST_ERR_INVALID_BUFFER = -4 as const;
export const BNG_HOST_ERR_OUT_OF_RANGE = -5 as const;
export const BNG_HOST_ERR_INTERNAL = -6 as const;

export type BngHostReturnCode =
  | typeof BNG_HOST_ERR_OK
  | typeof BNG_HOST_ERR_INVALID_CTX
  | typeof BNG_HOST_ERR_INVALID_HANDLE
  | typeof BNG_HOST_ERR_INVALID_ARG
  | typeof BNG_HOST_ERR_INVALID_BUFFER
  | typeof BNG_HOST_ERR_OUT_OF_RANGE
  | typeof BNG_HOST_ERR_INTERNAL;

export interface BngHostLimits {
  max_species: number;
  max_reactions: number;
  max_iterations: number;
  max_sim_steps: number;
  max_events: number;
  max_firing_events: number;
  max_scan_pts: number;
}

export const BNG_HOST_DEFAULT_LIMITS: Readonly<BngHostLimits> = {
  max_species: 50_000,
  max_reactions: 200_000,
  max_iterations: 200,
  max_sim_steps: 1_000_000,
  max_events: 2_000_000,
  max_firing_events: 100_000,
  max_scan_pts: 5_000,
};

/** Low-level Emscripten / WASM exports shared by all BNG3 hosted modules. */
export interface BngHostEmscriptenModule {
  _bng_host_abi(): number;
  _bng_host_open(): number;
  _bng_host_call(
    ctx: number,
    reqPtr: number,
    reqLen: number,
    outRespHandlePtr: number,
  ): BngHostReturnCode | number;
  _bng_host_buffer_size(
    ctx: number,
    respHandle: number,
    bufIdx: number,
    outBytesPtr: number,
  ): BngHostReturnCode | number;
  _bng_host_copy(
    ctx: number,
    respHandle: number,
    bufIdx: number,
    offset: number,
    dstPtr: number,
    n: number,
  ): BngHostReturnCode | number;
  _bng_host_release(ctx: number, handle: number): BngHostReturnCode | number;
  _bng_host_close(ctx: number): void;
  _bng_host_alloc(n: number): number;
  _bng_host_free(ptr: number): void;
  HEAPU8: Uint8Array;
  HEAPU32: Uint32Array;
  HEAPF64: Float64Array;
}

export type Bng3WasmFactory = (
  moduleOverrides?: Record<string, unknown>,
) => Promise<BngHostEmscriptenModule>;

export type BngHostModuleKind = 'bng3_finite' | 'bng3_nf' | 'bng3_interchange';

export type Bng3EngineCore =
  | 'cvode'
  | 'cvode_sparse'
  | 'rk4'
  | 'euler'
  | 'ssa'
  | 'pla'
  | 'psa'
  | 'nfcore'
  | 'nfnext'
  | 'interchange'
  | 'none';

export type Bng3ResponseStatus =
  | 'complete'
  | 'stopped'
  | 'limit'
  | 'yield'
  | 'unsupported'
  | 'cancelled'
  | 'failed';

export type Bng3FailureStage =
  | 'transport'
  | 'capability'
  | 'parse'
  | 'compile'
  | 'expansion'
  | 'simulation'
  | 'interchange'
  | 'analysis';

export type Bng3TruncationReason =
  | 'maxEvents'
  | 'maxSimSteps'
  | 'maxFiringEvents'
  | 'maxSpecies'
  | 'maxReactions'
  | 'maxIterations'
  | 'maxScanPts'
  | 'stop_if'
  | 'steady_state'
  | string;

export interface Bng3Provenance {
  network_free: boolean;
  engine_core: Bng3EngineCore | string;
  xml_bypassed: boolean;
  /** Must always be false in BNG3 production execution (no silent TS/SSA fallback). */
  fallback_used: boolean;
  truncated: boolean;
  truncation_reason: Bng3TruncationReason | null;
  last_valid_time: number | null;
  phases_executed: number;
  phases_requested: number;
  bng3_commit: string;
  abi_version: number;
  module: BngHostModuleKind;
  solver: string;
  seed?: number | null;
}

export type Bng3BufferDtype =
  | 'f64_le'
  | 'u32_le'
  | 'i32_le'
  | 'f64_u32_pairs'
  | 'utf8';

export type Bng3BufferLayout = 'contiguous' | 'column_major';

export type Bng3BufferName =
  | 'time'
  | 'species'
  | 'observables'
  | 'functions'
  | 'firing_log'
  | 'scan_grid'
  | 'scan_status'
  | 'values'
  | 'text'
  | 'sbml'
  | 'net'
  | 'bngl'
  | 'graph';

export interface Bng3BufferDescriptor {
  index: number;
  name: Bng3BufferName | string;
  role?: Bng3BufferName | string;
  dtype: Bng3BufferDtype;
  layout: Bng3BufferLayout;
  rows: number;
  cols: number;
  headers: string[];
}

export interface Bng3FiringLogEntry {
  time: number;
  reaction_index: number;
  rule_index?: number;
}

export interface Bng3Diagnostic {
  severity: 'info' | 'warning' | 'error';
  code?: string;
  stage?: Bng3FailureStage | string;
  message: string;
  line?: number;
  column?: number;
  entity?: string;
}

export interface Bng3HostError {
  stage: Bng3FailureStage | string;
  code: string;
  message: string;
}

export interface Bng3TerminalState {
  time: number;
  species_names: string[];
  species_concentrations: number[];
  observable_names: string[];
  observable_values: number[];
}

export interface Bng3PhaseSummary {
  phase_index: number;
  suffix: string;
  continue: boolean;
  method: 'ode' | 'ssa' | 'nf' | 'nfsim' | 'pla' | 'psa' | string;
  solver: string;
  t_start: number;
  t_end: number;
  sample_count: number;
  row_start: number;
  row_count: number;
  truncated: boolean;
  truncation_reason: Bng3TruncationReason | null;
  last_valid_time: number | null;
  seed?: number | null;
}

/* =========================================================================
 * ActionYield Cross-Module Coordination Contract
 * ========================================================================= */

export type ActionYieldStatus =
  | 'COMPLETED'
  | 'YIELD_NF_PHASE'
  | 'YIELD_INTERCHANGE_OP';

export interface ActionYieldCompleted {
  status: 'COMPLETED';
}

export interface ActionYieldNfPhaseOptions {
  method: 'nf' | 'nfsim';
  engine?: 'nfcore' | 'nfnext' | 'auto';
  t_start: number;
  t_end: number;
  n_steps: number;
  seed?: number;
  max_events?: number;
  max_sim_steps?: number;
  utl?: number;
  gml?: number;
  cb?: boolean;
  equil?: number;
  continue?: boolean;
  suffix?: string;
}

export interface ActionYieldNfPhase {
  status: 'YIELD_NF_PHASE';
  yield_id: string;
  session_handle: number;
  phase_index: number;
  action_index: number;
  action_name: string;
  target_module: 'bng3_nf';
  bngl_source: string;
  parameter_overrides: Record<string, number>;
  species_overrides: Record<string, number>;
  compartment_overrides?: Record<string, number>;
  phase_options: ActionYieldNfPhaseOptions;
}

export type Bng3InterchangeExportFormat =
  | 'sbml'
  | 'sbml_multi'
  | 'sedml'
  | 'ode'
  | 'omex'
  | 'net'
  | 'bngl';

export interface ActionYieldInterchangeOp {
  status: 'YIELD_INTERCHANGE_OP';
  yield_id: string;
  session_handle: number;
  phase_index: number;
  action_index: number;
  action_name: string;
  target_module: 'bng3_interchange';
  bngl_source: string;
  parameter_overrides: Record<string, number>;
  species_overrides: Record<string, number>;
  format: Bng3InterchangeExportFormat | string;
  options?: Record<string, unknown>;
}

export type ActionYield =
  | ActionYieldCompleted
  | ActionYieldNfPhase
  | ActionYieldInterchangeOp;

/* =========================================================================
 * Request Payloads (UTF-8 JSON passed to bng_host_call)
 * ========================================================================= */

export interface HelloRequest {
  op: 'hello';
}

export interface SessionOpenRequest {
  op: 'session_open';
  bngl_source: string;
  source_name?: string;
  parameter_overrides?: Record<string, number>;
  species_overrides?: Record<string, number>;
  compartment_overrides?: Record<string, number>;
}

export interface SessionValidateRequest {
  op: 'session_validate';
  session_handle?: number;
  bngl_source?: string;
  source_name?: string;
}

export type SessionUpdateActionOp =
  | 'setParameter'
  | 'saveParameters'
  | 'resetParameters'
  | 'setConcentration'
  | 'addConcentration'
  | 'saveConcentrations'
  | 'resetConcentrations'
  | 'setVolume'
  | 'setOption'
  | 'substanceUnits';

export interface SessionUpdateAction {
  op: SessionUpdateActionOp;
  name?: string;
  value?: number | string;
  label?: string;
}

export interface SessionUpdateRequest {
  op: 'session_update';
  session_handle: number;
  parameter_overrides?: Record<string, number>;
  species_overrides?: Record<string, number>;
  compartment_overrides?: Record<string, number>;
  actions?: SessionUpdateAction[];
}

export interface SessionGenerateNetworkRequest {
  op: 'session_generate_network';
  session_handle: number;
  max_species?: number;
  max_reactions?: number;
  max_iterations?: number;
  max_agg?: number;
  max_stoich?: number | Record<string, number>;
}

export type FinitePhaseOptions = {
  method?: 'default' | 'ode' | 'ssa' | 'pla' | 'psa';
  solver?: 'auto' | 'cvode' | 'cvode_sparse' | 'rk4' | 'euler';
  t_start?: number;
  t_end: number;
  rtol?: number;
  atol?: number;
  sparse?: boolean;
  seed?: number;
  max_events?: number;
  max_sim_steps?: number;
  max_num_steps?: number;
  stop_if?: string;
  steady_state?: boolean;
  steady_state_tol?: number;
  poplevel?: number;
  continue?: boolean;
  print_functions?: boolean;
  suffix?: string;
} & (
  // BNG3 gives n_steps precedence, silently discarding simultaneous sample_times.
  | { n_steps: number; sample_times?: never }
  | { sample_times: number[]; n_steps?: never }
);

export interface SessionRunActionsRequest {
  op: 'session_run_actions';
  session_handle: number;
  mode?: 'authored' | 'one_phase';
  phase_options?: FinitePhaseOptions;
  include_species_data?: boolean;
  include_expanded_network?: boolean;
  record_firings?: boolean;
  max_firing_events?: number;
  max_events?: number;
  max_sim_steps?: number;
  max_species?: number;
  max_reactions?: number;
  max_iterations?: number;
  max_agg?: number;
}

export interface SessionResumeRequest {
  op: 'session_resume';
  session_handle: number;
  yield_id: string;
  ok: boolean;
  completed: boolean;
  truncated: boolean;
  truncation_reason?: Bng3TruncationReason | null;
  last_valid_time?: number | null;
  final_observables?: Record<string, number>;
  final_species?: Record<string, number>;
  error?: Bng3HostError;
}

export interface SessionEvalObservableRequest {
  op: 'session_eval_observable';
  session_handle: number;
  pattern: string;
  observable_type?: 'Molecules' | 'Species';
  evaluate_trajectory?: boolean;
}

export interface SessionParameterScanAxis {
  name: string;
  values: number[];
}

export interface SessionParameterScanRequest {
  op: 'session_parameter_scan';
  session_handle: number;
  parameters: SessionParameterScanAxis[];
  mode?: 'authored' | 'one_phase';
  phase_options?: FinitePhaseOptions;
  reset_state?: boolean;
  steady_state?: boolean;
  observable_names?: string[];
  max_scan_pts?: number;
  max_events?: number;
  max_sim_steps?: number;
  max_species?: number;
  max_reactions?: number;
  max_iterations?: number;
  max_agg?: number;
}

export type SessionTextExportFormat =
  | 'bngl'
  | 'net'
  | 'contactmap'
  | 'regulatory'
  | 'rinf'
  | 'reaction_network'
  | 'process';

export interface SessionExportTextRequest {
  op: 'session_export_text';
  session_handle: number;
  format: SessionTextExportFormat;
}

export interface NfRunRequest {
  op: 'nf_run';
  bngl_source: string;
  source_name?: string;
  engine?: 'nfcore' | 'nfnext' | 'auto';
  parameter_overrides?: Record<string, number>;
  species_overrides?: Record<string, number>;
  compartment_overrides?: Record<string, number>;
  t_start?: number;
  t_end: number;
  n_steps: number;
  seed?: number;
  utl?: number;
  gml?: number;
  cb?: boolean;
  equil?: number;
  max_events?: number;
  max_sim_steps?: number;
  continue?: boolean;
  binary_output?: boolean;
}

export interface SbmlToBnglOptions {
  atomize?: boolean;
  source_name?: string;
  bng2_dialect?: boolean;
  allow_lossy?: boolean;
  use_id?: boolean;
  annotation?: boolean;
  t_end?: number;
  n_steps?: number;
  actions?: string;
  replace_loc_params?: boolean;
}

export interface SbmlToBnglRequest {
  op: 'sbml_to_bngl';
  sbml_xml: string;
  options?: SbmlToBnglOptions;
}

export interface BnglToExportRequest {
  op: 'bngl_to_export';
  bngl_source: string;
  source_name?: string;
  format: Bng3InterchangeExportFormat;
  parameter_overrides?: Record<string, number>;
  species_overrides?: Record<string, number>;
  compartment_overrides?: Record<string, number>;
  options?: Record<string, unknown>;
}

export type Bng3AnalysisKind =
  | 'crnt'
  | 'fim'
  | 'flux'
  | 'bifurcation_stability'
  | 'network_metrics'
  | 'lna'
  | 'nca'
  | 'fit_parameters'
  | 'profile_likelihood'
  | 'abc_smc'
  | 'sobol'
  | 'temporal_it'
  | 'conservation_laws'
  | 'stiffness';

export interface AnalyzeRequest {
  op: 'analyze';
  analysis: Bng3AnalysisKind | string;
  bngl_source?: string;
  source_name?: string;
  parameter_overrides?: Record<string, number>;
  species_overrides?: Record<string, number>;
  compartment_overrides?: Record<string, number>;
  options?: Record<string, unknown>;
}

export type Bng3HostRequest =
  | HelloRequest
  | SessionOpenRequest
  | SessionValidateRequest
  | SessionUpdateRequest
  | SessionGenerateNetworkRequest
  | SessionRunActionsRequest
  | SessionResumeRequest
  | SessionEvalObservableRequest
  | SessionParameterScanRequest
  | SessionExportTextRequest
  | NfRunRequest
  | SbmlToBnglRequest
  | BnglToExportRequest
  | AnalyzeRequest;

/* =========================================================================
 * Response Buffer-0 Envelopes
 * ========================================================================= */

export interface Bng3HostResponseBase {
  ok: boolean;
  status: Bng3ResponseStatus;
  op: string;
  abi_version: number;
  session_handle?: number;
  yield?: ActionYield;
  buffers: Bng3BufferDescriptor[];
  warnings: string[];
  diagnostics: Bng3Diagnostic[];
  error?: Bng3HostError;
  provenance: Bng3Provenance;
}

export interface HelloResponse extends Bng3HostResponseBase {
  op: 'hello';
  bng3_version: string;
  bng3_commit: string;
  module_kind: BngHostModuleKind;
  target: 'wasm32-emscripten' | 'native';
  capabilities: string[];
  limits: BngHostLimits;
}

export interface SessionOpenParameterInfo {
  name: string;
  value: number;
  expression?: string;
}

export interface SessionOpenCompartmentInfo {
  name: string;
  dimension: number;
  volume: number;
  parent?: string;
}

export interface SessionOpenObservableInfo {
  name: string;
  type: 'Molecules' | 'Species' | string;
  patterns: string[];
}

export interface SessionOpenActionInfo {
  action_index: number;
  scope: 'model' | 'simulation_protocol' | string;
  name: string;
}

export interface SessionOpenResponse extends Bng3HostResponseBase {
  op: 'session_open';
  valid: boolean;
  parameters?: SessionOpenParameterInfo[];
  molecule_types?: string[];
  compartments?: SessionOpenCompartmentInfo[];
  observables?: SessionOpenObservableInfo[];
  seed_species_count?: number;
  reaction_rule_count?: number;
  authored_actions?: SessionOpenActionInfo[];
}

export interface SessionValidateResponse extends Bng3HostResponseBase {
  op: 'session_validate';
  valid: boolean;
  network_backend_supported?: boolean;
  nf_backend_supported?: boolean;
}

export interface SessionUpdateResponse extends Bng3HostResponseBase {
  op: 'session_update';
  parameters?: SessionOpenParameterInfo[];
  seed_species_count?: number;
  network_invalidated?: boolean;
}

export interface SessionGenerateNetworkResponse extends Bng3HostResponseBase {
  op: 'session_generate_network';
  generation_converged: boolean;
  generation_pruned_species?: boolean;
  species_count: number;
  reaction_count: number;
  observable_count: number;
  species_names: string[];
  observable_names: string[];
}

export interface SessionRunActionsResponse extends Bng3HostResponseBase {
  op: 'session_run_actions' | 'session_resume';
  sample_count?: number;
  species_count?: number;
  reaction_count?: number;
  observable_count?: number;
  final_time?: number;
  reached_requested_end?: boolean;
  species_names?: string[];
  observable_names?: string[];
  reaction_labels?: string[];
  terminal_state?: Bng3TerminalState;
  phases?: Bng3PhaseSummary[];
}

export interface SessionEvalObservableResponse extends Bng3HostResponseBase {
  op: 'session_eval_observable';
  pattern: string;
  observable_type: 'Molecules' | 'Species' | string;
  value: number;
  matching_species_count: number;
  matching_species_indices?: number[];
  matching_species_weights?: number[];
}

export interface SessionParameterScanResponse extends Bng3HostResponseBase {
  op: 'session_parameter_scan';
  dimensions: 1 | 2;
  scan_parameters: SessionParameterScanAxis[];
  point_count: number;
  observable_names: string[];
  point_errors?: Array<{ point_index: number; error: Bng3HostError }>;
}

export interface NfRunResponse extends Bng3HostResponseBase {
  op: 'nf_run';
  sample_count?: number;
  observable_count?: number;
  species_count?: number;
  final_time?: number;
  reached_requested_end?: boolean;
  observable_names?: string[];
  species_names?: string[];
  terminal_state?: Bng3TerminalState;
  event_count?: number;
}

export interface SessionExportTextResponse extends Bng3HostResponseBase {
  op: 'session_export_text';
  format: SessionTextExportFormat;
  text?: string;
}

export interface Bng3ExportArchiveFile {
  path: string;
  mime_type: string;
  content: string;
}

export interface BnglToExportResponse extends Bng3HostResponseBase {
  op: 'bngl_to_export';
  format: Bng3InterchangeExportFormat | string;
  text?: string;
  files?: Bng3ExportArchiveFile[];
}

export interface SbmlToBnglResponse extends Bng3HostResponseBase {
  op: 'sbml_to_bngl';
  bngl_source?: string;
  unsupported_packages?: string[];
  native_route_hint?: string;
}

export interface AnalyzeResponse<
  TResult extends Record<string, unknown> = Record<string, unknown>,
> extends Bng3HostResponseBase {
  op: 'analyze';
  analysis: Bng3AnalysisKind | string;
  result?: TResult;
}

/* =========================================================================
 * Pinned WASM Release Manifest Schema (bng3-wasm-manifest.json)
 * ========================================================================= */

export interface Bng3WasmArtifactDigest {
  /** Relative URL or path within the release/public bundle (e.g. "bng3_finite.mjs"). */
  path: string;
  /** Lowercase hex SHA-256 digest of the exact immutable file bytes. */
  sha256: string;
  /** Exact uncompressed byte length. */
  bytes: number;
  /** Optional gzipped byte length for R4 asset reporting. */
  gzip_bytes?: number;
}

export interface Bng3WasmManifestModuleEntry {
  js: Bng3WasmArtifactDigest;
  wasm: Bng3WasmArtifactDigest;
  capabilities: string[];
  initial_memory?: number;
  maximum_memory?: number;
}

export interface Bng3WasmManifest {
  schema_version: string;
  bng3_version: string;
  bng3_commit: string;
  abi_version: number;
  emsdk_version: string;
  ci_emsdk_pin?: string;
  sundials_tag: string;
  antlr4_version: string;
  built_at?: string;
  modules: Partial<Record<BngHostModuleKind, Bng3WasmManifestModuleEntry>>;
}

/* =========================================================================
 * Pure Validation & Binary Buffer Helpers
 * ========================================================================= */

export function isValidHexSha256(digest: string): boolean {
  return /^[0-9a-f]{64}$/.test(digest);
}

export function assertValidWasmManifest(
  manifest: unknown,
): asserts manifest is Bng3WasmManifest {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('WASM_MANIFEST_MISMATCH: manifest must be a JSON object');
  }
  const m = manifest as Partial<Bng3WasmManifest>;
  if (typeof m.schema_version !== 'string' || !m.schema_version) {
    throw new Error('WASM_MANIFEST_MISMATCH: missing schema_version');
  }
  if (m.abi_version !== BNG_HOST_ABI_VERSION) {
    throw new Error(
      `WASM_MANIFEST_MISMATCH: expected abi_version 0x${BNG_HOST_ABI_VERSION.toString(16)}, got ${String(m.abi_version)}`,
    );
  }
  if (typeof m.bng3_commit !== 'string' || !m.bng3_commit) {
    throw new Error('WASM_MANIFEST_MISMATCH: missing bng3_commit');
  }
  if (!m.modules || typeof m.modules !== 'object') {
    throw new Error('WASM_MANIFEST_MISMATCH: missing modules map');
  }
  for (const [kind, entry] of Object.entries(m.modules)) {
    if (!entry) continue;
    for (const partName of ['js', 'wasm'] as const) {
      const part = entry[partName];
      if (
        !part ||
        typeof part.path !== 'string' ||
        !isValidHexSha256(part.sha256) ||
        typeof part.bytes !== 'number' ||
        part.bytes <= 0
      ) {
        throw new Error(
          `WASM_MANIFEST_MISMATCH: invalid ${kind}.${partName} digest descriptor`,
        );
      }
    }
  }
}

export function getBufferDescriptor(
  resp: Pick<Bng3HostResponseBase, 'buffers'>,
  name: Bng3BufferName | string,
): Bng3BufferDescriptor | undefined {
  return resp.buffers.find((b) => b.name === name || b.role === name);
}

/**
 * Decodes a binary `f64_u32_pairs` buffer (`firing_log`), where each record
 * occupies 16 bytes: [f64_le time @ +0, u32_le reaction_index @ +8, u32_le rule_index @ +12].
 */
export function decodeFiringLogPairs(
  bytes: Uint8Array,
  expectedRows?: number,
): Bng3FiringLogEntry[] {
  if (bytes.byteLength % BNG_HOST_FIRING_LOG_RECORD_BYTES !== 0) {
    throw new Error(
      `firing_log byteLength=${bytes.byteLength} is not a multiple of ${BNG_HOST_FIRING_LOG_RECORD_BYTES}`,
    );
  }
  const count = bytes.byteLength / BNG_HOST_FIRING_LOG_RECORD_BYTES;
  if (expectedRows !== undefined && count !== expectedRows) {
    throw new Error(
      `firing_log record count=${count} !== descriptor rows=${expectedRows}`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Bng3FiringLogEntry[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const off = i * BNG_HOST_FIRING_LOG_RECORD_BYTES;
    const time = view.getFloat64(off, true);
    const reaction_index = view.getUint32(off + 8, true);
    const rule_index = view.getUint32(off + 12, true);
    out[i] =
      rule_index === BNG_HOST_UNATTRIBUTED_RULE_INDEX
        ? { time, reaction_index }
        : { time, reaction_index, rule_index };
  }
  return out;
}
