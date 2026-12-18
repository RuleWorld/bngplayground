export interface Example {
    id: string;
    name: string;
    description: string;
    /** Embedded code (present for bundled models, absent after lazy-loading migration). */
    code?: string;
    tags: string[];
}

export interface BNGLMoleculeType {
    name: string;
    components: string[];
    comment?: string;
}

export interface BNGLSpecies {
    name: string;
    initialConcentration: number;
    isConstant?: boolean;
    initialExpression?: string;
    line?: number;
    column?: number;
}

export interface BNGLObservable {
    type: 'molecules' | 'species' | 'counter' | string;
    name: string;
    pattern: string;
    comment?: string;
    countFilter?: number;
    countRelation?: string;
}

export interface BNGLCompartment {
    name: string;
    dimension: number;
    size: number;
    parent?: string;
    resolvedVolume?: number;
    scalingFactor?: number;
}

export interface BNGLEnergyPattern {
    name?: string;
    pattern: string;
    expression: string;
    value?: number;
}


export interface BNGLPopulationMap {
  /** Species pattern being lumped (e.g., "A(b!1).B(a!1)") */
  pattern: string;
  /** Population variable name (e.g., "P0001") */
  populationName: string;
  /** Lumping rate constant name or value */
  lumpingRate: string;
}

export interface BNGLPopulationType {
  /** Population molecule name (e.g., "P0001") */
  name: string;
  /** Components (usually empty for lumped populations) */
  components: string[];
}
export interface BNGLReaction {
    reactants: string[];
    products: string[];
    rate: string;
    rateConstant: number;
    name?: string;
    rateExpression?: string;
    isFunctionalRate?: boolean;
    propensityFactor?: number;
    degeneracy?: number;
    statFactor?: number;
    totalRate?: boolean;
    productStoichiometries?: number[];
    scalingVolume?: number;
    isArrhenius?: boolean;
    arrheniusPhi?: string;
    arrheniusEact?: string;
    arrheniusA?: string;
    isReverseArrhenius?: boolean;
    reverseArrheniusPhi?: string;
    reverseArrheniusEact?: string;
    reverseArrheniusA?: string;
    /** SBML variable species-reference coefficients preserved for direct simulation. */
    dynamicStoichiometries?: BNGLVariableStoichiometry[];
}

export interface BNGLVariableStoichiometry {
    ruleName: string;
    bnglPattern: string;
    variable: string;
    side: 'reactant' | 'product';
    fixedStoichiometry: number;
}

export interface BNGLReactionConversionFactor {
    ruleName: string;
    bnglPattern: string;
    factor: string;
}

export interface BNGLFunction {
    name: string;
    args: string[];
    expression: string;
}

/**
 * SBML event metadata preserved in BNGL comments by the Atomizer.
 *
 * BioNetGen's native language has no general trigger/event block, so the
 * importer carries the original event definition losslessly alongside the
 * executable BNGL model. The optional BNGL fields let the Playground engine
 * evaluate the event without changing the SBML identifiers or formulas that
 * are written back out.
 */
export interface BNGLEventAssignment {
  variable: string;
  math: string;
  bnglVariable?: string;
  bnglTarget?: string;
  bnglMath?: string;
  /** SBML species assignment units, used when the simulator integrates amounts. */
  bnglValueType?: 'amount' | 'concentration';
}

export interface BNGLEvent {
    id: string;
    name: string;
    trigger: string;
    delay?: string;
    useValuesFromTriggerTime: boolean;
    assignments: BNGLEventAssignment[];
    triggerInitialValue?: boolean;
    triggerPersistent?: boolean;
    priority?: string;
    bnglTrigger?: string;
    bnglDelay?: string;
    bnglPriority?: string;
    /** Native BNGL phase actions execute this narrow event; Playground must not replay it. */
    bnglExecution?: 'native' | 'playground';
}

export interface BNGLAlgebraicRule {
    /** SBML algebraic equation in BNGL-safe expression form (zero means satisfied). */
    math: string;
}

