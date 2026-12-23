
import React, { useState, useRef, useEffect, useCallback, useLayoutEffect } from 'react';
import ReactDOM from 'react-dom';
import { Button } from './ui/Button';
import { SettingsIcon } from './icons/SettingsIcon';
import { ChevronDownIcon } from './icons/ChevronDownIcon';
import { LoadingSpinner } from './ui/LoadingSpinner';
import { SimulationOptions } from '../types';
import { getSimulationOptionsFromParsedModel } from '../services/bngl/simulationOptions';
import { assertSupportedSolver } from '../services/legacySolverGuard';
import type { SavedSimulationControls } from '../services/workspace/types';
import { useModalFocusTrap } from '../src/hooks/useModalFocusTrap';

interface SimulationControlsProps {
  onRun: (options: SimulationOptions) => void;
  isSimulating: boolean;
  modelExists: boolean;
  defaultMethod?: 'ode' | 'ssa' | 'pla' | 'psa' | 'nf' | 'default';
  simulationMethod?: 'ode' | 'ssa' | 'pla' | 'psa' | 'nf' | 'default';
  onMethodChange?: (method: 'ode' | 'ssa' | 'pla' | 'psa' | 'nf' | 'default') => void;
  model?: any; // BNGLModel - to extract simulation phases
  savedControls?: SavedSimulationControls | null;
  controlsScopeKey?: string;
  onControlsChange?: (controls: SavedSimulationControls | null) => void;
  hasProjectPersistence?: boolean;
}

export function resolveSimulationControlDefaults(
  model: any,
  method: 'default' | 'ode' | 'ssa' | 'pla' | 'psa' | 'nf'
): { tStart: string; tEnd: string; nSteps: string } {
  const fallbackOptions = model ? getSimulationOptionsFromParsedModel(model, method) : { t_end: 100, n_steps: 100 };
  const firstPhase = model?.simulationPhases?.[0];
  const isMultiPhase = model?.simulationPhases && model.simulationPhases.length > 1;

  const resolvedTEnd = Number.isFinite(fallbackOptions.t_end) && fallbackOptions.t_end > 0 ? fallbackOptions.t_end : 100;
  const resolvedNSteps = Number.isFinite(fallbackOptions.n_steps) && fallbackOptions.n_steps >= 1 ? fallbackOptions.n_steps : 100;
  const resolvedTStart = !isMultiPhase && Number.isFinite(firstPhase?.t_start) ? firstPhase.t_start : 0;

  return {
    tStart: String(resolvedTStart),
    tEnd: String(resolvedTEnd),
    nSteps: String(resolvedNSteps),
  };
}

export function validateSimulationControlOptions(
  raw: { tEnd: string; nSteps: string }
): { tEndError: string | null; nStepsError: string | null; isValid: boolean } {
  const trimmedTEnd = raw.tEnd.trim();
  const parsedTEnd = Number(trimmedTEnd);
  const tEndError =
    trimmedTEnd === '' || !Number.isFinite(parsedTEnd) || parsedTEnd <= 0
      ? 'Enter an end time greater than 0 (e.g. 100).'
      : null;

  const trimmedSteps = raw.nSteps.trim();
  const parsedNSteps = Number(trimmedSteps);
  const nStepsError =
    trimmedSteps === '' || !Number.isFinite(parsedNSteps) || !Number.isInteger(parsedNSteps) || parsedNSteps < 1
      ? 'Enter a whole number of steps (at least 1).'
      : null;

  return {
    tEndError,
    nStepsError,
    isValid: tEndError === null && nStepsError === null,
  };
}

export function sanitizeSimulationControlOptions(
  raw: { tEnd: string; nSteps: string },
  fallback: { t_end: number; n_steps: number }
): { t_end: number; n_steps: number } {
  const parsedTEnd = Number(raw.tEnd);
  const parsedNSteps = Number(raw.nSteps);

  return {
    t_end: Number.isFinite(parsedTEnd) && parsedTEnd > 0 ? parsedTEnd : fallback.t_end,
    n_steps: Number.isFinite(parsedNSteps) && parsedNSteps >= 1 ? Math.floor(parsedNSteps) : Math.max(1, Math.floor(fallback.n_steps)),
  };
}

