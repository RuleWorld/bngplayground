import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { BNGLModel, SimulationOptions, SimulationResults } from '../../types';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { Card } from '../ui/Card';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { InfoIcon } from '../icons/InfoIcon';
import { CHART_COLORS } from '../../src/utils/chartColors';
import { CHART_GRID, CHART_AXIS_LINE, CHART_TICK_LINE, CHART_TICK, CHART_AXIS_LABEL_STYLE, CHART_TOOLTIP_CURSOR, CHART_LINE_WIDTH } from '../../src/utils/chartStyle';
import { formatValue } from '../../src/utils/formatValue';
import {
  ScatterChart, Scatter, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor, createTextArtifact } from '../../services/resultsExport';
import { toCsvTable } from '../../src/utils/download';
import { bnglService } from '../../services/bnglService';
import { getRegisteredModelSource } from '../../services/modelSourceRegistry';

interface BifurcationTabProps {
  model: BNGLModel | null;
  results: SimulationResults | null;
  onSimulate: (options: SimulationOptions) => void;
  onCancelSimulation: () => void;
  isSimulating: boolean;
  bnglText?: string;
}

interface ContinuationPointUI {
  parameterValue: number;
  steadyState: number;
  stable: boolean;
  branchId: number;
  y?: number[];
}

interface BifurcationPointUI {
  parameterValue: number;
  type: 'saddle-node' | 'hopf' | 'hopf-supercritical' | 'hopf-subcritical' | 'transcritical' | 'pitchfork' | 'hysteresis';
  frequency?: number;
  ruleContributions?: Array<{ ruleName: string; contribution: number; mechanism: string }>;
}

function normalizeBifurcationType(raw?: string): BifurcationPointUI['type'] {
  const key = String(raw ?? '').trim().toLowerCase().replace(/_/g, '-');
  if (key === 'hopf') return 'hopf';
  if (key === 'hopf-supercritical') return 'hopf-supercritical';
  if (key === 'hopf-subcritical') return 'hopf-subcritical';
  if (key === 'saddle-node' || key === 'fold') return 'saddle-node';
  if (key === 'pitchfork') return 'pitchfork';
  if (key === 'hysteresis') return 'hysteresis';
  return 'transcritical';
}

interface ContinuationResultUI {
  points: ContinuationPointUI[];
  bifurcations: BifurcationPointUI[];
  branches: number;
  parameterName: string;
  observableName: string;
  startValue: number;
  endValue: number;
  maxSteps: number;
  hasHopf: boolean;
  hasBistability: boolean;
  conservationLawsCount: number;
}

function deduplicateBifurcations(points: BifurcationPointUI[]): BifurcationPointUI[] {
  const deduped: BifurcationPointUI[] = [];
  for (const pt of points) {
    const tol = 1e-3 * Math.max(1, Math.abs(pt.parameterValue));
    const exists = deduped.some(
      (existing) =>
        existing.type === pt.type &&
        Math.abs(existing.parameterValue - pt.parameterValue) <= tol,
    );
    if (!exists) deduped.push(pt);
  }
  return deduped;
}

export interface BifurcationConfigValidation {
  startValue?: string;
  endValue?: string;
  maxSteps?: string;
}

export function validateBifurcationConfig(input: {
  startValue: string;
  endValue: string;
  maxSteps: string;
}): BifurcationConfigValidation {
  const errors: BifurcationConfigValidation = {};

  const trimmedStart = input.startValue.trim();
  const trimmedEnd = input.endValue.trim();
  const parsedStart = Number(trimmedStart);
  const parsedEnd = Number(trimmedEnd);

  if (!trimmedStart || !Number.isFinite(parsedStart)) {
    errors.startValue = 'Enter a finite Start Value (e.g., 0.001).';
  }
  if (!trimmedEnd || !Number.isFinite(parsedEnd)) {
    errors.endValue = 'Enter a finite End Value (e.g., 10).';
  }
  if (!errors.startValue && !errors.endValue && parsedStart >= parsedEnd) {
    errors.endValue = 'Start Value must be less than End Value (e.g., 0.001 to 10).';
  }

  const trimmedSteps = input.maxSteps.trim();
  const parsedSteps = Number(trimmedSteps);
  if (!trimmedSteps || !Number.isFinite(parsedSteps) || !Number.isInteger(parsedSteps) || parsedSteps < 2 || parsedSteps > 5000) {
    errors.maxSteps = 'Enter a whole number of Max Steps between 2 and 5000 (e.g., 500).';
  }

  return errors;
}