export interface ReactionRule {
    name?: string;
    reactants: string[];
    products: string[];
    literalReactants?: string[];
    literalProducts?: string[];
    rate: string;
    rateExpression?: string;
    reverseRate?: string;
    isBidirectional: boolean;
    constraints?: string[];
    deleteMolecules?: boolean;
    moveConnected?: boolean;
    matchOnce?: boolean;
    allowsIntramolecular?: boolean;
    isFunctionalRate?: boolean;
    propensityFactor?: number;
    comment?: string;
    reactionString?: string;
    totalRate?: boolean;
    isArrhenius?: boolean;
    arrheniusPhi?: string;
    arrheniusEact?: string;
    arrheniusA?: string;
    isReverseArrhenius?: boolean;
    reverseArrheniusPhi?: string;
    reverseArrheniusEact?: string;
    reverseArrheniusA?: string;
    dynamicStoichiometries?: BNGLVariableStoichiometry[];
    line?: number;
    column?: number;
}

export interface BNGLAction {
    type: string;
    args: Record<string, any>;
}

export interface ConcreteObservable {
    name: string;
    type: string;
    indices: number[];
    coefficients: number[];
    volumes: number[];
}

export interface BNGLModel {
    name?: string;
    /** Increment when mutating a cached model in place; new model objects invalidate automatically. */
    cacheRevision?: number;
    concreteObservables?: ConcreteObservable[];
    parameters: Record<string, number>;
    moleculeTypes: BNGLMoleculeType[];
    species: BNGLSpecies[];
    observables: BNGLObservable[];
    limitations?: string[];
    actions?: BNGLAction[];
    reactions: BNGLReaction[];
    reactionRules: ReactionRule[];
    compartments?: BNGLCompartment[];
    functions?: BNGLFunction[];
    /** Lossless SBML event metadata carried through Atomizer BNGL comments. */
    events?: BNGLEvent[];
    /** Lossless SBML algebraic constraints carried through Atomizer BNGL comments. */
    algebraicRules?: BNGLAlgebraicRule[];
    /** Per-species SBML conversion factors for mixed-factor reactions. */
    reactionConversionFactors?: BNGLReactionConversionFactor[];
    /** Variable species-reference coefficients preserved from SBML. */
    variableStoichiometries?: BNGLVariableStoichiometry[];
    /** SBML value units for species targets used by assignment rules. */
    speciesValueTypes?: Record<string, 'amount' | 'concentration'>;
    /** False when expansion stopped on a generation limit: `species`/`reactions` are a
     *  truncated prefix of the real network, so any trajectory from them is wrong. */
    networkComplete?: boolean;
    /** User-facing reason the network is truncated; set only when `networkComplete` is false. */
    networkWarning?: string;
    networkOptions?: {
        maxSpecies?: number;
        maxReactions?: number;
        maxAgg?: number;
        maxIter?: number;
        maxStoich?: number | Record<string, number>;
        overwrite?: boolean;
    };
    simulationOptions?: Partial<SimulationOptions>;
    simulationPhases?: SimulationPhase[];
    concentrationChanges?: ConcentrationChange[];
    parameterChanges?: ParameterChange[];
    paramExpressions?: Record<string, string>;
    energyPatterns?: BNGLEnergyPattern[];
  populationMaps?: BNGLPopulationMap[];
  populationTypes?: BNGLPopulationType[];
}

export interface SimulationPhase {
    method: 'ode' | 'ssa' | 'nf' | 'nfsim' | 'pla' | 'psa';
    t_start?: number;
    t_end: number;
    n_steps: number;
    continue?: boolean;
    atol?: number;
    rtol?: number;
    suffix?: string;
    sparse?: boolean;
    steady_state?: boolean;
    stop_if?: string;  // Boolean expression to evaluate at each step; stop if true
    print_functions?: boolean;
    utl?: number;
    gml?: number;
    equilibrate?: number;
    useAdams?: boolean;
    /** BNG2 parity: non-uniform output time points (sample_times=>[t1,t2,...]) */
    sample_times?: number[];
    /** BNG2 parity: print_CDAT=>0 suppresses species concentration columns from output */
    print_CDAT?: boolean;
    /** PSA: population threshold for ODE vs SSA partitioning (default 100) */
    poplevel?: number;
    /** Explicit random seed authored for this stochastic simulation phase. */
    seed?: number;
}

