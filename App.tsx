import { Suspense, lazy, useState, useCallback, useRef, useEffect } from 'react';
import { EditorPanel } from './components/EditorPanel';
import { DesignerPanel } from './components/DesignerPanel';
import { VisualizationPanel } from './components/VisualizationPanel';
import { Header } from './components/Header';
import { StatusMessage } from './components/ui/StatusMessage';
import { bnglService } from './services/bnglService';
import { getVersionHistoryKey } from './services/versionHistoryKey';
import pinnedBng3Manifest from './src/config/bng3-wasm-manifest.json';
import { BNGLModel, SimulationOptions, SimulationResults, Status, ValidationWarning, EditorMarker } from './types';
import type { CatalogExample } from './services/modelCatalog';
import { extractParseErrorDiagnostics } from './src/utils/parseErrorMarkers';
import { resolveAutoMethod, getSimulationOptionsFromParsedModel } from './services/bngl/simulationOptions';
import { parseParametersFromCode, isNumericLiteral, stripParametersBlock } from './services/bngl/paramUtils';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { SolveCoordinator } from './src/lib/solveCoordinator';
import { useWorkspace } from './src/hooks/useWorkspace';
import { isBnglFile } from './services/workspace/types';
import { formatSimulationErrorMessage } from './services/simulationErrorFormatter';

const AboutModal = lazy(() => import('./components/AboutModal').then((m) => ({ default: m.AboutModal })));
const SimulationModal = lazy(() => import('./components/SimulationModal'));
const FileNavigator = lazy(() => import('./components/workspace/FileNavigator').then((m) => ({ default: m.FileNavigator })));

const hasSharedModelHash = () => typeof window !== 'undefined' && window.location.hash.includes('model=');
const clearSharedModelHash = () => {
  if (hasSharedModelHash()) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
};

const recordModelSnapshotAsync = (key: string, source: string, label: string) => {
  void import('./services/versionHistoryStore')
    .then(({ recordModelSnapshot }) => {
      recordModelSnapshot(key, source, label);
    })
    .catch(() => {
      // Non-fatal: version history snapshot failure must not block parse/simulation
    });
};

const normalizeCode = (value: string) => value.replace(/\r\n/g, '\n').trim();
const SBML_IMPORT_TIMEOUT_MS = 45_000;
const INITIAL_BNGL_CODE = '';

const loadedCatalogIds = new Set<string>();
const loadedModelCodeCache = new Map<string, string>();

// Slider-driven parameter edits re-solve on every frame; diagnostics are allowed to lag
// slightly behind so they never stall the plot update.
const PARAM_DIAGNOSTICS_SETTLE_MS = 200;