export const SimulationControls: React.FC<SimulationControlsProps> = ({
  onRun,
  isSimulating,
  modelExists,
  defaultMethod = 'default',
  simulationMethod: initialMethod,
  onMethodChange,
  model,
  savedControls,
  controlsScopeKey,
  onControlsChange,
  hasProjectPersistence = false,
}) => {
  const [showOptions, setShowOptions] = useState(false);
  // Local state if not controlled
  const [localMethod, setLocalMethod] = useState<'default' | 'ode' | 'ssa' | 'pla' | 'psa' | 'nf'>(
    savedControls?.method ?? defaultMethod,
  );

  const method = initialMethod !== undefined ? initialMethod : localMethod;

  const [solver, setSolver] = useState(savedControls?.solver ?? 'auto');
  const [atol, setAtol] = useState(savedControls?.atol ?? '');
  const [rtol, setRtol] = useState(savedControls?.rtol ?? '');
  const [includeInfluence, setIncludeInfluence] = useState(savedControls?.includeInfluence ?? true);

  // Sync state with model/method/scope changes (derived state pattern)
  const [prevModel, setPrevModel] = useState(model);
  const [prevMethod, setPrevMethod] = useState(method);
  const [prevScopeKey, setPrevScopeKey] = useState(controlsScopeKey);
  const [prevSavedControls, setPrevSavedControls] = useState(savedControls);

  const initialDefaults = resolveSimulationControlDefaults(model, savedControls?.method ?? method);
  const [tEnd, setTEnd] = useState(savedControls?.tEnd ?? initialDefaults.tEnd);
  const [_tStart, setTStart] = useState(initialDefaults.tStart);
  const [nSteps, setNSteps] = useState(savedControls?.nSteps ?? initialDefaults.nSteps);

  // SSA-specific parameters
  const [ssaSeed, setSsaSeed] = useState('');

  // PLA-specific parameters
  const [plaSeed, setPlaSeed] = useState('');

  // PSA-specific parameters
  const [poplevel, setPoplevel] = useState(savedControls?.poplevel ?? '100');
  const [psaSeed, setPsaSeed] = useState('');

  // NFsim-specific parameters
  const [utl, setUtl] = useState(savedControls?.utl ?? '');
  const [gml, setGml] = useState(savedControls?.gml ?? '');
  const [equilibrate, setEquilibrate] = useState(savedControls?.equilibrate ?? '');
  const [nfsimSeed, setNfsimSeed] = useState('');

  const scopeChanged = controlsScopeKey !== prevScopeKey;
  const savedChanged = savedControls !== prevSavedControls;
  const modelChanged = model !== prevModel;
  const methodChanged = method !== prevMethod;

  if (scopeChanged || savedChanged || modelChanged || methodChanged) {
    if (scopeChanged || savedChanged) {
      if (savedControls) {
        const nextDefaults = resolveSimulationControlDefaults(model, savedControls.method);
        setLocalMethod(savedControls.method);
        setTEnd(savedControls.tEnd);
        setTStart(nextDefaults.tStart);
        setNSteps(savedControls.nSteps);
        setSolver(savedControls.solver ?? 'auto');
        setAtol(savedControls.atol ?? '');
        setRtol(savedControls.rtol ?? '');
        setIncludeInfluence(savedControls.includeInfluence ?? true);
        setPoplevel(savedControls.poplevel ?? '100');
        setUtl(savedControls.utl ?? '');
        setGml(savedControls.gml ?? '');
        setEquilibrate(savedControls.equilibrate ?? '');
        setPrevMethod(savedControls.method);
      } else if (scopeChanged) {
        const nextDefaults = resolveSimulationControlDefaults(model, defaultMethod);
        setLocalMethod(defaultMethod);
        setTEnd(nextDefaults.tEnd);
        setTStart(nextDefaults.tStart);
        setNSteps(nextDefaults.nSteps);
        setSolver('auto');
        setAtol('');
        setRtol('');
        setIncludeInfluence(true);
        setPoplevel('100');
        setUtl('');
        setGml('');
        setEquilibrate('');
        setPrevMethod(defaultMethod);
      }
      setPrevScopeKey(controlsScopeKey);
      setPrevSavedControls(savedControls);
      setPrevModel(model);
    } else if (modelChanged || methodChanged) {
      if (!savedControls || methodChanged) {
        const prevDefaults = resolveSimulationControlDefaults(prevModel, prevMethod);
        const nextDefaults = resolveSimulationControlDefaults(model, method);
        const keepCustomHorizon =
          methodChanged &&
          !modelChanged &&
          (tEnd !== prevDefaults.tEnd || nSteps !== prevDefaults.nSteps);
        if (!keepCustomHorizon) {
          setTEnd(nextDefaults.tEnd);
          setNSteps(nextDefaults.nSteps);
        }
        setTStart(nextDefaults.tStart);
      }
      setPrevModel(model);
      setPrevMethod(method);
    }
  }

  const emitControlsUpdate = (patch: Partial<SavedSimulationControls>) => {
    if (!onControlsChange) return;
    onControlsChange({
      method,
      tEnd,
      nSteps,
      solver,
      atol,
      rtol,
      includeInfluence,
      poplevel,
      utl,
      gml,
      equilibrate,
      ...patch,
    });
  };

  const setMethod = (m: 'default' | 'ode' | 'ssa' | 'pla' | 'psa' | 'nf') => {
    const prevDefaults = resolveSimulationControlDefaults(model, method);
    const nextDefaults = resolveSimulationControlDefaults(model, m);
    const keepCustomHorizon = tEnd !== prevDefaults.tEnd || nSteps !== prevDefaults.nSteps;
    const nextTEnd = keepCustomHorizon ? tEnd : nextDefaults.tEnd;
    const nextNSteps = keepCustomHorizon ? nSteps : nextDefaults.nSteps;
    setLocalMethod(m);
    onMethodChange?.(m);
    emitControlsUpdate({ method: m, tEnd: nextTEnd, nSteps: nextNSteps });
  };

  const handleResetDefaults = () => {
    const nextDefaults = resolveSimulationControlDefaults(model, defaultMethod);
    setLocalMethod(defaultMethod);
    onMethodChange?.(defaultMethod);
    setTEnd(nextDefaults.tEnd);
    setTStart(nextDefaults.tStart);
    setNSteps(nextDefaults.nSteps);
    setSolver('auto');
    setAtol('');
    setRtol('');
    setIncludeInfluence(true);
    setPoplevel('100');
    setUtl('');
    setGml('');
    setEquilibrate('');
    onControlsChange?.(null);
  };

  const optionsRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const restoreFocusOnCloseRef = useRef(true);
  const [coords, setCoords] = useState({ top: 0, left: 0 });

  const closeOptions = useCallback(() => {
    restoreFocusOnCloseRef.current = true;
    setShowOptions(false);
  }, []);

  useModalFocusTrap({
    isOpen: showOptions,
    containerRef: popoverRef,
    onClose: closeOptions,
    preferInputFocus: false,
    shouldRestoreFocusRef: restoreFocusOnCloseRef,
  });

  const updatePosition = useCallback(() => {
    if (showOptions && optionsRef.current && popoverRef.current) {
      const triggerRect = optionsRef.current.getBoundingClientRect();
      const popoverRect = popoverRef.current.getBoundingClientRect();
      const scrollTop = window.scrollY || document.documentElement.scrollTop;
      const scrollLeft = window.scrollX || document.documentElement.scrollLeft;

      // Position above the trigger (aligning right edges)
      let left = triggerRect.right + scrollLeft - popoverRect.width;
      let top = triggerRect.top + scrollTop - popoverRect.height - 8; // 8px margin

      // Safety checks: viewport boundaries
      if (left < scrollLeft + 4) left = scrollLeft + 4;
      if (left + popoverRect.width > window.innerWidth + scrollLeft - 4) {
        left = window.innerWidth + scrollLeft - popoverRect.width - 4;
      }
      if (top < scrollTop + 4) {
        // Flip to bottom if no space above
        top = triggerRect.bottom + scrollTop + 8;
      }

      setCoords({ top, left });
    }
  }, [showOptions]);

  useLayoutEffect(() => {
    if (showOptions) {
      updatePosition();
      window.addEventListener('scroll', updatePosition, true);
      window.addEventListener('resize', updatePosition);
      const observer = typeof ResizeObserver !== 'undefined' && popoverRef.current
        ? new ResizeObserver(() => updatePosition())
        : null;
      if (observer && popoverRef.current) {
        observer.observe(popoverRef.current);
      }
      return () => {
        window.removeEventListener('scroll', updatePosition, true);
        window.removeEventListener('resize', updatePosition);
        observer?.disconnect();
      };
    }
  }, [showOptions, method, updatePosition]);

  useEffect(() => {
    if (!showOptions) return;
    restoreFocusOnCloseRef.current = true;
    const handleClickOutside = (event: MouseEvent) => {
      const isOutsideTrigger = optionsRef.current && !optionsRef.current.contains(event.target as Node);
      const isOutsidePopover = popoverRef.current && !popoverRef.current.contains(event.target as Node);
      
      if (isOutsideTrigger && isOutsidePopover) {
        restoreFocusOnCloseRef.current = false;
        setShowOptions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showOptions]);

  const validation = validateSimulationControlOptions({ tEnd, nSteps });

  const handleRun = () => {
    if (!validation.isValid) {
      setShowOptions(true);
      return;
    }

    const fallbackOptions = model ? getSimulationOptionsFromParsedModel(model, method) : { method, t_end: 100, n_steps: 100 } as SimulationOptions;
    const sanitized = sanitizeSimulationControlOptions({ tEnd, nSteps }, fallbackOptions);

    const baseOptions: SimulationOptions = {
      method: method,
      solver: method === 'ode' ? (solver as any) : undefined,
      atol: atol ? parseFloat(atol) : undefined,
      rtol: rtol ? parseFloat(rtol) : undefined,
      t_end: sanitized.t_end,
      n_steps: sanitized.n_steps,
      includeInfluence: method === 'ssa' ? includeInfluence : undefined,
    };

    assertSupportedSolver(baseOptions.solver);

    // Add method-specific options
    if (method === 'ssa') {
      onRun({
        ...baseOptions,
        seed: ssaSeed ? parseInt(ssaSeed) : undefined,
      } as any);
    } else if (method === 'pla') {
      onRun({
        ...baseOptions,
        seed: plaSeed ? parseInt(plaSeed) : undefined,
      } as any);
    } else if (method === 'psa') {
      onRun({
        ...baseOptions,
        poplevel: poplevel ? parseInt(poplevel) : 100,
        seed: psaSeed ? parseInt(psaSeed) : undefined,
      } as any);
    } else if (method === 'nf') {
      onRun({
        ...baseOptions,
        utl: utl ? parseInt(utl) : undefined,
        gml: gml ? parseInt(gml) : undefined,
        equilibrate: equilibrate ? parseFloat(equilibrate) : undefined,
        seed: nfsimSeed ? parseInt(nfsimSeed) : undefined,
        // Note: verbose logging is handled internally by NFsim services
      } as any);
    } else {
      onRun(baseOptions);
    }
  };

  // Summary text showing current config
  const configSummary = method === 'default'
    ? 'Auto'
    : method === 'pla'
      ? 'PLA'
    : method === 'psa'
      ? 'PSA'
    : method === 'nf'
      ? 'NFsim'
      : `${method.toUpperCase()}${method === 'ode' && solver !== 'auto' ? ` • ${solver}` : ''}`;

  return (
    <div role="group" aria-label="Simulation controls" className="flex items-center gap-2">
      {/* Primary action button */}
      <Button
        onClick={handleRun}
        disabled={!modelExists || isSimulating}
        variant="primary"
        className="min-w-[100px]"
        aria-label="Run simulation"
        title={!modelExists ? 'Provide a valid model to run simulation' : isSimulating ? 'Simulation is currently running' : 'Run simulation'}
      >
        {isSimulating ? (
          <>
            <LoadingSpinner className="w-4 h-4 mr-2" />
            Running...
          </>
        ) : (
          <>▶ Run</>
        )}
      </Button>

      {/* Options button with active method badge */}
      <div className="relative flex items-center gap-1.5" ref={optionsRef}>
        <span
          className="px-2 py-1 text-xs font-medium rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700"
          title={`Active simulation method: ${configSummary}`}
        >
          {configSummary}
        </span>
        <button
          onClick={() => setShowOptions(!showOptions)}
          title={validation.isValid ? 'Configure simulation options' : 'Simulation options contain invalid values'}
          aria-label="Configure simulation options"
          aria-expanded={showOptions}
          aria-haspopup="dialog"
          aria-controls="simulation-options-popover"
          className={`flex items-center gap-1 px-3 py-2 text-sm hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:bg-slate-800/50 dark:hover:bg-slate-700 rounded border transition-all ${
            validation.isValid
              ? 'text-slate-700 dark:text-slate-300 border-transparent hover:border-slate-200 dark:border-slate-700 dark:hover:border-slate-600'
              : 'text-red-700 dark:text-red-300 border-red-400 dark:border-red-500 bg-red-50/70 dark:bg-red-950/30'
          }`}
        >
          <SettingsIcon className="w-3.5 h-3.5" aria-hidden="true" />
          <span className="font-medium">Options</span>
          {!validation.isValid && (
            <span
              className="inline-block w-2 h-2 rounded-full bg-red-500"
              aria-hidden="true"
            />
          )}
          <ChevronDownIcon className={`w-3 h-3 transition-transform ${showOptions ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>

        {/* Options popover */}
        {showOptions && ReactDOM.createPortal(
          <div 
            role="dialog"
            aria-label="Simulation options"
            id="simulation-options-popover"
            ref={popoverRef}
            tabIndex={-1}
            style={{
              position: 'absolute',
              top: coords.top,
              left: coords.left,
              zIndex: 9999,
            }}
            className="w-[22rem] sm:w-96 max-h-[85vh] overflow-y-auto p-4 bg-white dark:bg-slate-800 
                          border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 shadow-2xl ring-1 ring-black ring-opacity-5 scrollbar-thin scrollbar-thumb-slate-300 dark:scrollbar-thumb-slate-600 animate-in fade-in zoom-in-95 duration-100 focus:outline-none"
          >
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                Simulation Options
              </h2>
            </div>

            {/* Method selection */}
            <div className="mb-4">
              <label id="simulation-method-label" className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5 block">
                Simulation Method
              </label>
              <div role="group" aria-labelledby="simulation-method-label" className="grid grid-cols-6 gap-1 bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-900/50 p-1 rounded-md">
                {['default', 'ode', 'ssa', 'pla', 'psa', 'nf'].map(m => (
                  <button
                    key={m}
                    onClick={() => setMethod(m as any)}
                    aria-pressed={method === m}
                    aria-label={`Select ${m === 'default' ? 'Auto' : m === 'nf' ? 'NFsim' : m.toUpperCase()} method`}
                    className={`px-1 py-1.5 text-xs font-medium rounded transition-all text-center ${method === m
                      ? 'bg-white dark:bg-slate-900 dark:bg-slate-700 text-teal-700 dark:text-teal-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-800 dark:hover:text-slate-100'
                      }`}
                  >
                    {m === 'default' ? 'Auto' : m === 'nf' ? 'NFsim' : m === 'psa' ? 'PSA' : m.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 mb-4">
              <div>
                <label htmlFor="sim-tend" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block">T End</label>
                <input
                  id="sim-tend"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={tEnd}
                  aria-invalid={Boolean(validation.tEndError)}
                  aria-describedby={validation.tEndError ? 'sim-tend-error' : undefined}
                  onChange={e => {
                    setTEnd(e.target.value);
                    emitControlsUpdate({ tEnd: e.target.value });
                  }}
                  className={`w-full px-2 py-1 text-xs border rounded bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 ${
                    validation.tEndError
                      ? 'border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500'
                      : 'border-slate-300 dark:border-slate-600'
                  }`}
                />
                {validation.tEndError && (
                  <p id="sim-tend-error" role="alert" className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                    {validation.tEndError}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="sim-steps" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block">Steps</label>
                <input
                  id="sim-steps"
                  type="number"
                  min="1"
                  step="1"
                  inputMode="numeric"
                  value={nSteps}
                  aria-invalid={Boolean(validation.nStepsError)}
                  aria-describedby={validation.nStepsError ? 'sim-steps-error' : undefined}
                  onChange={e => {
                    setNSteps(e.target.value);
                    emitControlsUpdate({ nSteps: e.target.value });
                  }}
                  className={`w-full px-2 py-1 text-xs border rounded bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 ${
                    validation.nStepsError
                      ? 'border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500'
                      : 'border-slate-300 dark:border-slate-600'
                  }`}
                />
                {validation.nStepsError && (
                  <p id="sim-steps-error" role="alert" className="mt-1 text-[11px] text-red-600 dark:text-red-400">
                    {validation.nStepsError}
                  </p>
                )}
              </div>
            </div>

            {method === 'default' && (model?.simulationPhases?.length ?? 0) > 1 && (
              <div className="mb-3 rounded bg-teal-50 dark:bg-teal-900/20 border border-teal-200 dark:border-teal-800 px-2.5 py-1.5 text-[11px] text-teal-800 dark:text-teal-200">
                <strong>Auto protocol:</strong> runs all {model.simulationPhases.length} authored simulation stages from the model&apos;s actions block.
              </div>
            )}

            {/* SSA-specific options */}
            {method === 'ssa' && (
              <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor="sim-influence" className="text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1 min-w-0">
                    <span className="truncate">Track Rule Influence</span>
                    <span
                      className="cursor-help text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                      title="Enables Dynamic Influence Network (DIN) visualization. Disabling this makes SSA significantly faster."
                    >
                      ⓘ
                    </span>
                  </label>
                  <input
                    id="sim-influence"
                    type="checkbox"
                    checked={includeInfluence}
                    onChange={e => {
                      setIncludeInfluence(e.target.checked);
                      emitControlsUpdate({ includeInfluence: e.target.checked });
                    }}
                    className="w-3.5 h-3.5 shrink-0 text-indigo-600 border-slate-300 dark:border-slate-600 rounded focus:ring-indigo-500"
                  />
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 italic">
                  Required for the "Dynamics Graph" visualization.
                </div>
                <div>
                  <label
                    htmlFor="sim-ssa-seed"
                    className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
                    title="Random seed for reproducible stochastic simulations. Leave empty to choose a new random seed for each run."
                  >
                    Seed
                  </label>
                    <input
                      id="sim-ssa-seed"
                      type="number"
                      inputMode="numeric"
                      value={ssaSeed}
                      onChange={e => setSsaSeed(e.target.value)}
                      placeholder="Random"
                      className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                </div>
              </div>
            )}

            {/* PLA-specific options */}
            {method === 'pla' && (
              <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                  <strong>PLA Parameters</strong> - Partitioned-leaping algorithm
                </div>
                <div>
                  <label
                    htmlFor="sim-pla-seed"
                    className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
                    title="Random seed for reproducible stochastic simulations. Leave empty to choose a new random seed for each run."
                  >
                    Seed
                  </label>
                    <input
                      id="sim-pla-seed"
                      type="number"
                      inputMode="numeric"
                      value={plaSeed}
                      onChange={e => setPlaSeed(e.target.value)}
                      placeholder="Random"
                      className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-900/50 p-2 rounded">
                  <strong>Note:</strong> PLA uses partitioned tau-leaping for efficient stochastic simulation.
                  It adaptively partitions reactions into exact (SSA) and approximate (tau-leap) groups.
                </div>
              </div>
            )}

            {/* PSA-specific options */}
            {method === 'psa' && (
              <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                  <strong>PSA Parameters</strong> - Hybrid ODE/SSA with adaptive scaling
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="sim-poplevel"
                      className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
                      title="Population threshold: Species with counts above this value are simulated with scaled propensities (ODE-like), while species below are simulated with exact SSA. Default: 100."
                    >
                      Pop Level
                    </label>
                    <input
                      id="sim-poplevel"
                      type="number"
                      inputMode="numeric"
                      value={poplevel}
                      onChange={e => {
                        setPoplevel(e.target.value);
                        emitControlsUpdate({ poplevel: e.target.value });
                      }}
                      placeholder="100"
                      className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sim-psa-seed"
                      className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
                      title="Random seed for reproducible stochastic simulations. Leave empty to choose a new random seed for each run."
                    >
                      Seed
                    </label>
                    <input
                      id="sim-psa-seed"
                      type="number"
                      inputMode="numeric"
                      value={psaSeed}
                      onChange={e => setPsaSeed(e.target.value)}
                      placeholder="Random"
                      className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                  </div>
                </div>

                <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-900/50 p-2 rounded">
                  <strong>Note:</strong> PSA is ideal for models with both high-copy and low-copy species.
                  High-copy species are simulated with scaled propensities for efficiency,
                  while low-copy species use exact stochastic simulation.
                </div>
              </div>
            )}

            {/* ODE-specific options */}
            {method === 'ode' && (
              <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
                <div>
                  <label htmlFor="sim-solver" className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1 block">
                    Solver Algorithm
                  </label>
                  <select
                    id="sim-solver"
                    value={solver}
                    onChange={e => {
                      setSolver(e.target.value);
                      emitControlsUpdate({ solver: e.target.value });
                    }}
                    aria-label="Select solver algorithm"
                    className="w-full px-2 py-1.5 text-xs border rounded bg-white dark:bg-slate-900 dark:bg-slate-900 border-slate-300 dark:border-slate-600 dark:border-slate-600 text-slate-700 dark:text-slate-200"
                  >
                    <option value="auto">Auto (recommended)</option>
                    <option value="cvode">CVODE (Stiff)</option>
                    <option value="cvode_sparse">CVODE Sparse</option>
                    <option value="rk4">RK4 (Fixed-step)</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="sim-atol" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block">atol</label>
                    <input
                      id="sim-atol"
                      type="text"
                      value={atol}
                      onChange={e => {
                        setAtol(e.target.value);
                        emitControlsUpdate({ atol: e.target.value });
                      }}
                      placeholder="1e-6"
                      className="w-full px-2 py-1 text-xs border rounded bg-white dark:bg-slate-900 dark:bg-slate-900 border-slate-300 dark:border-slate-600 dark:border-slate-600 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="sim-rtol" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block">rtol</label>
                    <input
                      id="sim-rtol"
                      type="text"
                      value={rtol}
                      onChange={e => {
                        setRtol(e.target.value);
                        emitControlsUpdate({ rtol: e.target.value });
                      }}
                      placeholder="1e-3"
                      className="w-full px-2 py-1 text-xs border rounded bg-white dark:bg-slate-900 dark:bg-slate-900 border-slate-300 dark:border-slate-600 dark:border-slate-600 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* NFsim-specific options */}
            {method === 'nf' && (
              <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                  <strong>NFsim Parameters</strong> - Network-free stochastic simulation
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="sim-utl"
                      className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
                      title="Universal Traversal Limit: Controls pattern matching depth. Higher values allow more complex patterns but may slow simulation. Leave empty for auto-optimization."
                    >
                      UTL
                    </label>
                    <input
                      id="sim-utl"
                      type="number"
                      inputMode="numeric"
                      value={utl}
                      onChange={e => {
                        setUtl(e.target.value);
                        emitControlsUpdate({ utl: e.target.value });
                      }}
                      placeholder="Auto"
                      className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="sim-gml" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block flex items-center gap-1 min-w-0">
                      GML
                      <span
                        className="cursor-help text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                        title="Global Molecule Limit: Maximum number of molecules in the simulation. Prevents memory exhaustion. Leave empty for default (1,000,000)."
                      >
                        ⓘ
                      </span>
                    </label>
                    <input
                      id="sim-gml"
                      type="number"
                      inputMode="numeric"
                      value={gml}
                      onChange={e => {
                        setGml(e.target.value);
                        emitControlsUpdate({ gml: e.target.value });
                      }}
                      placeholder="1000000"
                      className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="sim-equilibrate" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block flex items-center gap-1 min-w-0">
                      Equilibrate
                      <span
                        className="cursor-help text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                        title="Equilibration time: Run simulation for this duration before recording data. Useful for reaching steady state."
                      >
                        ⓘ
                      </span>
                    </label>
                    <input
                      id="sim-equilibrate"
                      type="number"
                      inputMode="decimal"
                      value={equilibrate}
                      onChange={e => {
                        setEquilibrate(e.target.value);
                        emitControlsUpdate({ equilibrate: e.target.value });
                      }}
                      placeholder="0"
                      className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sim-nfsim-seed"
                      className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
                      title="Random seed for reproducible stochastic simulations. Leave empty to choose a new random seed for each run."
                    >
                      Seed
                    </label>
                    <input
                      id="sim-nfsim-seed"
                      type="number"
                      inputMode="numeric"
                      value={nfsimSeed}
                      onChange={e => setNfsimSeed(e.target.value)}
                      placeholder="Random"
                      className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                  </div>
                </div>

                <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-900/50 p-2 rounded">
                  <strong>Note:</strong> NFsim is ideal for models with large or infinite state spaces.
                  For small models, ODE or SSA methods may be faster.
                </div>
              </div>
            )}

            <div className="mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
              <span>
                {hasProjectPersistence
                  ? 'Saved per file in this project (BNGL source stays unchanged).'
                  : 'Defaults are read from the model actions.'}
              </span>
              <button
                type="button"
                onClick={handleResetDefaults}
                className="shrink-0 font-medium text-teal-700 dark:text-teal-400 hover:underline"
              >
                Reset
              </button>
            </div>
          </div>,
          document.body
        )}
      </div>
    </div>
  );
};