export interface ConcentrationChange {
    species: string;
    value: number | string;
    mode?: 'set' | 'add' | 'save' | 'reset';
    afterPhaseIndex: number;
    /** Optional label for saveConcentrations/resetConcentrations (BNG2 Cache semantics) */
    label?: string;
}

export interface ParameterChange {
    parameter: string;
    value: number | string;
    afterPhaseIndex: number;
    /** BNG2 parity: 'set' (default setParameter), 'save' (saveParameters), 'reset' (resetParameters) */
    mode?: 'set' | 'save' | 'reset';
    /** Optional label for saveParameters/resetParameters (BNG2 Cache semantics) */
    label?: string;
}

export interface ReactionFiringEvent {
    time: number;
    reactionIndex: number;
    ruleName?: string;
    propensity: number;
}

export interface CVODESolverStats {
    nsteps: number;
    nfevals: number;
    nlinsetups: number;
    netfails: number;
}

export interface SimulationResults {
    headers: string[];
    data: Record<string, number>[];
    dataBySuffix?: Record<string, Record<string, number>[]>;
    speciesHeaders?: string[];
    speciesData?: Record<string, number>[];
    speciesDataBySuffix?: Record<string, Record<string, number>[]>;
    expandedReactions?: BNGLReaction[];
    expandedSpecies?: BNGLSpecies[];
    ssaInfluence?: SSAInfluenceTimeSeries;
    /** Reaction firing log (only populated when recordFirings=true and method='ssa') */
    firingLog?: ReactionFiringEvent[];
    /** Dense output buffer (legacy optional field) */
    denseOutput?: unknown;
    /** Diagnostics emitted while executing preserved SBML events. */
    eventDiagnostics?: string[];
    /** Event identifiers fired during the simulation, in execution order. */
    eventFirings?: string[];
    /** CVODE diagnostics (only when collectSolverStats=true). */
    solverStats?: CVODESolverStats[];
}

/** Transferable wire representation for ordinary time-course rows. */
export interface CompactSimulationResult {
    transport: 'float64-matrix';
    headers: string[];
    rowCount: number;
    columnCount: number;
    values: ArrayBuffer;
    dataBySuffixKey?: string;
    metadata: Omit<SimulationResults, 'data' | 'dataBySuffix'>;
}

export interface SSAInfluenceData {
    ruleNames: string[];
    din_hits: number[];
    din_fluxs: number[][];
    din_start: number;
    din_end: number;
}

export interface SSAInfluenceTimeSeries {
    windows: SSAInfluenceData[];
    globalSummary: SSAInfluenceData;
}

/**
 * A handle onto the ODE system the simulator integrates: the exact right-hand
 * side closure (dy/dt = f(y)), the initial state, and species metadata. Exposed
 * so the same RHS can be integrated externally (e.g. with CVODE) and compared,
 * which is how the .ode exporter is validated.
 */
export interface OdeSystemHandle {
    rhs: (y: Float64Array, dydt: Float64Array) => void;
    y0: Float64Array;
    speciesNames: string[];
    numSpecies: number;
    /**
     * Precomputed observable projection: each observable's value is the linear
     * combination sum(coefficients[k] * y[indices[k]]). Captured so external
     * integrators (e.g. per-cell multiscale simulation) can evaluate observables
     * without re-parsing the model.
     */
    observables?: Array<{
        name: string;
        indices: Int32Array | number[];
        coefficients: Float64Array | number[];
    }>;
    /**
     * Re-parameterise the RHS in place (synchronous). Writes the given values
     * into the (cloned) model parameters and refreshes both the mass-action JIT
     * constants and the functional-rate context, so the next rhs() call uses the
     * new values. Enables parameter continuation over models with functional
     * rates / custom functions without rebuilding the whole system.
     */
    updateParameters?: (params: Record<string, number>) => void;
}

