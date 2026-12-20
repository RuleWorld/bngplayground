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

interface NullclinePointUI {
  x: number;
  y: number;
}

interface FixedPointUI {
  x: number;
  y: number;
  type: string;
}

interface ContinuationResultUI {
  points: ContinuationPointUI[];
  bifurcations: BifurcationPointUI[];
  branches: number;
  parameterName: string;
  observableName: string;
}

interface NullclineResultUI {
  xNullclines: Array<{ points: NullclinePointUI[] }>;
  yNullclines: Array<{ points: NullclinePointUI[] }>;
  vectorField: Array<{ x: number; y: number; dx: number; dy: number }>;
  fixedPoints: FixedPointUI[];
  xRange?: [number, number];
  yRange?: [number, number];
  /** True when model has >2 species: phase plane is a 2D slice at ss values */
  isSlice?: boolean;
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
  const [selectedSpecies2, setSelectedSpecies2] = useState<string>('');
  const [startValue, setStartValue] = useState<number>(0.001);
  const [endValue, setEndValue] = useState<number>(10);
  const [maxSteps, setMaxSteps] = useState<number>(500);
  const [isRunning, setIsRunning] = useState(false);
  const [continuationResult, setContinuationResult] = useState<ContinuationResultUI | null>(null);
  const [nullclineResult, setNullclineResult] = useState<NullclineResultUI | null>(null);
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
      setSelectedSpecies2('');
    } else {
      setSelectedParam('');
      setSelectedSpecies1('');
      setSelectedSpecies2('');
    }
    setContinuationResult(null);
    setNullclineResult(null);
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

  const speciesOptions = useMemo(() => {
    if (!model || !model.species) return [];
    return model.species.map(s => ({ value: s.name, label: s.name }));
  }, [model]);

  const handleCancelContinuation = useCallback(() => {
    runGenerationRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsRunning(false);
  }, []);

  const handleRunContinuation = useCallback(async () => {
    if (!model || !selectedParam) return;
    if (!Number.isFinite(startValue) || !Number.isFinite(endValue) || startValue === endValue) {
      setError('Start and end parameter values must be distinct finite numbers.');
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const runId = ++runGenerationRef.current;

    setIsRunning(true);
    setError(null);
    setContinuationResult(null);
    setNullclineResult(null);
    setSelectedBifurcation(null);

    try {
      const source = bnglText || getRegisteredModelSource(model);
      if (source && typeof Worker !== 'undefined' && typeof bnglService?.analyze === 'function') {
        const parameterOverrides = bnglService.getParameterOverridesForSource?.(source);
        const count = Math.max(2, Math.min(maxSteps, 60));
        const forwardValues = Array.from({ length: count }, (_, i) =>
          startValue + ((endValue - startValue) * i) / (count - 1),
        );
        const [{ result: bif }, scanRes] = await Promise.all([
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
        ]);

        if (controller.signal.aborted || runGenerationRef.current !== runId) {
          return;
        }

        const targetObs =
          (selectedSpecies1 && scanRes.observableNames.includes(selectedSpecies1)
            ? selectedSpecies1
            : scanRes.observableNames[0]) || '';

        const bifurcations: BifurcationPointUI[] = (bif.bifurcations ?? []).map((b) => ({
          parameterValue: Number(b.paramValue ?? 0),
          type: normalizeBifurcationType(b.type),
          frequency: b.frequency,
        }));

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
  }, [bnglText, model, selectedParam, selectedSpecies1, startValue, endValue, maxSteps]);

  const stablePoints = useMemo(() =>
    continuationResult?.points.filter(p => p.stable) ?? [], [continuationResult]);
  const unstablePoints = useMemo(() =>
    continuationResult?.points.filter(p => !p.stable) ?? [], [continuationResult]);
  const bifurcationMarkers = useMemo(() =>
    continuationResult?.bifurcations.map(b => ({
      parameterValue: b.parameterValue,
      steadyState: stablePoints.length > 0
        ? stablePoints.reduce((closest, p) =>
            Math.abs(p.parameterValue - b.parameterValue) < Math.abs(closest.parameterValue - b.parameterValue)
              ? p : closest
          ).steadyState
        : 0,
      type: b.type,
    })) ?? [], [continuationResult, stablePoints]);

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
      result: { continuation: continuationResult, nullclines: nullclineResult },
      resultFileName: 'bifurcation-result',
      resultLabel: 'Continuation and phase-plane result',
      resultDescription: 'Numerical continuation branch values, detected special points, and optional nullcline data.',
      modelSource: completedModelSource,
      settings: {
        continuationParameter: selectedParam,
        species1: selectedSpecies1,
        species2: selectedSpecies2 || undefined,
        startValue,
        endValue,
        maxSteps,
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
  }, [completedModelSource, continuationResult, endValue, maxSteps, nullclineResult, selectedParam, selectedSpecies1, selectedSpecies2, startValue]);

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
              value={startValue}
              onChange={e => setStartValue(Number(e.target.value))}
              className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm"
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
              value={endValue}
              onChange={e => setEndValue(Number(e.target.value))}
              className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm"
              step="any"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
          <div>
            <label htmlFor="bif-species-2" className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 block">
              Phase Portrait Species 2
            </label>
            <Select
              id="bif-species-2"
              value={selectedSpecies2}
              onChange={(e) => setSelectedSpecies2(e.target.value)}
            >
              <option value="">(None - 1D only)</option>
              {speciesOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </div>
          <div>
            <label htmlFor="bif-max-steps" className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 block">
              Max Steps
            </label>
            <input
              id="bif-max-steps"
              type="number"
              value={maxSteps}
              onChange={e => setMaxSteps(Number(e.target.value))}
              className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm"
              min={10}
              max={5000}
            />
          </div>
          <div className="col-span-2 flex items-end gap-2">
            <Button onClick={handleRunContinuation} disabled={isRunning || !selectedParam}>
              {isRunning && <LoadingSpinner className="w-4 h-4 mr-2" />}
              {isRunning ? 'Running Continuation...' : 'Run Continuation'}
            </Button>
            {isRunning && (
              <Button variant="danger" onClick={handleCancelContinuation}>Cancel</Button>
            )}
          </div>
        </div>
      </Card>

      {error && (
        <div className="p-3 rounded-md bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm" role="alert">
          {error}
        </div>
      )}

      {/* Bifurcation Diagram */}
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
                {/* Stable branch - solid */}
                <Scatter
                  name="Stable"
                  data={stablePoints}
                  fill={CHART_COLORS[0]}
                  line={{ stroke: CHART_COLORS[0], strokeWidth: CHART_LINE_WIDTH }}
                  lineType="joint"
                  shape="circle"
                  legendType="circle"
                />
                {/* Unstable branch - dashed */}
                <Scatter
                  name="Unstable"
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
              <span className="inline-block w-4 h-0.5" style={{ backgroundColor: CHART_COLORS[0] }} /> Stable
            </span>
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
              <span className="inline-block w-4 h-0.5 border-t-2 border-dashed" style={{ borderColor: CHART_COLORS[1], borderTopWidth: 2 }} /> Unstable
            </span>
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
              <span className="inline-block w-3 h-3" style={{ backgroundColor: CHART_COLORS[5], clipPath: 'polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)' }} /> Bifurcation
            </span>
          </div>
        </Card>
      )}

      {/* Phase Portrait (Nullclines) */}
      {nullclineResult && selectedSpecies2 && (() => {
        // Each NullclineCurve is a connected segment from marching squares — keep them separate
        const xSegments = nullclineResult.xNullclines.map(c =>
          c.points.filter(p => isFinite(p.x) && isFinite(p.y))
        ).filter(pts => pts.length >= 2);
        const ySegments = nullclineResult.yNullclines.map(c =>
          c.points.filter(p => isFinite(p.x) && isFinite(p.y))
        ).filter(pts => pts.length >= 2);
        const fixedPts = (nullclineResult.fixedPoints ?? []).filter(
          p => isFinite(p.x) && isFinite(p.y)
        );

        const xDomain = nullclineResult.xRange ?? [0, 1] as [number, number];
        const yDomain = nullclineResult.yRange ?? [0, 1] as [number, number];

        // Custom SVG layer that draws polylines for each nullcline segment
        // viewBox coordinates: data → pixel via linear scale using chart dimensions
        const NullclineOverlay = (props: any) => {
          const { xAxisMap, yAxisMap } = props;
          const xAxis = xAxisMap && Object.values(xAxisMap as Record<string, any>)[0];
          const yAxis = yAxisMap && Object.values(yAxisMap as Record<string, any>)[0];
          if (!xAxis || !yAxis) return null;
          const toPixel = (x: number, y: number) => ({
            px: xAxis.scale(x),
            py: yAxis.scale(y),
          });
          return (
            <g>
              {xSegments.map((pts, si) => (
                <polyline
                  key={`xnc-${si}`}
                  fill="none"
                  stroke={CHART_COLORS[0]}
                  strokeWidth={CHART_LINE_WIDTH}
                  strokeLinejoin="round"
                  points={pts.map(p => { const { px, py } = toPixel(p.x, p.y); return `${px},${py}`; }).join(' ')}
                />
              ))}
              {ySegments.map((pts, si) => (
                <polyline
                  key={`ync-${si}`}
                  fill="none"
                  stroke={CHART_COLORS[1]}
                  strokeWidth={CHART_LINE_WIDTH}
                  strokeLinejoin="round"
                  points={pts.map(p => { const { px, py } = toPixel(p.x, p.y); return `${px},${py}`; }).join(' ')}
                />
              ))}
            </g>
          );
        };

        return (
          <Card className="p-4 flex flex-col overflow-hidden">
            <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100 mb-2 shrink-0">
              Phase Portrait — {selectedSpecies1} vs {selectedSpecies2}
            </h3>
            {nullclineResult.isSlice && (
              <p className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30 rounded px-2 py-1 mb-2 shrink-0">
                2D slice — other species fixed at converged steady-state values.
                Fixed-point markers may not correspond to exact system equilibria.
              </p>
            )}
            <div className="w-full" style={{ height: 300 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 5, right: 20, bottom: 30, left: 20 }}>
                  <CartesianGrid {...CHART_GRID} />
                  <XAxis
                    dataKey="x" type="number" name={selectedSpecies1}
                    axisLine={CHART_AXIS_LINE} tickLine={CHART_TICK_LINE} tick={CHART_TICK}
                    domain={xDomain}
                    label={{ value: selectedSpecies1, position: 'insideBottom', offset: -10, ...CHART_AXIS_LABEL_STYLE }}
                    tickFormatter={(v: number) => formatValue(v)}
                    allowDataOverflow
                  />
                  <YAxis
                    dataKey="y" type="number" name={selectedSpecies2}
                    axisLine={CHART_AXIS_LINE} tickLine={CHART_TICK_LINE} tick={CHART_TICK}
                    domain={yDomain}
                    label={{ value: selectedSpecies2, angle: -90, position: 'insideLeft', offset: 10, ...CHART_AXIS_LABEL_STYLE, style: { textAnchor: 'middle' } }}
                    tickFormatter={(v: number) => formatValue(v)}
                    allowDataOverflow
                  />
                  <Tooltip cursor={CHART_TOOLTIP_CURSOR} formatter={(v: any) => [typeof v === 'number' ? formatValue(v) : v]} />
                  {/* SVG polyline overlay for nullclines */}
                  <NullclineOverlay />
                  {/* Fixed points */}
                  <Scatter
                    data={fixedPts}
                    fill={CHART_COLORS[5]}
                    shape="diamond"
                    name="Fixed Points"
                    legendType="diamond"
                  />
                </ScatterChart>
              </ResponsiveContainer>
            </div>
            {/* Legend */}
            <div className="flex flex-wrap justify-center items-center gap-x-4 gap-y-1 pt-2 pb-1 border-t border-slate-100 dark:border-slate-800/20 shrink-0">
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                <span className="inline-block w-4 h-0.5" style={{ backgroundColor: CHART_COLORS[0] }} />
                d[{selectedSpecies1}]/dt = 0
              </span>
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                <span className="inline-block w-4 h-0.5" style={{ backgroundColor: CHART_COLORS[1] }} />
                d[{selectedSpecies2}]/dt = 0
              </span>
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                <span className="inline-block w-3 h-3" style={{ backgroundColor: CHART_COLORS[5], clipPath: 'polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)' }} />
                Fixed Points
              </span>
            </div>
          </Card>
        );
      })()}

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
        <div className="flex-1 flex items-center justify-center text-slate-400 dark:text-slate-300 text-sm">
          Select a continuation parameter and click "Run Continuation" to begin.
        </div>
      )}
    </div>
  );
};