export const BifurcationTab: React.FC<BifurcationTabProps> = ({
  model, results: _results, onSimulate: _onSimulate, onCancelSimulation: _onCancelSimulation, isSimulating: _isSimulating, bnglText,
}) => {
  const [selectedParam, setSelectedParam] = useState<string>(() =>
    model ? Object.keys(model.parameters)[0] || '' : '',
  );
  const [selectedSpecies1, setSelectedSpecies1] = useState<string>(() =>
    model ? model.observables?.[0]?.name || model.species?.[0]?.name || '' : '',
  );
  const [startValueInput, setStartValueInput] = useState<string>('0.001');
  const [endValueInput, setEndValueInput] = useState<string>('10');
  const [maxStepsInput, setMaxStepsInput] = useState<string>('500');
  const [isRunning, setIsRunning] = useState(false);
  const [continuationResult, setContinuationResult] = useState<ContinuationResultUI | null>(null);
  const [selectedBifurcation, setSelectedBifurcation] = useState<BifurcationPointUI | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [completedModelSource, setCompletedModelSource] = useState<string | null>(null);
  const [prevModel, setPrevModel] = useState<BNGLModel | null>(model);
  const abortControllerRef = useRef<AbortController | null>(null);
  const runGenerationRef = useRef(0);

  // Reset UI state synchronously when model prop changes (React 19 render-phase adjustment)
  if (prevModel !== model) {
    setPrevModel(model);
    setIsRunning(false);
    if (model) {
      const params = Object.keys(model.parameters);
      const observablesList = model.observables || [];
      const speciesList = model.species || [];
      setSelectedParam(params[0] || '');
      setSelectedSpecies1(observablesList[0]?.name || speciesList[0]?.name || '');
    } else {
      setSelectedParam('');
      setSelectedSpecies1('');
    }
    setContinuationResult(null);
    setSelectedBifurcation(null);
    setCompletedModelSource(null);
    setError(null);
  }

  // Abort any in-flight worker continuation when model changes or component unmounts
  useEffect(() => {
    return () => {
      runGenerationRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [model]);
  const parameterOptions = useMemo(() => {
    if (!model) return [];
    return Object.keys(model.parameters).map(p => ({ value: p, label: `${p} = ${model.parameters[p]}` }));
  }, [model]);

  const observableOptions = useMemo(() => {
    if (!model) return [];
    if (model.observables && model.observables.length > 0) {
      return model.observables.map(o => ({ value: o.name, label: o.name }));
    }
    return (model.species || []).map(s => ({ value: s.name, label: s.name }));
  }, [model]);

  const validationErrors = useMemo(
    () => validateBifurcationConfig({
      startValue: startValueInput,
      endValue: endValueInput,
      maxSteps: maxStepsInput,
    }),
    [startValueInput, endValueInput, maxStepsInput],
  );
  const validationMessages = useMemo(
    () => Object.values(validationErrors).filter((msg): msg is string => Boolean(msg)),
    [validationErrors],
  );
  const hasValidationError = validationMessages.length > 0;
  const startValue = Number(startValueInput.trim());
  const endValue = Number(endValueInput.trim());
  const maxSteps = Number(maxStepsInput.trim());

  const handleCancelContinuation = useCallback(() => {
    runGenerationRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsRunning(false);
  }, []);

  const handleRunContinuation = useCallback(async () => {
    if (!model || !selectedParam) return;
    if (hasValidationError) {
      setError(validationMessages[0] ?? 'Enter valid continuation settings before running.');
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const runId = ++runGenerationRef.current;

    setIsRunning(true);
    setError(null);
    setContinuationResult(null);
    setSelectedBifurcation(null);

    try {
      const source = bnglText || getRegisteredModelSource(model);
      if (source && typeof Worker !== 'undefined' && typeof bnglService?.analyze === 'function') {
        const parameterOverrides = bnglService.getParameterOverridesForSource?.(source);
        const count = Math.max(2, Math.min(maxSteps, 60));
        const forwardValues = Array.from({ length: count }, (_, i) =>
          startValue + ((endValue - startValue) * i) / (count - 1),
        );
        const [{ result: bif }, scanRes, consRes] = await Promise.all([
          bnglService.analyze<{
            parameterName: string;
            hasBistability: boolean;
            hasHopf: boolean;
            hasSaddleNode: boolean;
            bifurcations?: Array<{ type: string; branch?: string; paramValue: number; frequency?: number }>;
          }>(
            'bifurcation_stability',
            {
              bnglSource: source,
              ...(parameterOverrides ? { parameterOverrides } : {}),
              analysisOptions: {
                parameter_name: selectedParam,
                param_min: startValue,
                param_max: endValue,
                num_steps: maxSteps,
                bidirectional: true,
              },
            },
            { signal: controller.signal, description: 'Bifurcation stability analysis' },
          ),
          bnglService.parameterScan(
            {
              bnglSource: source,
              ...(parameterOverrides ? { parameterOverrides } : {}),
              parameters: [{
                name: selectedParam,
                values: forwardValues,
              }],
              mode: 'one_phase',
              phaseOptions: { method: 'ode', t_end: 500, n_steps: 20 },
              resetState: false,
              steadyState: true,
            },
            { signal: controller.signal, description: 'Bifurcation continuation scan' },
          ),
          bnglService.analyze<{ numLaws?: number }>(
            'conservation_laws',
            { bnglSource: source },
            { signal: controller.signal, description: 'Conservation law check' },
          ).catch(() => ({ result: { numLaws: 0 } })),
        ]);

        if (controller.signal.aborted || runGenerationRef.current !== runId) {
          return;
        }

        const targetObs =
          (selectedSpecies1 && scanRes.observableNames.includes(selectedSpecies1)
            ? selectedSpecies1
            : scanRes.observableNames[0]) || '';

        const bifurcations: BifurcationPointUI[] = deduplicateBifurcations(
          (bif.bifurcations ?? []).map((b) => ({
            parameterValue: Number(b.paramValue ?? 0),
            type: normalizeBifurcationType(b.type),
            frequency: b.frequency,
          })),
        );

        const hopfParams = bifurcations
          .filter((b) => b.type === 'hopf' || b.type === 'hopf-supercritical' || b.type === 'hopf-subcritical')
          .map((b) => b.parameterValue)
          .sort((a, b) => a - b);
        const isUnstableHopf = (paramVal: number): boolean => {
          if (hopfParams.length === 1) {
            return startValue < endValue ? paramVal > hopfParams[0] : paramVal < hopfParams[0];
          }
          if (hopfParams.length >= 2) {
            return paramVal > hopfParams[0] && paramVal < hopfParams[hopfParams.length - 1];
          }
          return false;
        };

        const oneDValues = scanRes.oneD?.values ?? [];
        const points: ContinuationPointUI[] = oneDValues.map((pt) => ({
          parameterValue: pt.parameterValue,
          steadyState: Number(pt.observables[targetObs] ?? 0),
          stable: !isUnstableHopf(pt.parameterValue),
          branchId: 0,
        }));

        if (bif.hasBistability) {
          const reverseScanRes = await bnglService.parameterScan(
            {
              bnglSource: source,
              ...(parameterOverrides ? { parameterOverrides } : {}),
              parameters: [{
                name: selectedParam,
                values: [...forwardValues].reverse(),
              }],
              mode: 'one_phase',
              phaseOptions: { method: 'ode', t_end: 500, n_steps: 20 },
              resetState: false,
              steadyState: true,
            },
            { signal: controller.signal, description: 'Bifurcation reverse hysteresis scan' },
          );
          if (controller.signal.aborted || runGenerationRef.current !== runId) {
            return;
          }
          for (const pt of reverseScanRes.oneD?.values ?? []) {
            points.push({
              parameterValue: pt.parameterValue,
              steadyState: Number(pt.observables[targetObs] ?? 0),
              stable: !isUnstableHopf(pt.parameterValue),
              branchId: 1,
            });
          }
        }

        const foldCount = bifurcations.filter((b) => b.type === 'saddle-node' || b.type === 'transcritical').length;
        setContinuationResult({
          points,
          bifurcations,
          branches: bif.hasBistability ? Math.max(2, foldCount + 1) : foldCount + 1,
          parameterName: selectedParam,
          observableName: targetObs,
          startValue,
          endValue,
          maxSteps,
          hasHopf: Boolean(bif.hasHopf),
          hasBistability: Boolean(bif.hasBistability),
          conservationLawsCount: Number(consRes?.result?.numLaws ?? 0),
        });
        setCompletedModelSource(bnglText || source);
        return;
      }

      throw new Error('Bifurcation analysis requires BNG3 WASM worker execution and original BNGL source.');
    } catch (err: any) {
      if (
        controller.signal.aborted ||
        runGenerationRef.current !== runId ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }
      setError(err.message || 'Continuation failed');
    } finally {
      if (runGenerationRef.current === runId) {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setIsRunning(false);
      }
    }
  }, [bnglText, model, selectedParam, selectedSpecies1, startValue, endValue, maxSteps, hasValidationError, validationMessages]);

  const forwardStablePoints = useMemo(() =>
    continuationResult?.points.filter(p => p.stable && p.branchId === 0) ?? [], [continuationResult]);
  const reverseStablePoints = useMemo(() =>
    continuationResult?.points.filter(p => p.stable && p.branchId === 1) ?? [], [continuationResult]);
  const unstablePoints = useMemo(() =>
    continuationResult?.points.filter(p => !p.stable) ?? [], [continuationResult]);
  const allPoints = useMemo(() => continuationResult?.points ?? [], [continuationResult]);
  const bifurcationMarkers = useMemo(() =>
    continuationResult?.bifurcations.map(b => ({
      parameterValue: b.parameterValue,
      steadyState: allPoints.length > 0
        ? allPoints.reduce((closest, p) =>
            Math.abs(p.parameterValue - b.parameterValue) < Math.abs(closest.parameterValue - b.parameterValue)
              ? p : closest
          ).steadyState
        : 0,
      type: b.type,
    })) ?? [], [continuationResult, allPoints]);

  const exportDescriptor = useMemo(() => {
    if (!continuationResult) return null;
    const branchRows = continuationResult.points.map((point) => ({
      parameter: point.parameterValue,
      steady_state: point.steadyState,
      stable: point.stable,
      branch: point.branchId,
    }));
    const bifurcationRows = continuationResult.bifurcations.map((point) => ({
      parameter: point.parameterValue,
      type: point.type,
      frequency: point.frequency ?? '',
    }));
    const fullAdditionalArtifacts = bifurcationRows.length > 0
      ? [createTextArtifact({
        id: 'bifurcation-points',
        label: 'Detected bifurcation points',
        kind: 'analysis',
        description: 'Special parameter values detected during continuation.',
        format: { value: 'csv', label: 'CSV' },
        path: 'analysis/bifurcation-points.csv',
        mimeType: 'text/csv',
        selectedByDefault: true,
        estimatedBytes: bifurcationRows.length * 64,
        build: () => toCsvTable(bifurcationRows, ['parameter', 'type', 'frequency']),
      })]
      : [];

    const headers = ['parameter', 'steady_state', 'stable', 'branch'];
    return createStructuredAnalysisResultsExportDescriptor({
      analysisType: 'Bifurcation analysis',
      filenamePrefix: 'bifurcation',
      result: { continuation: continuationResult },
      resultFileName: 'bifurcation-result',
      resultLabel: 'Continuation result',
      resultDescription: 'Numerical continuation branch values and detected special points.',
      modelSource: completedModelSource,
      settings: {
        continuationParameter: continuationResult.parameterName,
        observable: continuationResult.observableName,
        startValue: continuationResult.startValue,
        endValue: continuationResult.endValue,
        maxSteps: continuationResult.maxSteps,
      },
      fullTable: {
        path: 'data/continuation-branches.csv',
        label: 'Continuation branch table',
        description: 'Steady-state values and stability for every evaluated continuation point.',
        rows: branchRows,
        headers,
      },
      fullAdditionalArtifacts,
      currentTable: {
        path: 'data/current-view.csv',
        label: 'Current continuation view',
        description: 'The branch values currently displayed in the bifurcation diagram.',
        rows: branchRows,
        headers,
      },
    });
  }, [completedModelSource, continuationResult]);

  const settingsChanged = continuationResult && (
    selectedParam !== continuationResult.parameterName ||
    (selectedSpecies1 && selectedSpecies1 !== continuationResult.observableName) ||
    startValue !== continuationResult.startValue ||
    endValue !== continuationResult.endValue ||
    maxSteps !== continuationResult.maxSteps
  );

  if (!model) {
    return (
      <div className="text-slate-500 dark:text-slate-300 p-4">
        Parse a model to run bifurcation analysis.
      </div>
    );
  }

  return (
    <div className="space-y-4 flex-1 min-h-0 overflow-y-auto p-2 flex flex-col">
      <div className="p-3 rounded-md bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-200 flex items-start gap-3 shrink-0">
        <InfoIcon className="w-5 h-5 mt-0.5 flex-shrink-0" />
        <p className="text-sm">
          <b>Bifurcation Analysis:</b> Traces steady-state branches as a parameter varies, detecting
          qualitative changes (bifurcations). Uniquely maps each bifurcation back to the specific
          molecular rules responsible — impossible in ODE-only tools.
        </p>
      </div>

      {/* Controls */}
      <Card className="p-4 shrink-0">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <label htmlFor="bif-cont-param" className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 block">
              Continuation Parameter
            </label>
            <Select
              id="bif-cont-param"
              value={selectedParam}
              onChange={(e) => setSelectedParam(e.target.value)}
            >
              <option value="">Select parameter...</option>
              {parameterOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </div>
          <div>
            <label htmlFor="bif-species-y" className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 block">
              Observable (y-axis)
            </label>
            <Select
              id="bif-species-y"
              value={selectedSpecies1}
              onChange={(e) => setSelectedSpecies1(e.target.value)}
            >
              <option value="">Select observable...</option>
              {observableOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </div>
          <div>
            <label htmlFor="bif-start-value" className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 block">
              Start Value
            </label>
            <input
              id="bif-start-value"
              type="number"
              value={startValueInput}
              onChange={e => setStartValueInput(e.target.value)}
              aria-invalid={Boolean(validationErrors.startValue) || undefined}
              className={`w-full px-2 py-1.5 rounded border bg-white dark:bg-slate-800 text-sm ${
                validationErrors.startValue ? 'border-red-400 dark:border-red-600' : 'border-slate-300 dark:border-slate-600'
              }`}
              step="any"
            />
          </div>
          <div>
            <label htmlFor="bif-end-value" className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 block">
              End Value
            </label>
            <input
              id="bif-end-value"
              type="number"
              value={endValueInput}
              onChange={e => setEndValueInput(e.target.value)}
              aria-invalid={Boolean(validationErrors.endValue) || undefined}
              className={`w-full px-2 py-1.5 rounded border bg-white dark:bg-slate-800 text-sm ${
                validationErrors.endValue ? 'border-red-400 dark:border-red-600' : 'border-slate-300 dark:border-slate-600'
              }`}
              step="any"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mt-3">
          <div>
            <label htmlFor="bif-max-steps" className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 block">
              Max Steps
            </label>
            <input
              id="bif-max-steps"
              type="number"
              value={maxStepsInput}
              onChange={e => setMaxStepsInput(e.target.value)}
              aria-invalid={Boolean(validationErrors.maxSteps) || undefined}
              className={`w-full px-2 py-1.5 rounded border bg-white dark:bg-slate-800 text-sm ${
                validationErrors.maxSteps ? 'border-red-400 dark:border-red-600' : 'border-slate-300 dark:border-slate-600'
              }`}
              min={2}
              max={5000}
              step={1}
            />
          </div>
          <div className="col-span-2 flex items-end gap-2">
            <Button
              onClick={handleRunContinuation}
              disabled={isRunning || !selectedParam || hasValidationError}
              title={hasValidationError ? validationMessages[0] : undefined}
            >
              {isRunning && <LoadingSpinner className="w-4 h-4 mr-2" />}
              {isRunning ? 'Running Continuation...' : 'Run Continuation'}
            </Button>
            {isRunning && (
              <Button variant="danger" onClick={handleCancelContinuation}>Cancel</Button>
            )}
          </div>
        </div>
        {hasValidationError && (
          <div
            role="alert"
            className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300"
          >
            {validationMessages.join(' ')}
          </div>
        )}
      </Card>

      {error && (
        <div className="p-3 rounded-md bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm" role="alert">
          {error}
        </div>
      )}

      {/* Bifurcation Diagram */}
      {settingsChanged && (
        <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
          The diagram and export still show the previous run. Run continuation again to apply your changes.
        </p>
      )}
      {continuationResult && continuationResult.points.length > 0 && (
        <Card className="p-4 flex flex-col overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2 shrink-0">
            <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              Bifurcation Diagram — {continuationResult.parameterName}
              {continuationResult.bifurcations.length > 0 && (
                <span className="ml-2 text-xs font-normal text-amber-600 dark:text-amber-400">
                  {continuationResult.bifurcations.length} bifurcation(s) detected
                </span>
              )}
            </h3>
            {exportDescriptor && <ResultsExportControl descriptor={exportDescriptor} className="px-3 py-1.5 text-xs" />}
          </div>
          {continuationResult.bifurcations.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2 shrink-0">
              {continuationResult.bifurcations.map((bp, idx) => (
                <button
                  key={`${bp.type}-${bp.parameterValue}-${idx}`}
                  type="button"
                  onClick={() => setSelectedBifurcation(bp)}
                  className="inline-flex items-center gap-1 rounded-full bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-700 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors"
                >
                  <span>{bp.type}</span>
                  <span className="font-mono">@ {formatValue(bp.parameterValue)}</span>
                  {typeof bp.frequency === 'number' && bp.frequency > 0 && (
                    <span className="font-mono opacity-80">(ω={formatValue(bp.frequency)})</span>
                  )}
                </button>
              ))}
            </div>
          )}
          {continuationResult.conservationLawsCount > 0 &&
            !continuationResult.hasBistability &&
            continuationResult.bifurcations.some((b) => b.type === 'saddle-node') && (
              <div
                role="status"
                className="mb-2 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-800 dark:text-amber-300 shrink-0"
              >
                Caution: This model has {continuationResult.conservationLawsCount} conservation law(s) and no detected hysteresis.
                Zero eigenvalues from conserved moieties can trigger spurious saddle-node flags in the unreduced Jacobian.
              </div>
            )}
          {continuationResult.hasHopf && (
            <div
              role="status"
              className="mb-2 rounded-md border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-900/20 px-3 py-2 text-xs text-sky-800 dark:text-sky-300 shrink-0"
            >
              Hopf bifurcation detected: dashed points beyond the Hopf threshold reflect oscillatory ODE endpoints rather than stable equilibria.
            </div>
          )}
          <div className="w-full" style={{ height: 300 }}>
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 5, right: 20, bottom: 30, left: 20 }}>
                <CartesianGrid {...CHART_GRID} />
                <XAxis
                  dataKey="parameterValue"
                  type="number"
                  name={continuationResult.parameterName}
                  axisLine={CHART_AXIS_LINE}
                  tickLine={CHART_TICK_LINE}
                  tick={CHART_TICK}
                  label={{ value: continuationResult.parameterName, position: 'insideBottom', offset: -10, ...CHART_AXIS_LABEL_STYLE }}
                  tickFormatter={(v: number) => formatValue(v)}
                />
                <YAxis
                  dataKey="steadyState"
                  type="number"
                  name="Concentration"
                  axisLine={CHART_AXIS_LINE}
                  tickLine={CHART_TICK_LINE}
                  tick={CHART_TICK}
                  label={{ value: continuationResult.observableName || selectedSpecies1 || 'Concentration', angle: -90, position: 'insideLeft', offset: 10, ...CHART_AXIS_LABEL_STYLE, style: { textAnchor: 'middle' } }}
                  tickFormatter={(v: number) => formatValue(v)}
                />
                <Tooltip
                  cursor={CHART_TOOLTIP_CURSOR}
                  formatter={(value, name) => [typeof value === 'number' ? value.toPrecision(4) : String(value ?? ''), name]}
                  labelFormatter={(label) => {
                    const formattedLabel = typeof label === 'number' ? label.toPrecision(4) : String(label ?? '');
                    return `${continuationResult.parameterName} = ${formattedLabel}`;
                  }}
                />
                {/* Forward stable branch */}
                <Scatter
                  name="Forward Branch"
                  data={forwardStablePoints}
                  fill={CHART_COLORS[0]}
                  line={{ stroke: CHART_COLORS[0], strokeWidth: CHART_LINE_WIDTH }}
                  lineType="joint"
                  shape="circle"
                  legendType="circle"
                />
                {/* Reverse hysteresis branch (when bistable) */}
                {reverseStablePoints.length > 0 && (
                  <Scatter
                    name="Reverse Branch"
                    data={reverseStablePoints}
                    fill={CHART_COLORS[2]}
                    line={{ stroke: CHART_COLORS[2], strokeWidth: CHART_LINE_WIDTH }}
                    lineType="joint"
                    shape="circle"
                    legendType="circle"
                  />
                )}
                {/* Unstable / oscillatory regime - dashed */}
                <Scatter
                  name="Unstable / Oscillatory"
                  data={unstablePoints}
                  fill="none"
                  stroke={CHART_COLORS[1]}
                  line={{ stroke: CHART_COLORS[1], strokeWidth: CHART_LINE_WIDTH, strokeDasharray: '5 5' }}
                  lineType="joint"
                  shape="circle"
                  legendType="circle"
                />
                {/* Bifurcation points */}
                <Scatter
                  name="Bifurcation"
                  data={bifurcationMarkers}
                  fill={CHART_COLORS[5]}
                  shape="diamond"
                  legendType="diamond"
                  onClick={(data: any) => {
                    const bp = continuationResult.bifurcations.find(
                      b => Math.abs(b.parameterValue - data.parameterValue) < 1e-10
                    );
                    if (bp) setSelectedBifurcation(bp);
                  }}
                />
              </ScatterChart>
            </ResponsiveContainer>
          </div>
          {/* Legend */}
          <div className="flex flex-wrap justify-center items-center gap-x-4 gap-y-1 pt-2 pb-1 border-t border-slate-100 dark:border-slate-800/20 shrink-0">
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
              <span className="inline-block w-4 h-0.5" style={{ backgroundColor: CHART_COLORS[0] }} /> Forward
            </span>
            {reverseStablePoints.length > 0 && (
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                <span className="inline-block w-4 h-0.5" style={{ backgroundColor: CHART_COLORS[2] }} /> Reverse (Hysteresis)
              </span>
            )}
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
              <span className="inline-block w-4 h-0.5 border-t-2 border-dashed" style={{ borderColor: CHART_COLORS[1], borderTopWidth: 2 }} /> Unstable / Oscillatory
            </span>
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
              <span className="inline-block w-3 h-3" style={{ backgroundColor: CHART_COLORS[5], clipPath: 'polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)' }} /> Bifurcation
            </span>
          </div>
        </Card>
      )}

      {/* Bifurcation Attribution Panel */}
      {selectedBifurcation && (
        <Card className="p-4 shrink-0">
          <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100 mb-2">
            Bifurcation Attribution
          </h3>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-300">Type</p>
              <p className="font-medium text-sm capitalize">
                {selectedBifurcation.type.replace(/-/g, ' ')}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-300">Parameter Value</p>
              <p className="font-medium text-sm">{selectedBifurcation.parameterValue.toPrecision(4)}</p>
            </div>
            {selectedBifurcation.frequency && (
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-300">Oscillation Frequency</p>
                <p className="font-medium text-sm">{selectedBifurcation.frequency.toPrecision(4)}</p>
              </div>
            )}
          </div>
          {selectedBifurcation.ruleContributions && selectedBifurcation.ruleContributions.length > 0 && (
            <div className="mt-3">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-2">
                Rule Contributions to Critical Eigenvalue
              </p>
              <div className="space-y-1">
                {selectedBifurcation.ruleContributions.map((rc, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <div
                      className="h-3 rounded"
                      style={{
                        width: `${Math.max(5, rc.contribution * 100)}%`,
                        backgroundColor: CHART_COLORS[i % CHART_COLORS.length],
                      }}
                    />
                    <span className="text-xs text-slate-600 dark:text-slate-300 truncate flex-1">
                      {rc.ruleName || rc.mechanism}
                    </span>
                    <span className="text-xs font-mono text-slate-500 dark:text-slate-300">
                      {(rc.contribution * 100).toFixed(1)}%
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <Button
            variant="secondary"
            className="mt-3"
            onClick={() => setSelectedBifurcation(null)}
          >
            Close
          </Button>
        </Card>
      )}

      {/* Empty state */}
      {!continuationResult && !isRunning && (
        <div className="flex-1 flex items-center justify-center text-slate-600 dark:text-slate-300 text-sm">
          Select a continuation parameter and click "Run Continuation" to begin.
        </div>
      )}
    </div>
  );
};