export interface SimulationOptions {
    method: 'default' | 'ode' | 'ssa' | 'nf' | 'nfsim' | 'pla' | 'psa';
    t_end: number;
    n_steps: number;
    atol?: number;
    rtol?: number;
    // `cvode` uses CVODE as the primary solver and automatically falls back to
    // Rosenbrock23 on hard CVODE failures (convergence/invalid-state guard).
    solver?: 'auto' | 'cvode' | 'cvode_auto' | 'cvode_sparse' | 'cvode_spgmr' | 'cvode_jac' | 'rosenbrock23' | 'rk45' | 'rk4' | 'webgpu_rk4';
    maxSteps?: number;
    maxStep?: number;
    steadyState?: boolean;
    steadyStateTolerance?: number;
    steadyStateWindow?: number;
    stabLimDet?: boolean;
    maxOrd?: number;
    maxNonlinIters?: number;
    nonlinConvCoef?: number;
    maxErrTestFails?: number;
    maxConvFails?: number;
    adaptiveCvodeTuning?: boolean;
    minStep?: number;
    print_functions?: boolean;
    sparse?: boolean;
    recordFromPhase?: number;
    seed?: number;
    maxIterations?: number;
    maxSpecies?: number;
    utl?: number;
    gml?: number;
    equilibrate?: number;
    memoryLimit?: number;
    verbose?: boolean;
    includeInfluence?: boolean;
    /** Include species trajectories; defaults to false to keep standard results compact. */
    includeSpeciesData?: boolean;
    /** Include expanded species/reactions; defaults to false and can be requested from a prepared worker model. */
    includeExpandedNetwork?: boolean;
    maxEvents?: number;
    /** Record individual reaction firing events for information-theoretic analysis */
    recordFirings?: boolean;
    /** Maximum firing events to record (prevents memory blowout, default: 100000) */
    maxFiringEvents?: number;
    useAdams?: boolean;
    /** PSA: population threshold for ODE vs SSA partitioning (default 100) */
    poplevel?: number;
    /** Optional callback invoked by the solver after each integration step */
    onStep?: (currentStep: number, maxSteps: number) => void;
    /** Collect native CVODE counters in the result; disabled with no stats-query overhead. */
    collectSolverStats?: boolean;
    /**
     * Test/introspection hook: when set, the simulator invokes this with the ODE
     * right-hand side it built (before integration). Does not change the normal
     * simulation path; used to expose the RHS for external integration and .ode
     * export validation.
     */
    captureOdeSystem?: (handle: OdeSystemHandle) => void;
    /** Enable Hermite dense output (continuous interpolation between steps). Default: false. */
    denseOutput?: boolean;
    /**
     * Strict functional-rate evaluation: when true, unresolved variables or
     * non-numeric (NaN) results in rate expressions throw instead of silently
     * returning 0. Intended for reference-output / CI generation so correctness
     * bugs surface loudly. Default: false.
     */
    strictFunctionalRates?: boolean;
}

export interface SerializedWorkerError {
    name?: string;
    message: string;
    stack?: string;
    details?: Record<string, unknown>;
}

export interface SharedSimulationOutputDescriptor {
    slot: number;
    runCount: number;
    rowCount: number;
    columnCount: number;
    headers: string[];
    valuesBuffer: SharedArrayBuffer;
    completionBuffer: SharedArrayBuffer;
}

export interface ExtendedError extends Error {
    stack?: string;
    cause?: unknown;
}

export interface AtomizeWorkerPayload {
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
}

export type WorkerRequest =
    | { id: number; type: 'parse'; payload: string }
    | { id: number; type: 'simulate'; payload: { model: BNGLModel; options: SimulationOptions } }
    | { id: number; type: 'cache_model'; payload: { model: BNGLModel } }
    | { id: number; type: 'release_model'; payload: { modelId: number } }
    | { id: number; type: 'get_prepared_network'; payload: { modelId: number; parameterOverrides?: Record<string, number> } }
    | { id: number; type: 'simulate'; payload: { modelId: number; parameterOverrides?: Record<string, number>; options: SimulationOptions; sharedOutput?: SharedSimulationOutputDescriptor } }
    | { id: number; type: 'generate_network'; payload: { model: BNGLModel; options?: NetworkGeneratorOptions } }
    | { id: number; type: 'atomize'; payload: string | AtomizeWorkerPayload }
    | { id: number; type: 'cancel'; payload: { targetId: number } }
    | { id: number; type: 'analyse_network'; payload: NetworkAnalysisPayload };