function App() {
  const PANEL_MAX_HEIGHT = 'calc(100vh - 120px)';

  const MIN_SPLIT_POSITION = 18; // percentage
  const MAX_SPLIT_POSITION = 82; 
  const [code, setCode] = useState<string>(INITIAL_BNGL_CODE);
  // Refs for editor/code diffing, diagnostics settling, and slider-driven re-solves
  const codeRef = useRef<string>(INITIAL_BNGL_CODE);
  const lastParsedCodeRef = useRef<string>(normalizeCode(INITIAL_BNGL_CODE));
  const paramPatchTimerRef = useRef<number | null>(null);
  const paramPatchFrameRef = useRef<number | null>(null);
  const paramSolveAbortRef = useRef<AbortController | null>(null);
  // Decides which run (full "Run" vs slider re-solve) owns the results on
  // screen, so overlapping runs cannot clobber each other's output.
  const solveCoordinatorRef = useRef(new SolveCoordinator());
  // Stable handle to the latest slider re-solve, so the memoized full-run
  // handler can replay a deferred edit without capturing a stale closure.
  const runParamSolveRef = useRef<() => void>(() => {});
  const pendingSliderChangesRef = useRef<Map<string, string>>(new Map());
  const [model, setModel] = useState<BNGLModel | null>(null);
  const [results, setResults] = useState<SimulationResults | null>(null);
  const modelRef = useRef<BNGLModel | null>(null);
  const resultsRef = useRef<SimulationResults | null>(null);
  useEffect(() => {
    modelRef.current = model;
  }, [model]);
  useEffect(() => {
    resultsRef.current = results;
  }, [results]);
  // Keep the exact source used for the completed run; later editor edits must
  // not change model provenance in a result export.
  const [completedModelSource, setCompletedModelSource] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);

  // Split Panel resizing state
  const [splitPosition, setSplitPosition] = useState(50); // percentage of screen
  const isResizingRef = useRef(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  // IDE Workspace / File Navigator state (collapsed by default on first visit)
  const [isExplorerOpen, setIsExplorerOpen] = useState(false);
  const handleWorkspaceNotice = useCallback((notice: Status) => {
    setStatus(notice);
  }, []);
  const workspace = useWorkspace({ onNotice: handleWorkspaceNotice });

  // Auto-open Explorer when a workspace becomes active
  const [prevWorkspace, setPrevWorkspace] = useState(workspace.snapshot.workspace);
  if (workspace.snapshot.workspace !== prevWorkspace) {
    setPrevWorkspace(workspace.snapshot.workspace);
    if (workspace.snapshot.workspace) {
      setIsExplorerOpen(true);
    }
  }

  // Global Cmd/Ctrl+B shortcut to toggle File Navigator
  useEffect(() => {
    const handleToggleShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setIsExplorerOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleToggleShortcut);
    return () => window.removeEventListener('keydown', handleToggleShortcut);
  }, []);

  const [isSimulating, setIsSimulating] = useState(false);
  const [isModalSimulating, setIsModalSimulating] = useState(false);
  const [currentMethod, setCurrentMethod] = useState<'ode' | 'ssa' | 'pla' | 'psa' | 'nf' | 'nfsim'>('ode');
  const [selectedSimMethod, setSelectedSimMethod] = useState<'default' | 'ode' | 'ssa' | 'pla' | 'psa' | 'nf'>('default');
  const [generationProgress, setGenerationProgress] = useState<string>('');
  const [progressStats, setProgressStats] = useState<{ species: number; reactions: number; iteration: number }>({ species: 0, reactions: 0, iteration: 0 });
  const [simulationProgress, setSimulationProgress] = useState<number | undefined>(0);
  const [simulationTime, setSimulationTime] = useState<number | undefined>(0);
  const [simulationTimeLabel, setSimulationTimeLabel] = useState<string | undefined>(undefined);
  const [simOptions, setSimOptions] = useState<SimulationOptions | null>(null);
  const [isAboutModalOpen, setIsAboutModalOpen] = useState(false);
  const [aboutFocus, setAboutFocus] = useState<string | null>(null);
  const [activeVizTab, setActiveVizTab] = useState<number>(0);
  const [validationWarnings, setValidationWarnings] = useState<ValidationWarning[]>([]);
  const [editorMarkers, setEditorMarkers] = useState<EditorMarker[]>([]);
  const [loadedModelName, setLoadedModelName] = useState<string | null>(null);
  const [loadedModelId, setLoadedModelId] = useState<string | null>(null);
  const loadedModelKeyRef = useRef<string>('untitled');
  useEffect(() => {
    loadedModelKeyRef.current = getVersionHistoryKey(loadedModelName ?? model?.name, loadedModelId);
  }, [loadedModelName, loadedModelId, model?.name]);
  const [defaultCatalogModelId, setDefaultCatalogModelId] = useState<string | null>(null);
  const [editorResetKey, setEditorResetKey] = useState<number>(0);

  useEffect(() => {
    const unsub = bnglService.onProgress((payload) => {
      const progress = payload ?? {};

      if (typeof progress.message === 'string') setGenerationProgress(progress.message);
      if (progress.species !== undefined) {
        setProgressStats(prev => ({ ...prev, species: progress.species }));
      }
      if (progress.reactions !== undefined) {
        setProgressStats(prev => ({ ...prev, reactions: progress.reactions }));
      }
      if (progress.iteration !== undefined) {
        setProgressStats(prev => ({ ...prev, iteration: progress.iteration }));
      }
      if (progress.simulationProgress !== undefined) {
        setSimulationProgress(progress.simulationProgress);
      }
      if (progress.simulationTime !== undefined) {
        setSimulationTime(progress.simulationTime);
      }
      if (typeof progress.message === 'string' && (progress.source === 'nfsim-progress' || progress.source === 'nfsim-console')) {
        // Try to extract time label for display
        const tm = progress.message.match(/(?:^|\b)Sim\s*time\s*[:=]\s*([0-9.eE+-]+)/i) ||
          progress.message.match(/\bt\s*=\s*([0-9.eE+-]+)/i);
        if (tm) setSimulationTimeLabel(tm[1]);
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    const unsub = bnglService.onWarning((payload) => {
      const warning = payload && typeof payload === 'object'
        ? (typeof (payload as { warning?: unknown }).warning === 'string'
          ? (payload as { warning: string }).warning
          : typeof (payload as { message?: unknown }).message === 'string'
            ? (payload as { message: string }).message
            : null)
        : null;

      simulationWarningRef.current = warning;
    });

    return unsub;
  }, []);

  const [editorSelection] = useState<{ startLineNumber: number; endLineNumber: number } | undefined>(undefined);
  const [viewMode, setViewMode] = useState<'code' | 'design'>('code');
  // Store designer text separately so switching modes doesn't lose content
  const [designerText, setDesignerText] = useState<string>('');
  const [designerModelName, setDesignerModelName] = useState<string | null>(null);
  const codeModelIdentityRef = useRef<{ name: string | null; id: string | null }>({ name: null, id: null });
  const designerCommittedCodeRef = useRef<boolean>(false);

  const parseAbortRef = useRef<AbortController | null>(null);
  const simulateAbortRef = useRef<AbortController | null>(null);
  const simOptionsRef = useRef<SimulationOptions | null>(null);
  const simulationWarningRef = useRef<string | null>(null);
  const preparedParameterOverridesRef = useRef<Record<string, number>>({});

  // Editor resizing support
  const [lastResized, setLastResized] = useState<number>(() => Date.now());
  const [_editorWidth, setEditorWidth] = useState(0);
  const editorContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!editorContainerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      setLastResized(Date.now());
      if (entries[0]) {
        setEditorWidth(entries[0].contentRect.width);
      }
    });
    observer.observe(editorContainerRef.current);
    return () => observer.disconnect();
  }, []);

  const handleMouseDown = useCallback(() => {
    isResizingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  const handleDesignerModelNameChange = useCallback((name: string | null) => {
    setDesignerModelName(name);
    setLoadedModelName(name);
    if (designerCommittedCodeRef.current) {
      codeModelIdentityRef.current = { name, id: null };
    }
  }, []);

  const handleViewModeChange = useCallback((mode: 'code' | 'design') => {
    if (mode === viewMode) return;
    setViewMode(mode);
    if (mode === 'design') {
      codeModelIdentityRef.current = { name: loadedModelName, id: loadedModelId };
      designerCommittedCodeRef.current = false;
      setLoadedModelId(null);
      setLoadedModelName(designerModelName);
    } else {
      setLoadedModelName(codeModelIdentityRef.current.name);
      setLoadedModelId(codeModelIdentityRef.current.id);
    }
  }, [designerModelName, loadedModelId, loadedModelName, viewMode]);

  const handleMouseUp = useCallback(() => {
    isResizingRef.current = false;
    document.body.style.cursor = 'default';
    document.body.style.userSelect = 'auto';
    setLastResized(Date.now());
  }, []);

  const mouseMoveRAF = useRef<number | null>(null);

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!isResizingRef.current) return;
    
    if (mouseMoveRAF.current) {
        cancelAnimationFrame(mouseMoveRAF.current);
    }

    mouseMoveRAF.current = requestAnimationFrame(() => {
        const rect = splitContainerRef.current?.getBoundingClientRect();
        const percentage = rect && rect.width > 0
          ? ((e.clientX - rect.left) / rect.width) * 100
          : (e.clientX / window.innerWidth) * 100;
        if (percentage < 8) setSplitPosition(5); // Collapse
        else if (percentage < MIN_SPLIT_POSITION) setSplitPosition(MIN_SPLIT_POSITION); // Enforce min width
        else if (percentage > MAX_SPLIT_POSITION) setSplitPosition(MAX_SPLIT_POSITION);
        else setSplitPosition(percentage);
    });
  }, [MIN_SPLIT_POSITION, MAX_SPLIT_POSITION]);

  useEffect(() => {
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      if (mouseMoveRAF.current) cancelAnimationFrame(mouseMoveRAF.current);
    };
  }, [handleMouseMove, handleMouseUp]);

  useEffect(() => {
    simOptionsRef.current = simOptions;
  }, [simOptions]);

  // --- Handlers (hoisted to prevent initialization errors in effects) ---

  // parse the current code or an explicitly supplied string.  the
  // optional argument is useful when callers set the code and immediately
  // want to parse the new text without waiting for React state to propagate.
  const handleParse = useCallback(async (codeOverride?: any): Promise<BNGLModel | null> => {
    setResults(null);
    setCompletedModelSource(null);
    preparedParameterOverridesRef.current = {};
    if (paramSolveAbortRef.current) {
      paramSolveAbortRef.current.abort('Model reparsed.');
      paramSolveAbortRef.current = null;
    }
    // A reparse discards every result and override, so nothing may publish or
    // replay afterwards.
    solveCoordinatorRef.current.cancel();
    if (paramPatchFrameRef.current !== null) {
      cancelAnimationFrame(paramPatchFrameRef.current);
      paramPatchFrameRef.current = null;
      pendingSliderChangesRef.current = new Map();
    }
    if (parseAbortRef.current) {
      parseAbortRef.current.abort('Parse request replaced.');
    }
    const controller = new AbortController();
    parseAbortRef.current = controller;
    // prefer the override if it's a string, otherwise use latest state value.
    // this handles cases where it's used as an onClick handler (receiving an event).
    const source = (typeof codeOverride === 'string') ? codeOverride : codeRef.current;
    if (!source.trim()) {
      setModel(null);
      setValidationWarnings([]);
      setEditorMarkers([]);
      lastParsedCodeRef.current = '';
      setStatus({
        type: 'warning',
        message: 'Editor is empty. Enter a BNGL model or click Models to load an example.',
      });
      if (parseAbortRef.current === controller) {
        parseAbortRef.current = null;
      }
      return null;
    }
    try {
      const parsedModel = await bnglService.parse(source, {
        signal: controller.signal,
        description: 'Parse BNGL model',
      });
      setModel(parsedModel);
      const [{ validateBNGLModel, validationWarningsToMarkers }, { lintBNGL, lintDiagnosticsToMarkers }] = await Promise.all([
        import('./services/modelValidation'),
        import('./services/bnglLinter'),
      ]);
      const warnings = validateBNGLModel(parsedModel);
      setValidationWarnings(warnings);
      const lintResult = lintBNGL(parsedModel, {}, source);
      const combinedMarkers = [
        ...validationWarningsToMarkers(source, warnings),
        ...lintDiagnosticsToMarkers(source, lintResult.diagnostics),
      ];
      setEditorMarkers(combinedMarkers);
      const hasValidationErrors = warnings.some((warning) => warning.severity === 'error');
      const hasLintErrors = lintResult.summary.errors > 0;
      const statusType = hasValidationErrors || hasLintErrors ? 'warning' : 'success';
      const lintIssueCount = lintResult.diagnostics.length;
      const lintSummaryMessage = lintIssueCount
        ? ` Linter: ${lintResult.summary.errors} errors, ${lintResult.summary.warnings} warnings, ${lintResult.summary.info} info.`
        : '';
      const baseMessage = hasValidationErrors
        ? 'Model parsed with validation issues. Review the warnings panel.'
        : 'Model parsed successfully!';
      lastParsedCodeRef.current = normalizeCode(source);
      const vhKey = getVersionHistoryKey(parsedModel.name || loadedModelKeyRef.current, loadedModelKeyRef.current);
      recordModelSnapshotAsync(vhKey, source, 'Parsed');
      setStatus({ type: statusType, message: `${baseMessage}${lintSummaryMessage}` });
      return parsedModel;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return null;
      }
      setModel(null);
      const message = error instanceof Error ? error.message : 'An unknown error occurred.';
      const { markers: parseMarkers, warnings: parseWarnings } = extractParseErrorDiagnostics(message, source);
      setValidationWarnings(parseWarnings);
      setEditorMarkers(parseMarkers);
      setStatus({ type: 'error', message: `Parsing failed: ${message}` });
      return null;
    } finally {
      if (parseAbortRef.current === controller) {
        parseAbortRef.current = null;
      }
    }
  }, []);

  const handleSimulate = useCallback(async (
    options: SimulationOptions,
    modelOverride?: BNGLModel,
    modelSourceOverride?: string,
  ) => {
    let targetModel = modelOverride || model;

    // Auto-parse on run when no parsed model exists or editor code has changed.
    if (!modelOverride) {
      const currentCode = normalizeCode(codeRef.current);
      if (!currentCode) {
        setStatus({
          type: 'warning',
          message: 'Editor is empty. Enter a BNGL model or click Models to load an example.',
        });
        return;
      }

      const needsParse = !targetModel || currentCode !== lastParsedCodeRef.current;

      if (needsParse) {
        const parsedModel = await handleParse(codeRef.current);
        if (!parsedModel) return;
        targetModel = parsedModel;
      }
    }

    if (!targetModel) {
      setStatus({ type: 'warning', message: 'Please parse a model before simulating.' });
      return;
    }
    // Resolve effective method first (e.g. handle 'default' -> 'nf' if model has simulate_nf)
    const effectiveMethod = resolveAutoMethod(targetModel, options.method);

    if (simulateAbortRef.current) {
      simulateAbortRef.current.abort('Simulation replaced.');
    }
    // A full run takes exclusive ownership of the screen: it aborts any
    // in-flight slider re-solve and defers later slider edits until it settles,
    // so the two cannot race to publish results.
    const coordinator = solveCoordinatorRef.current;
    const fullRunToken = coordinator.beginFullRun();
    if (paramSolveAbortRef.current) {
      paramSolveAbortRef.current.abort('Simulation replaced.');
      paramSolveAbortRef.current = null;
    }
    const controller = new AbortController();
    simulateAbortRef.current = controller;
    // eslint-disable-next-line react-hooks/immutability
    simulationWarningRef.current = null;
    const executionModelSource = modelSourceOverride ?? codeRef.current;

    setCurrentMethod(effectiveMethod);
    const runOptions: SimulationOptions = {
      ...options,
      includeSpeciesData: options.includeSpeciesData ?? false,
      includeExpandedNetwork: options.includeExpandedNetwork ?? false,
    };
    setSimOptions(runOptions);
    setIsSimulating(true);
    setIsModalSimulating(true);
    try {
      const simResults = await bnglService.simulate(targetModel, runOptions, {
        signal: controller.signal,
        description: `Simulation (${effectiveMethod})`,
      });
      // The overrides describe the model that produced the displayed results.
      // A slider edit deferred behind this run is not in them yet, so dropping
      // them here would replay the pre-edit value when it is replayed.
      if (!coordinator.hasPendingParameterEdit()) {
        preparedParameterOverridesRef.current = {};
      }
      // A newer full run may have taken over while this one awaited.
      if (!coordinator.owns(fullRunToken)) return;
      setResults(simResults);
      setCompletedModelSource(executionModelSource || null);
      if (executionModelSource) {
        const vhKey = getVersionHistoryKey(targetModel.name || loadedModelKeyRef.current, loadedModelKeyRef.current);
        recordModelSnapshotAsync(vhKey, executionModelSource, `Simulated (${effectiveMethod.toUpperCase()})`);
      }
      const simulationWarning = simulationWarningRef.current;
      if (simulationWarning) {
        setStatus({ type: 'warning', message: `Simulation (${effectiveMethod}) completed with warning: ${simulationWarning}` });
      } else {
        setStatus({
          type: 'success', message: (
            <span>
              Simulation ({effectiveMethod}) completed.&nbsp;
              Explore: <button className="underline" onClick={() => setActiveVizTab(0)}>Time Courses</button>,{' '}
              <button className="underline" onClick={() => setActiveVizTab(1)}>Network</button>
            </span>
          )
        });
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        if (coordinator.owns(fullRunToken)) {
          setResults(null);
          setCompletedModelSource(null);
        }
        return;
      }
      if (coordinator.owns(fullRunToken)) {
        setResults(null);
        setCompletedModelSource(null);
      }
      const message = error instanceof Error ? error.message : 'An unknown error occurred.';
      setStatus({ type: 'error', message: formatSimulationErrorMessage(message) });
    } finally {
      if (simulateAbortRef.current === controller) {
        simulateAbortRef.current = null;
        setIsSimulating(false);
        setIsModalSimulating(false);
      }
      const action = coordinator.endFullRun(fullRunToken);
      // A slider edit deferred behind this run still needs to be applied.
      if (action === 'restart-parameter') {
        runParamSolveRef.current();
      }
    }
  }, [model, handleParse]);

  const handleQuickRun = async () => {
    const parsedModel = await handleParse();
    if (parsedModel) {
      const opts = getSimulationOptionsFromParsedModel(parsedModel, 'default');
      await handleSimulate(opts, parsedModel);
    }
  };

  // Apply numeric parameter changes without reparsing or mutating reaction/species ASTs.
  // BNG3 session_update evaluates dependent parameters and seed concentrations in WASM.
  async function applyParameterPatch(changes: Map<string, string>, currentModel: BNGLModel | null) {
    if (!currentModel) return;
    try {
      const directOverrides: Record<string, number> = {};
      for (const [name, expression] of changes) {
        const parsed = Number(expression);
        if (Number.isFinite(parsed)) directOverrides[name] = parsed;
      }
      Object.assign(preparedParameterOverridesRef.current, directOverrides);

      // Update lightweight display parameters without patching species/reactions ASTs or bumping cacheRevision.
      const updatedModel: BNGLModel = {
        ...currentModel,
        parameters: {
          ...currentModel.parameters,
          ...directOverrides,
        },
      };
      setModel(updatedModel);

      // Validation and linting are editor-diagnostic work that is too slow to repeat on every
      // animation frame of a drag, so let them settle once the value stops moving.
      scheduleParameterDiagnostics(updatedModel);

      setStatus({ type: 'success', message: `Updated ${changes.size} parameter${changes.size === 1 ? '' : 's'} (BNG3 session_update)` });

      // If we already have simulation results and options, re-solve via BNG3 session_update without opening SimulationModal.
      if (resultsRef.current && simOptionsRef.current) {
        void runSimulationForParameterUpdate();
      }
    } catch (e) {
      console.warn('Parameter patch failed:', e);
      setStatus({ type: 'warning', message: 'Parameter update failed; consider re-parsing the model.' });
    }
  }

  // Re-run validation and lint so editor markers catch up once parameter edits stop streaming.
  const scheduleParameterDiagnostics = (targetModel: BNGLModel) => {
    if (paramPatchTimerRef.current) {
      window.clearTimeout(paramPatchTimerRef.current);
    }
    paramPatchTimerRef.current = window.setTimeout(() => {
      paramPatchTimerRef.current = null;
      const snapshotCode = codeRef.current;
      void import('./services/modelValidation')
        .then(async ({ validateBNGLModel, validationWarningsToMarkers }) => {
          const warnings = validateBNGLModel(targetModel);
          setValidationWarnings(warnings);
          try {
            const { lintBNGL, lintDiagnosticsToMarkers } = await import('./services/bnglLinter');
            const lintResult = lintBNGL(targetModel);
            setEditorMarkers([
              ...validationWarningsToMarkers(snapshotCode, warnings),
              ...lintDiagnosticsToMarkers(snapshotCode, lintResult.diagnostics),
            ]);
          } catch {
            setEditorMarkers(validationWarningsToMarkers(snapshotCode, warnings));
          }
        })
        .catch(() => {
          // Non-fatal: deferred parameter diagnostics must not block slider edits
        });
    }, PARAM_DIAGNOSTICS_SETTLE_MS);
  };

  // Latest-wins re-solve: a drag queues many parameter values, so let the in-flight solve finish
  // instead of aborting it, then run once more with the newest values.
  //
  // The coordinator owns the decision to start: it defers the solve while a
  // full run owns the screen, and hands back the newest edits when whichever
  // run was in flight settles, so an edit is never dropped on the floor.
  const runSimulationForParameterUpdate = async () => {
    const options = simOptionsRef.current;
    if (!options) return;

    const coordinator = solveCoordinatorRef.current;
    const token = coordinator.requestParameterSolve();
    // Deferred: a run already owns the screen and will replay this edit.
    if (!token) return;

    // Re-solving with an already-generated network runs in the background
    // without opening the blocking SimulationModal overlay.
    setStatus({ type: 'info', message: 'Updating simulation for parameter change...' });
    const controller = new AbortController();
    paramSolveAbortRef.current = controller;
    try {
      do {
        const overrides = { ...preparedParameterOverridesRef.current };
        const simResults = await bnglService.simulatePreparedWithOverrides(
          overrides,
          options,
          { signal: controller.signal, description: 'Simulation (parameter update)' },
        );
        // A full run may have taken over while this solve was awaiting.
        if (!coordinator.owns(token)) return;
        setResults(simResults);
        setCompletedModelSource(codeRef.current || null);
        setStatus({ type: 'success', message: 'Simulation updated for parameter change.' });
      } while (coordinator.consumePending());
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
      const message = error instanceof Error ? error.message : 'An unknown error occurred.';
      setStatus({ type: 'warning', message: `Parameter update simulation failed: ${message}` });
    } finally {
      if (paramSolveAbortRef.current === controller) {
        paramSolveAbortRef.current = null;
      }
      const action = coordinator.finishParameterSolve();
      // An edit that arrived while this solve was unwinding still needs a run.
      if (action === 'restart-parameter') {
        runParamSolveRef.current();
      }
    }
  };
  useEffect(() => {
    runParamSolveRef.current = () => { void runSimulationForParameterUpdate(); };
  });

  const loadPreparedNetwork = useCallback(async () => {
    if (!model) throw new Error('No model is available for network retrieval');
    const network = await bnglService.getPreparedNetwork(preparedParameterOverridesRef.current, {
      description: 'Load expanded network for analysis',
    });
    setResults((current) => current ? {
      ...current,
      expandedReactions: network.reactions ?? [],
      expandedSpecies: network.species ?? [],
    } : current);
  }, [model]);

  const loadSpeciesTrajectory = useCallback(async () => {
    if (!model) throw new Error('No model is available for species-level simulation data');
    if (!results) throw new Error('No completed simulation results are available');
    const options = simOptionsRef.current;
    if (!options) throw new Error('No completed simulation settings are available');
    const speciesResults = await bnglService.simulatePreparedWithOverrides(
      { ...preparedParameterOverridesRef.current },
      { ...options, includeSpeciesData: true, includeExpandedNetwork: false },
      { description: 'Load species trajectories for analysis' },
    );
    const hydratedResults = {
      ...results,
      speciesHeaders: speciesResults.speciesHeaders,
      speciesData: speciesResults.speciesData,
      speciesDataBySuffix: speciesResults.speciesDataBySuffix,
    };
    setResults((current) => current ? {
      ...current,
      speciesHeaders: speciesResults.speciesHeaders,
      speciesData: speciesResults.speciesData,
      speciesDataBySuffix: speciesResults.speciesDataBySuffix,
    } : current);
    return hydratedResults;
  }, [model, results]);

  const handleCancelSimulation = useCallback(() => {
    if (simulateAbortRef.current) {
      simulateAbortRef.current.abort('Simulation cancelled by user.');
      simulateAbortRef.current = null;
      // Network expansion and some solvers run CPU-bound loops in the worker.
      // A cancel message cannot be handled until those loops yield, so recycle
      // the worker here to make the next parse or simulation available at once.
      // This also clears worker-side prepared-model IDs before a new request.
      bnglService.restart();
    }
    if (paramPatchFrameRef.current !== null) {
      cancelAnimationFrame(paramPatchFrameRef.current);
      paramPatchFrameRef.current = null;
      pendingSliderChangesRef.current = new Map();
    }
    if (paramSolveAbortRef.current) {
      paramSolveAbortRef.current.abort('Simulation cancelled by user.');
      paramSolveAbortRef.current = null;
    }
    // Cancelling is final: neither the aborted run nor any queued slider edit
    // may publish or restart.
    solveCoordinatorRef.current.cancel();
    // Force reset state immediately when user cancels
    setIsSimulating(false);
    setIsModalSimulating(false);
    setGenerationProgress('');
    setProgressStats({ species: 0, reactions: 0, iteration: 0 });
    setStatus({ type: 'info', message: 'Simulation cancelled.' });
  }, []);

  // --- Effects and other logic ---

  // Remove the parameters block from source for equality checks

  // Called by the editor on every change. If the change is strictly numeric parameter edits
  // (nothing else changed), apply them analytically without reparsing.
  // `immediate` (parameter sliders) applies on the next animation frame so plots track the drag;
  // typed edits keep a 500ms debounce so each keystroke does not re-solve.
  const handleEditorCodeChange = useCallback((newCode: string, options?: { immediate?: boolean }) => {
    const prev = codeRef.current || '';
    // Update UI code immediately
    setCode(newCode);
    codeRef.current = newCode;
    // Propagate edit to active workspace tab (debounced serialized auto-save)
    workspace.manager.updateActiveContent(newCode);

    // Quick check: if there's no parsed model, don't attempt fast param update
    if (!model) {
      // Cancel any pending parameter patch
      if (paramPatchTimerRef.current) {
        window.clearTimeout(paramPatchTimerRef.current);
        paramPatchTimerRef.current = null;
      }
      return;
    }

    // If non-parameter blocks changed, abort fast-path
    const prevStripped = stripParametersBlock(prev);
    const newStripped = stripParametersBlock(newCode);
    if (prevStripped !== newStripped) {
      if (paramPatchTimerRef.current) {
        window.clearTimeout(paramPatchTimerRef.current);
        paramPatchTimerRef.current = null;
      }
      return; // other blocks changed
    }

    // Compare parameter maps
    const prevParams = parseParametersFromCode(prev);
    const newParams = parseParametersFromCode(newCode);

    // If sizes equal and every key either unchanged or changed to a numeric literal, we can fast-path
    const changes = new Map<string, string>();
    for (const [k, v] of newParams) {
      const prevVal = prevParams.get(k);
      if (prevVal === undefined) {
        // New parameter added - only accept if numeric literal
        if (!isNumericLiteral(v)) {
          if (paramPatchTimerRef.current) {
            window.clearTimeout(paramPatchTimerRef.current);
            paramPatchTimerRef.current = null;
          }
          return;
        }
        changes.set(k, v);
      } else if (prevVal !== v) {
        // Changed - allow only numeric literal
        if (!isNumericLiteral(v)) {
          if (paramPatchTimerRef.current) {
            window.clearTimeout(paramPatchTimerRef.current);
            paramPatchTimerRef.current = null;
          }
          return;
        }
        changes.set(k, v);
      }
    }

    // Also ensure that no params were removed (that would be a structural change requiring parse)
    for (const k of prevParams.keys()) {
      if (!newParams.has(k)) {
        if (paramPatchTimerRef.current) {
          window.clearTimeout(paramPatchTimerRef.current);
          paramPatchTimerRef.current = null;
        }
        return;
      }
    }

    if (changes.size === 0) {
      // nothing to do
      if (paramPatchTimerRef.current) {
        window.clearTimeout(paramPatchTimerRef.current);
        paramPatchTimerRef.current = null;
      }
      return;
    }

    // Drop any debounced patch: a direct slider move supersedes it.
    if (paramPatchTimerRef.current) {
      window.clearTimeout(paramPatchTimerRef.current);
      paramPatchTimerRef.current = null;
    }

    if (options?.immediate) {
      for (const [name, value] of changes) {
        pendingSliderChangesRef.current.set(name, value);
      }
      if (paramPatchFrameRef.current === null) {
        paramPatchFrameRef.current = window.requestAnimationFrame(() => {
          paramPatchFrameRef.current = null;
          const pending = pendingSliderChangesRef.current;
          pendingSliderChangesRef.current = new Map();
          if (pending.size > 0) void applyParameterPatch(pending, modelRef.current);
        });
      }
      return;
    }

    // Debounce applyParameterPatch with 500ms
    paramPatchTimerRef.current = window.setTimeout(() => {
      paramPatchTimerRef.current = null;
      applyParameterPatch(changes, model);
    }, 500);
  }, [model]);

  // Ensure the worker is terminated if the app component is ever unmounted (e.g. during HMR or tab close)
  useEffect(() => {
    return () => {
      try {
        bnglService.terminate('App unmounted');
      } catch (err) {
        // swallow errors during teardown

        console.warn('Error terminating bnglService on App unmount', err);
      }
      if (paramPatchTimerRef.current) {
        window.clearTimeout(paramPatchTimerRef.current);
        paramPatchTimerRef.current = null;
      }
      if (paramPatchFrameRef.current !== null) {
        cancelAnimationFrame(paramPatchFrameRef.current);
        paramPatchFrameRef.current = null;
      }
      pendingSliderChangesRef.current = new Map();
      if (paramSolveAbortRef.current) {
        paramSolveAbortRef.current.abort('App unmounted');
        paramSolveAbortRef.current = null;
      }
      solveCoordinatorRef.current.cancel();
    };
  }, []);

  // Keep codeRef in sync with explicit setCode calls that may come from other flows
  useEffect(() => {
    codeRef.current = code;
  }, [code]);

  // Synchronize active workspace tab switches and external disk reloads into the editor
  const [pendingWorkspaceParse, setPendingWorkspaceParse] = useState<{ key: string; content: string } | null>(null);
  const activeWorkspaceTab = workspace.activeTab;
  const [prevWorkspaceTabSync, setPrevWorkspaceTabSync] = useState<{
    id: string | null;
    content: string | null;
  }>({ id: null, content: null });

  if (!activeWorkspaceTab) {
    if (prevWorkspaceTabSync.id !== null || prevWorkspaceTabSync.content !== null) {
      setPrevWorkspaceTabSync({ id: null, content: null });
    }
  } else {
    const switchedTab = prevWorkspaceTabSync.id !== activeWorkspaceTab.id;
    const externallyReloaded =
      !switchedTab &&
      prevWorkspaceTabSync.content !== activeWorkspaceTab.content &&
      activeWorkspaceTab.content !== code;

    if (switchedTab || externallyReloaded) {
      setPrevWorkspaceTabSync({ id: activeWorkspaceTab.id, content: activeWorkspaceTab.content });
      setCode(activeWorkspaceTab.content);
      setLoadedModelName(activeWorkspaceTab.title.replace(/\.bngl$/i, ''));
      setLoadedModelId(activeWorkspaceTab.isScratch ? (activeWorkspaceTab.scratchModelId ?? null) : null);

      if (isBnglFile(activeWorkspaceTab.path) && !activeWorkspaceTab.tooLarge && activeWorkspaceTab.content.trim().length > 0) {
        setPendingWorkspaceParse({
          key: `${activeWorkspaceTab.id}:${activeWorkspaceTab.content.length}`,
          content: activeWorkspaceTab.content,
        });
      } else if (switchedTab) {
        setModel(null);
        setResults(null);
        setCompletedModelSource(null);
        setValidationWarnings([]);
        setEditorMarkers([]);
      }
    } else if (prevWorkspaceTabSync.content !== activeWorkspaceTab.content) {
      setPrevWorkspaceTabSync({ id: activeWorkspaceTab.id, content: activeWorkspaceTab.content });
    }
  }

  useEffect(() => {
    if (!pendingWorkspaceParse) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void handleParse(pendingWorkspaceParse.content);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [pendingWorkspaceParse, handleParse]);

  const handleExportWorkspaceZip = useCallback(async () => {
    const blob = await workspace.manager.exportProjectZip();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(workspace.snapshot.workspace?.name || 'bng-project').replace(/\s+/g, '_')}.zip`;
    a.click();
    URL.revokeObjectURL(url);
    setStatus({ type: 'success', message: 'Project ZIP exported.' });
  }, [workspace.manager, workspace.snapshot.workspace]);

  const handleOpenFromUrl = useCallback(async (rawUrl: string) => {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Only http(s) URLs are supported.');
      }
      const res = await fetch(parsed.toString());
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching URL`);
      }
      const text = await res.text();
      const fileName = parsed.pathname.split('/').pop() || 'remote_model.bngl';
      workspace.manager.openScratchTab({
        title: fileName,
        content: text,
      });
      setStatus({ type: 'success', message: `Loaded "${fileName}" from URL.` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setStatus({ type: 'error', message: `Could not open URL: ${message}` });
    }
  }, [workspace.manager]);

  const handleRenameActiveDocument = useCallback((newTitle: string) => {
    const active = workspace.manager.getActiveTab();
    if (active && !active.isScratch && active.path) {
      const finalName = newTitle.includes('.') ? newTitle : `${newTitle}.bngl`;
      void workspace.manager.renameEntry(active.path, finalName);
      return;
    }
    setLoadedModelName(newTitle.replace(/\.bngl$/i, ''));
  }, [workspace.manager]);

  const applyCatalogModel = useCallback(async (example: CatalogExample, options?: {
    statusMessage?: string;
  }) => {
    const { loadModelCode, setCachedCode } = await import('./services/modelLoader');
    const nextCode = example.code ?? await loadModelCode(example.id);
    setCachedCode(example.id, nextCode);
    loadedCatalogIds.add(example.id);
    loadedModelCodeCache.set(example.id, nextCode);
    setCode(nextCode);
    codeRef.current = nextCode;
    setLoadedModelId(example.id);
    setLoadedModelName(example.name);
    if (options?.statusMessage) {
      setStatus({ type: 'success', message: options.statusMessage });
    }
    return nextCode;
  }, []);

  // Load model from URL hash on startup (for shared links) or from query param (?model=...)
  useEffect(() => {
    let cancelled = false;

    console.log('[App] initializeModel effect run');

    const initializeModel = async () => {
      try {
        const { loadModelCatalog, findCatalogExampleByQuery } = await import('./services/modelCatalog');
        const catalog = await loadModelCatalog();
        if (cancelled) return;
        for (const example of catalog.examples) {
          loadedCatalogIds.add(example.id);
        }
        setDefaultCatalogModelId(catalog.defaultModelId);

        const shared = hasSharedModelHash()
          ? (await import('./src/utils/shareUrl')).getSharedModelFromUrl()
          : null;
        if (cancelled) return;
        if (shared?.code) {
          setCode(shared.code);
          codeRef.current = shared.code;

          const example = shared.modelId ? await findCatalogExampleByQuery(shared.modelId) : null;
          if (cancelled) return;

          if (example) {
            setLoadedModelId(example.id);
            setLoadedModelName(shared.name ?? example.name);
          } else {
            setLoadedModelId(null);
            setLoadedModelName(shared.name ?? null);
          }

          // Keep the shared hash in the URL so reloading or bookmarking preserves the shared model;
          // clearModelFromUrl() is called only when the user later loads a different model.
          setStatus({ type: 'success', message: 'Model loaded from shared link!' });
          await handleParse(shared.code);
          return;
        }

        const params = new URLSearchParams(window.location.search);
        const raw = params.get('model');
        if (raw) {
          const example = await findCatalogExampleByQuery(raw);
          if (cancelled) return;

          if (example) {
            try {
              const nextCode = await applyCatalogModel(example, {
                statusMessage: `Loaded ${example.name} from Model Explorer`
              });
              if (cancelled) return;
              window.history.replaceState(null, '', window.location.pathname + window.location.hash);
              await handleParse(nextCode);
            } catch (error) {
              console.warn('[App] Failed to load RuleHub model for query parameter:', raw, error);
            }
          } else {
            console.warn('[App] Query model not found in RuleHub manifest:', raw);
          }

          return;
        }

        const defaultExample = catalog.defaultModelId
          ? catalog.examples.find((example) => example.id === catalog.defaultModelId)
          : null;

        if (!defaultExample) {
          console.warn('[App] No default RuleHub model available for startup.');
          return;
        }

        const nextCode = await applyCatalogModel(defaultExample);
        if (cancelled) return;
        await handleParse(nextCode);
      } catch (error) {
        console.warn('[App] Failed to initialize RuleHub-backed model state:', error);
      }
    };

    void initializeModel();

    return () => {
      cancelled = true;
    };
  }, [applyCatalogModel, handleParse]);

  // Whenever a named model is loaded, kick off a parse so the visualization
  // reflects the new code immediately.  we watch loadedModelId rather than
  // code directly to avoid parsing on every keystroke.
  useEffect(() => {
    if (loadedModelId) {
      // parse in background, ignore result
      // eslint-disable-next-line react-hooks/set-state-in-effect
      handleParse();
    }
  }, [loadedModelId, handleParse]);

  // Auto-run simulation on first visit for immediate value demonstration
  useEffect(() => {
    const hasVisited = localStorage.getItem('bng-has-visited');
    const hasUrlModel = hasSharedModelHash();
    const params = new URLSearchParams(window.location.search);
    const isBatchMode = params.has('batch');
    const requestedModel = params.get('model');

    if (
      !hasVisited &&
      !hasUrlModel &&
      !requestedModel &&
      !isBatchMode &&
      defaultCatalogModelId &&
      loadedModelId === defaultCatalogModelId &&
      code.trim().length > 0
    ) {
      localStorage.setItem('bng-has-visited', 'true');

      // Delay slightly to let UI render first
      const timer = setTimeout(async () => {
        try {
          // Parse the default model
          const parsedModel = await bnglService.parse(code, {
            description: 'Auto-parse default model on first visit'
          });
          setModel(parsedModel);

          // Validate
          const [{ validateBNGLModel, validationWarningsToMarkers }, { lintBNGL, lintDiagnosticsToMarkers }] = await Promise.all([
            import('./services/modelValidation'),
            import('./services/bnglLinter'),
          ]);
          const warnings = validateBNGLModel(parsedModel);
          setValidationWarnings(warnings);
          const lintResult = lintBNGL(parsedModel);
          setEditorMarkers([
            ...validationWarningsToMarkers(code, warnings),
            ...lintDiagnosticsToMarkers(code, lintResult.diagnostics),
          ]);

          // Run simulation with model-derived options or sensible defaults
          const opts = getSimulationOptionsFromParsedModel(parsedModel, 'default');
          const simResults = await bnglService.simulate(parsedModel, opts, { description: 'Auto-simulation on first visit' });

          setResults(simResults);
          setCompletedModelSource(code);
          setSimOptions(opts);
          setStatus({
            type: 'success',
            message: '🎉 Welcome! The default model has been simulated. Try editing parameters and clicking Run!'
          });

        } catch (err) {
          // Silent fail - don't disrupt first-time experience
          console.warn('Auto-run on first visit failed:', err);
        }
      }, 800);

      return () => clearTimeout(timer);
    }
  }, [code, defaultCatalogModelId, loadedModelId]);

  const handleCodeChange = (newCode: string) => {
    console.log('[App] handleCodeChange called:', {
      codeLength: newCode.length,
      codePreview: newCode.substring(0, 200),
      firstLine: newCode.split('\n')[0] || '',
      hasSimulateNf: newCode.includes('method=>"nf"'),
      hasSimulateOde: newCode.includes('method=>"ode"'),
      previousCodeLength: codeRef.current.length,
      previousLoadedModelId: loadedModelId,
      previousLoadedModelName: loadedModelName,
      nextEditorResetKey: editorResetKey + 1,
    });
    // Safety: if a bound workspace file is active, detach into a Scratch tab so
    // loading an example, BioModels import, or shared link never overwrites the file on disk.
    const activeTab = workspace.manager.getActiveTab();
    if (activeTab && !activeTab.isScratch) {
      workspace.manager.openScratchTab({
        title: loadedModelName ? `${loadedModelName}.bngl` : 'Untitled.bngl',
        content: newCode,
        modelId: loadedModelId,
      });
    } else if (activeTab && activeTab.isScratch) {
      workspace.manager.updateTabContent(activeTab.id, newCode);
    }

    clearSharedModelHash();
    setCode(newCode);
    codeRef.current = newCode;
    setModel(null);
    setResults(null);
    setCompletedModelSource(null);
    setValidationWarnings([]);
    setEditorMarkers([]);
    setEditorResetKey((prev) => prev + 1);

    if (loadedModelId) {
      const hasExample = loadedCatalogIds.has(loadedModelId);
      const knownCode = loadedModelCodeCache.get(loadedModelId);
      if (!hasExample || (knownCode !== undefined && normalizeCode(knownCode) !== normalizeCode(newCode))) {
        setLoadedModelId(null);
      }
    }
  };

  const handleStatusClose = () => {
    setStatus(null);
  };

  const handleImportSBML = async (file: File) => {
    const { importSbmlFile } = await import('./src/utils/sbmlImport');
    await importSbmlFile(file, {
      atomize: (sbmlXml, opts) => bnglService.atomize(sbmlXml, opts),
      onCodeLoaded: (bngl) => handleCodeChange(bngl),
      onModelMetadata: (name) => {
        setLoadedModelName(name);
        setLoadedModelId(null);
        loadedModelKeyRef.current = getVersionHistoryKey(name, null);
      },
      onParse: (bngl) => handleParse(bngl),
      onStatus: (nextStatus) => setStatus(nextStatus),
      onTimeoutRestart: () => bnglService.restart(),
      timeoutMs: SBML_IMPORT_TIMEOUT_MS,
    });
  };

  // Note: When importing from BioModels, the file name is set to the BioModels
  // ID (e.g., BIOMD0000000123.xml). We use that file name to set the editor
  // title so users can see the original BioModels accession as the loaded model.
  // If the BioModels download returns a COMBINE/OMEX archive, the importer
  // extracts the primary SBML file and assigns the BioModels ID as the file name.

  // Export SBML helper used by Header and EditorPanel
  const handleExportSBML = async () => {
    if (!model || !code?.trim()) {
      setStatus({ type: 'warning', message: 'No BNGL source to export. Parse or load a model first.' });
      return;
    }
    setStatus({ type: 'info', message: 'Generating SBML...' });
    try {
      const { exportToSBMLWithBng3 } = await import('./services/exportSBML');
      const xml = await exportToSBMLWithBng3(code, preparedParameterOverridesRef.current);
      const blob = new Blob([xml], { type: 'application/xml' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${loadedModelName?.replace(/\s+/g, '_') || 'model'}.sbml`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ type: 'success', message: 'SBML export generated.' });
    } catch (e) {
      setStatus({ type: 'error', message: 'Failed to export SBML.' });
      console.warn('SBML export failed', e);
    }
  };

  const handleExportNET = async () => {
    if (!model || !code?.trim()) {
      setStatus({ type: 'warning', message: 'No BNGL source to export. Parse or load a model first.' });
      return;
    }
    setStatus({ type: 'info', message: 'Generating NET file...' });
    try {
      const { exportToNetWithBng3 } = await import('./services/exportNet');
      const netString = await exportToNetWithBng3(code, preparedParameterOverridesRef.current);
      const blob = new Blob([netString], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${loadedModelName?.replace(/\s+/g, '_') || 'model'}.net`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ type: 'success', message: 'NET export generated.' });
    } catch (e) {
      setStatus({ type: 'error', message: 'Failed to export NET file. Check console for details.' });
      console.error('NET export failed:', e);
    }
  };

  const handleExportODE = async () => {
    if (!model || !code?.trim()) {
      setStatus({ type: 'warning', message: 'No BNGL source to export. Parse or load a model first.' });
      return;
    }
    setStatus({ type: 'info', message: 'Generating ODE (.ode) file...' });
    try {
      const modelSlug = loadedModelName?.replace(/\s+/g, '_') || 'model';
      const odeString = await (await import('./services/exportODE')).exportModelToODEWithBng3(
        code,
        modelSlug,
        preparedParameterOverridesRef.current,
      );
      const blob = new Blob([odeString], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${modelSlug}.ode`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ type: 'success', message: 'ODE (.ode) export generated.' });
    } catch (e) {
      setStatus({ type: 'error', message: 'Failed to export ODE file. Check console for details.' });
      console.error('ODE export failed:', e);
    }
  };

  const handleExportSedML = async () => {
    if (!model || !code?.trim()) {
      setStatus({ type: 'warning', message: 'No BNGL source to export. Parse or load a model first.' });
      return;
    }
    setStatus({ type: 'info', message: 'Generating SED-ML...' });
    try {
      const { exportToSedMLWithBng3, normalizeSedMLMethod } = await import('./services/exportSedML');
      const exportMethod = normalizeSedMLMethod(selectedSimMethod, model);
      const modelDefaults = getSimulationOptionsFromParsedModel(model, selectedSimMethod);
      const xml = await exportToSedMLWithBng3(
        code,
        {
          modelName: loadedModelName || 'model',
          t_end: simOptions?.t_end ?? modelDefaults.t_end ?? 100,
          n_steps: simOptions?.n_steps ?? modelDefaults.n_steps ?? 100,
          method: exportMethod,
        },
        preparedParameterOverridesRef.current,
      );
      const blob = new Blob([xml], { type: 'application/xml' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${loadedModelName?.replace(/\s+/g, '_') || 'model'}.sedml`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ type: 'success', message: 'SED-ML export generated.' });
    } catch (e) {
      const detail = e instanceof Error && e.message ? ` ${e.message}` : '';
      setStatus({ type: 'error', message: `Failed to export SED-ML.${detail}` });
      console.warn('SED-ML export failed', e);
    }
  };

  const handleExportOMEX = async () => {
    if (!model || !code?.trim()) {
      setStatus({ type: 'warning', message: 'No BNGL source to export. Parse or load a model first.' });
      return;
    }
    setStatus({ type: 'info', message: 'Generating OMEX archive...' });
    try {
      const [{ normalizeSedMLMethod }, { exportToOMEXWithBng3 }] = await Promise.all([
        import('./services/exportSedML'),
        import('./services/exportOMEX'),
      ]);
      const exportMethod = normalizeSedMLMethod(selectedSimMethod, model);
      const modelDefaults = getSimulationOptionsFromParsedModel(model, selectedSimMethod);
      const data = await exportToOMEXWithBng3(
        code,
        {
          modelName: loadedModelName || 'model',
          simulationOptions: {
            t_end: simOptions?.t_end ?? modelDefaults.t_end ?? 100,
            n_steps: simOptions?.n_steps ?? modelDefaults.n_steps ?? 100,
            method: exportMethod,
          },
        },
        preparedParameterOverridesRef.current,
      );
      // Convert to Blob; slice(0) ensures we have a standard ArrayBuffer, avoiding SharedArrayBuffer type mismatches.
      const blob = new Blob([data.slice(0)], { type: 'application/omex+zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${loadedModelName?.replace(/\s+/g, '_') || 'model'}.omex`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ type: 'success', message: 'OMEX export generated.' });
    } catch (e) {
      const detail = e instanceof Error && e.message ? ` ${e.message}` : '';
      setStatus({ type: 'error', message: `Failed to export OMEX.${detail}` });
      console.warn('OMEX export failed', e);
    }
  };

  const handleExportBNGL = () => {
    if (!code?.trim()) {
      setStatus({ type: 'warning', message: 'No BNGL code to export.' });
      return;
    }
    try {
      const manifest = pinnedBng3Manifest;
      const bnglHeader = `# BNG3 commit: ${manifest.bng3_commit} (abi_version=${manifest.abi_version})\n`;
      const content = code.includes('BNG3 commit:') ? code : `${bnglHeader}${code}`;
      const blob = new Blob([content], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${loadedModelName?.replace(/\s+/g, '_') || 'model'}.bngl`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ type: 'success', message: 'BNGL export generated.' });
    } catch (e) {
      setStatus({ type: 'error', message: 'Failed to export BNGL.' });
      console.warn('BNGL export failed', e);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 font-sans text-slate-900 dark:bg-slate-900 dark:text-slate-100">
      {/* Export SBML handler exposed to Header and EditorPanel */}
      <Header
        onAboutClick={(focus?: string) => {
          setAboutFocus(focus ?? null);
          setIsAboutModalOpen(true);
        }}
        code={code}
        modelName={loadedModelName}
        modelId={loadedModelId}
        onModelNameChange={setLoadedModelName}
        viewMode={viewMode}
        onViewModeChange={handleViewModeChange}
        isExplorerOpen={isExplorerOpen}
        onToggleExplorer={() => setIsExplorerOpen((prev) => !prev)}
        workspaceName={workspace.snapshot.workspace?.name ?? null}
        hasPendingReconnect={Boolean(workspace.snapshot.pendingReconnect)}
        activeDocumentTitle={workspace.activeTab?.title ?? loadedModelName}
        activeDocumentDirty={workspace.activeTab?.saveState === 'dirty'}
        onRenameActiveDocument={handleRenameActiveDocument}
      />


      <main role="main" aria-label="Main content" className="flex-1 min-h-0 overflow-y-auto scrollbar-thin scrollbar-thumb-slate-200 dark:scrollbar-thumb-slate-800">
        <div className={`${isExplorerOpen ? 'w-full px-3 sm:px-4 py-3' : 'w-full max-w-[1920px] mx-auto px-3 sm:px-5 py-4'} flex min-h-full flex-col gap-6`}>
          <div aria-live="polite" role="status" className="fixed bottom-5 right-5 z-50 w-full max-w-sm pointer-events-none">
            {status && (
              <div className="pointer-events-auto shadow-lg">
                <StatusMessage status={status} onClose={handleStatusClose} />
              </div>
            )}
          </div>

          <div className="flex flex-1 min-h-0 min-w-0 flex-row items-stretch gap-3" style={{ height: PANEL_MAX_HEIGHT }}>
            {isExplorerOpen && (
              <div
                className="shrink-0 rounded-lg overflow-hidden shadow-sm border border-slate-200 dark:border-slate-700"
                style={{
                  height: PANEL_MAX_HEIGHT,
                  minHeight: PANEL_MAX_HEIGHT,
                  maxHeight: PANEL_MAX_HEIGHT,
                }}
              >
              <Suspense fallback={null}>
                <FileNavigator
                  snapshot={workspace.snapshot}
                  capabilities={workspace.capabilities}
                  currentEditorCode={code}
                  currentModelName={loadedModelName}
                  onCloseSidebar={() => setIsExplorerOpen(false)}
                  onOpenLocalFolder={workspace.openLocalFolder}
                  onCreateBrowserProject={workspace.createBrowserProject}
                  onReconnectWorkspace={(entry) => workspace.manager.reconnectWorkspace(entry)}
                  onRemoveRecent={(entry, del) => workspace.manager.removeRecent(entry, del)}
                  onCloseWorkspace={() => workspace.manager.closeWorkspace()}
                  onRefreshTree={() => workspace.manager.refreshTree()}
                  onToggleDirectory={(dir) => workspace.manager.toggleDirectory(dir)}
                  onOpenFile={async (filePath) => {
                    await workspace.manager.openFile(filePath, { activate: true });
                  }}
                  onCreateFile={async (parentDir, fileName) => {
                    await workspace.manager.createFile(parentDir, fileName);
                  }}
                  onCreateFolder={(parentDir, folderName) => workspace.manager.createFolder(parentDir, folderName)}
                  onRenameEntry={(oldPath, newName) => workspace.manager.renameEntry(oldPath, newName)}
                  onDeleteEntry={(entryPath) => workspace.manager.deleteEntry(entryPath)}
                  onExportZip={handleExportWorkspaceZip}
                  onImportZip={async (file) => {
                    await workspace.manager.importZipIntoOPFS(file);
                  }}
                  onApplyRecoveryDraft={(draft) => workspace.manager.applyRecoveryDraft(draft)}
                  onDismissRecoveryDraft={(draft) => workspace.manager.dismissRecoveryDraft(draft)}
                  onOpenFromUrl={handleOpenFromUrl}
                  onUpdateSettings={(partial) => workspace.manager.updateSettings(partial)}
                />
              </Suspense>
              </div>
            )}

          <div ref={splitContainerRef} className="flex flex-1 min-h-0 min-w-0 flex-col lg:flex-row gap-0 items-stretch" style={{ height: PANEL_MAX_HEIGHT }}>
            {/* Left Panel: Editor */}
            <div role="region" aria-label="Editor region"
              className={`flex min-h-0 min-w-0 flex-col overflow-hidden transition-[flex] duration-200 ${splitPosition <= 5 ? 'flex-none w-14' : ''}`} 
              style={{ 
                height: PANEL_MAX_HEIGHT,
                minHeight: PANEL_MAX_HEIGHT,
                maxHeight: PANEL_MAX_HEIGHT,
                flex: splitPosition <= 5 ? 'none' : `1 1 ${splitPosition}%`,
                width: splitPosition <= 5 ? '56px' : '100%',
                maxWidth: '100%'
              }}
            >
              <div ref={editorContainerRef} className="h-full flex flex-col">
                {viewMode === 'code' ? (
                  <ErrorBoundary label="editor">
                    <EditorPanel
                      lastResized={lastResized}
                      isCollapsed={splitPosition <= 5}
                      onExpand={() => setSplitPosition(35)}
                      onCollapse={() => setSplitPosition(5)}
                      onRunQuick={handleQuickRun}
                      editorResetKey={editorResetKey}
                      code={code}
                      onCodeChange={handleEditorCodeChange}
                      onLoadCode={handleCodeChange}
                      onParse={handleParse}
                      onSimulate={handleSimulate}
                      isSimulating={isSimulating}
                      modelExists={!!model}
                      model={model}
                      validationWarnings={validationWarnings}
                      editorMarkers={editorMarkers}
                      loadedModelName={loadedModelName}
                      onModelNameChange={setLoadedModelName}
                      onModelIdChange={setLoadedModelId}
                      selection={editorSelection}
                      onImportSBML={handleImportSBML}
                      onExportSBML={handleExportSBML}
                      onExportSedML={handleExportSedML}
                      onExportOMEX={handleExportOMEX}
                      onSimulationMethodChange={setSelectedSimMethod}
                      onExportBNGL={handleExportBNGL}
                       onExportNET={handleExportNET}
                       onExportODE={handleExportODE}
                       workspaceTabs={workspace.snapshot.openTabs}
                       activeWorkspaceTab={workspace.activeTab}
                       hasWritableWorkspace={Boolean(workspace.snapshot.workspace && !workspace.snapshot.workspace.readOnly)}
                       onSelectWorkspaceTab={(tabId) => {
                         void workspace.manager.switchToTab(tabId);
                       }}
                       onCloseWorkspaceTab={(tabId) => {
                         void workspace.manager.closeTab(tabId);
                       }}
                       onSaveWorkspaceNow={(tabId) => {
                         void workspace.manager.saveNow(tabId);
                       }}
                       onSaveScratchToProject={(tabId, targetPath) => {
                         void workspace.manager.saveScratchToWorkspace(tabId, targetPath);
                       }}
                       onUnlockReadOnlyTab={(tabId) => {
                         workspace.manager.unlockTabForEditing(tabId);
                       }}
                       onResolveConflictKeepMine={(tabId) => {
                         void workspace.manager.resolveConflictKeepMine(tabId);
                       }}
                       onResolveConflictReloadFromDisk={(tabId) => {
                         void workspace.manager.resolveConflictReloadFromDisk(tabId);
                       }}
                       savedSimulationControls={
                         workspace.activeTab && !workspace.activeTab.isScratch && workspace.activeTab.path
                           ? (workspace.snapshot.simulationControlsByPath[workspace.activeTab.path] ?? null)
                           : null
                       }
                       simulationControlsScopeKey={
                         workspace.activeTab
                           ? `${workspace.snapshot.workspace?.id ?? 'scratch'}:${workspace.activeTab.id}`
                           : `standalone:${loadedModelId ?? loadedModelName ?? 'default'}`
                       }
                       onSimulationControlsChange={(controls) => {
                         if (workspace.activeTab && !workspace.activeTab.isScratch && workspace.activeTab.path) {
                           workspace.manager.setFileSimulationControls(workspace.activeTab.path, controls);
                         }
                       }}
                       hasProjectControlPersistence={Boolean(
                         workspace.snapshot.workspace && workspace.activeTab && !workspace.activeTab.isScratch && workspace.activeTab.path
                       )}
                    />
                  </ErrorBoundary>
                ) : (
                  <ErrorBoundary label="designer">
                    <DesignerPanel
                      isCollapsed={splitPosition <= 5}
                      onExpand={() => setSplitPosition(35)}
                      text={designerText}
                      onTextChange={setDesignerText}
                      modelName={designerModelName}
                      onModelNameChange={handleDesignerModelNameChange}
                      onCodeChange={(generatedCode: string) => {
                        designerCommittedCodeRef.current = true;
                        codeModelIdentityRef.current = { name: designerModelName, id: null };
                        handleEditorCodeChange(generatedCode);
                      }}
                      onParse={handleParse}
                      onSimulate={(modelOverride) => {
                        const opts = modelOverride 
                          ? getSimulationOptionsFromParsedModel(modelOverride, 'default')
                          : { method: 'ode', t_end: 100, n_steps: 100, solver: 'auto' } as SimulationOptions;
                        handleSimulate(opts, modelOverride);
                      }}
                    />
                  </ErrorBoundary>
                )}
              </div>
            </div>

            {/* Splitter Handle */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-valuenow={splitPosition}
              aria-valuemin={MIN_SPLIT_POSITION}
              aria-valuemax={MAX_SPLIT_POSITION}
              tabIndex={0}
              aria-label="Resize editor panel"
              onMouseDown={handleMouseDown}
              onDoubleClick={() => setSplitPosition(50)}
              className="flex-shrink-0 w-2 group cursor-col-resize hidden lg:flex items-center justify-center relative touch-none hover:bg-teal-500/20 transition-colors"
              title="Drag to resize panels (double-click to reset 50/50)"
            >
              <div className="w-0.5 h-16 bg-slate-300 dark:bg-slate-600 rounded-full group-hover:bg-teal-500 transition-colors" />
              {/* Invisible touch target extension */}
              <div className="absolute inset-y-0 -left-2 -right-2 z-10" />
            </div>

            {/* Right Panel: Visualization */}
            <div role="region" aria-label="Visualization region"
              className="flex min-w-0 flex-col min-h-0"
              style={{ 
                height: PANEL_MAX_HEIGHT,
                minHeight: PANEL_MAX_HEIGHT,
                maxHeight: PANEL_MAX_HEIGHT,
                flex: `1 1 ${100 - splitPosition}%`,
                minWidth: '320px',
                width: '100%', // Mobile default
              }}
            >
              <ErrorBoundary label="visualization">
                <VisualizationPanel
                  model={model}
                  results={results}
                  onSimulate={handleSimulate}
                  isSimulating={isSimulating}
                  onCancelSimulation={handleCancelSimulation}
                  simulationMethod={currentMethod}
                  activeTabIndex={activeVizTab}
                  onActiveTabIndexChange={setActiveVizTab}
                  bnglCode={code}
                  modelSource={completedModelSource}
                  simulationOptions={simOptions}
                  modelId={loadedModelId}
                  modelName={loadedModelName}
                  onRequestPreparedNetwork={loadPreparedNetwork}
                  onRequestSpeciesData={loadSpeciesTrajectory}
                  isExpanded={splitPosition <= 5}
                  onToggleExpand={() => setSplitPosition((prev) => (prev <= 5 ? 50 : 5))}
                  onRestoreVersion={(restoredCode) => {
                    setCode(restoredCode);
                    codeRef.current = restoredCode;
                    setEditorResetKey((prev) => prev + 1);
                    setResults(null);
                    setCompletedModelSource(null);
                    setValidationWarnings([]);
                    setEditorMarkers([]);
                    const activeTab = workspace.manager.getActiveTab();
                    if (activeTab) {
                      workspace.manager.updateTabContent(activeTab.id, restoredCode);
                    }
                    setStatus({ type: 'success', message: 'Restored version from history.' });
                    void handleParse(restoredCode);
                  }}
                  onLoadModel={(modelCode, name, id) => {
                    const prevModelId = loadedModelId;
                    setLoadedModelId(id || null);
                    setLoadedModelName(name);
                    handleCodeChange(modelCode);
                    setStatus({ type: 'success', message: `Loaded ${name}` });
                    // If id is empty or unchanged, the loadedModelId effect won't trigger parse automatically
                    if (!id || id === prevModelId) {
                      void handleParse(modelCode);
                    }
                  }}
                />
              </ErrorBoundary>
            </div>
          </div>
          </div>
          {isModalSimulating && (
            <Suspense fallback={null}>
              <SimulationModal
                isGenerating={isModalSimulating}
                progressMessage={generationProgress}
                onCancel={handleCancelSimulation}
                speciesCount={progressStats.species}
                reactionCount={progressStats.reactions}
                iteration={progressStats.iteration}
                simulationProgress={simulationProgress}
                simTime={simulationTime}
                simTimeLabel={simulationTimeLabel}
                phase={currentMethod === 'nf' ? 'simulating' : 'generating'}
                hideNetworkStats={currentMethod === 'nf'}
                model={model}
              />
            </Suspense>
          )}
        </div>
      </main>
      {isAboutModalOpen && (
        <Suspense fallback={null}>
          <AboutModal isOpen={isAboutModalOpen} onClose={() => setIsAboutModalOpen(false)} focus={aboutFocus} />
        </Suspense>
      )}
    </div>
  );
}

export default App;