export type WorkerResponse =
    | { id: number; type: 'parse_success'; payload: BNGLModel }
    | { id: number; type: 'parse_error'; payload: SerializedWorkerError }
    | { id: number; type: 'atomize_success'; payload: AtomizerResult }
    | { id: number; type: 'atomize_error'; payload: SerializedWorkerError }
    | { id: number; type: 'simulate_success'; payload: SimulationResults | CompactSimulationResult }
    | { id: number; type: 'simulate_shared_success'; payload: { slot: number } }
    | { id: number; type: 'cache_model_success'; payload: { modelId: number } }
    | { id: number; type: 'worker_internal_error'; payload: SerializedWorkerError }
    | { id: number; type: 'cache_model_error'; payload: SerializedWorkerError }
    | { id: number; type: 'release_model_success'; payload: { modelId: number } }
    | { id: number; type: 'release_model_error'; payload: SerializedWorkerError }
    | { id: number; type: 'get_prepared_network_success'; payload: BNGLModel }
    | { id: number; type: 'get_prepared_network_error'; payload: SerializedWorkerError }
    | { id: number; type: 'simulate_error'; payload: SerializedWorkerError }
    | { id: number; type: 'generate_network_success'; payload: BNGLModel }
    | { id: number; type: 'generate_network_error'; payload: SerializedWorkerError }
    | { id: number; type: 'generate_network_progress'; payload: GeneratorProgress }
    | { id: number; type: 'analyse_network_success'; payload: IgraphAnalysisResult }
    | { id: number; type: 'analyse_network_error'; payload: SerializedWorkerError }
    | { id: number; type: 'progress'; payload: unknown }
    | { id: number | -1; type: 'warning'; payload: unknown };

export interface AtomizerResult {
    bngl: string;
    database: any;
    annotation: any;
    observableMap: Map<string, string>;
    log: any[];
    success: boolean;
    error?: string;
}

export interface NetworkGeneratorOptions {
    maxSpecies?: number;
    maxReactions?: number;
    maxAgg?: number;
    maxStoich?: number | Map<string, number> | Record<string, number>;
    checkInterval?: number;
    memoryLimit?: number;
    timeLimit?: number;
    maxIterations?: number;
    progressCallback?: (progress: { currentSpecies: number; totalSpecies: number; iteration: number }) => void;
    compartments?: BNGLCompartment[];
    seedConcentrationMap?: Map<string, number>;
}

export interface GeneratorProgress {
    species: number;
    reactions: number;
    iteration: number;
    memoryUsed: number;
    timeElapsed: number;
    /** Set on the final update when the network is truncated (see BNGLModel.networkWarning). */
    warning?: string;
}

export interface NetworkAnalysisPayload {
    edges: Array<{ from: number; to: number }>;
    nodeLabels: string[];
    directed: boolean;
    graphType: 'reaction' | 'molecular' | 'regulatory';
}

export interface IgraphAnalysisResult {
    nodeCount: number;
    edgeCount: number;
    nodeLabels: string[];
    graphType: 'reaction' | 'molecular' | 'regulatory';
    degree: number[];
    inDegree: number[];
    outDegree: number[];
    hubNodeIndices?: number[];
    betweenness: number[];
    closeness: number[];
    pagerank: number[];
    localClustering: number[];
    communityIds: number[];
    communityCount: number;
    modularity: number;
    globalClustering: number;
    diameter: number;
    avgPathLength: number;
    components: number;
    isConnected: boolean;
}

export interface RunBifurcationAnalysisResult {
    bifurcations: Array<{
        parameterValue: number;
        type: string;
        frequency?: number;
        criticalEigenvalues?: Array<{ re?: number; im?: number; real?: number; imag?: number }>;
    }>;
    totalPoints: number;
    stablePoints: number;
    unstablePoints: number;
    technical: string;
    biological: string;
    strategic: string;
}
