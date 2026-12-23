import { secureRandom } from "../../src/utils/secureRandom";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { bnglService } from '../../services/bnglService';
import { getRegisteredModelSource } from '../../services/modelSourceRegistry';
import type { ABCSMCProgress } from '../../services/analysis/inference/ABCSMC';
import { BNGLModel } from '../../types';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';
import { checkBounds } from '../../services/analysis/fitDiagnostics';
import { observationMatrix, parseExperimentalData } from '../../src/services/data/experimentalData';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer
} from 'recharts';
import { formatValue } from '../../src/utils/formatValue';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor, createTextArtifact } from '../../services/resultsExport';
import { toCsvTable } from '../../src/utils/download';

interface ABCSMCTabProps {
  model: BNGLModel | null;
  bnglText?: string;
}

interface PosteriorResult {
  posteriorSummary: Record<string, { mean: number; priorMin: number; priorMax: number }>;
  numParticles: number;
  totalSimulations: number;
  settings: Record<string, unknown>;
}
const DEFAULT_DATA = `time, A, B
0, 100, 0
10, 60, 40
20, 36, 64
30, 22, 78
50, 8, 92`;

export interface AbcPriorSpec {
  min: string;
  max: string;
  active: boolean;
}

export function buildInitialAbcPriors(
  parameters: Record<string, number>,
): Record<string, AbcPriorSpec> {
  const entries = Object.entries(parameters);
  const initial: Record<string, AbcPriorSpec> = {};
  let activeCount = 0;

  for (const [name, value] of entries) {
    const safeMin = !Number.isFinite(value) || value === 0
      ? 0
      : Number((value > 0 ? value / 10 : value * 10).toPrecision(6));
    const safeMax = !Number.isFinite(value) || value === 0
      ? 1
      : Number((value > 0 ? value * 10 : value / 10).toPrecision(6));
    const matched = name === 'ka' || name === 'kd' || name.endsWith('0');
    if (matched) activeCount += 1;
    initial[name] = {
      min: String(safeMin),
      max: String(safeMax),
      active: matched,
    };
  }

  // Fallback for models whose parameter names don't match ka/kd/*0 (e.g. LR, Faeder 2003)
  if (activeCount === 0) {
    for (const [name] of entries.slice(0, 2)) {
      initial[name].active = true;
    }
  }

  return initial;
}

export interface AbcSmcConfigValidation {
  nParticles: number;
  nPopulations: number;
  nParticlesError: string | null;
  nPopulationsError: string | null;
  priorErrors: Record<string, string>;
  firstPriorError: string | null;
  isValid: boolean;
}

export function validateAbcSmcConfig(raw: {
  nParticles: string;
  nPopulations: string;
  priors: Record<string, AbcPriorSpec>;
}): AbcSmcConfigValidation {
  const trimmedParticles = raw.nParticles.trim();
  const parsedParticles = Number(trimmedParticles);
  const nParticlesError =
    trimmedParticles === '' || !Number.isFinite(parsedParticles) || !Number.isInteger(parsedParticles) || parsedParticles < 10 || parsedParticles > 5000
      ? 'Enter a whole number of particles between 10 and 5000 (e.g. 200).'
      : null;

  const trimmedPopulations = raw.nPopulations.trim();
  const parsedPopulations = Number(trimmedPopulations);
  const nPopulationsError =
    trimmedPopulations === '' || !Number.isFinite(parsedPopulations) || !Number.isInteger(parsedPopulations) || parsedPopulations < 1 || parsedPopulations > 50
      ? 'Enter a whole number of populations between 1 and 50 (e.g. 5).'
      : null;

  const priorErrors: Record<string, string> = {};
  let firstPriorError: string | null = null;
  for (const [name, spec] of Object.entries(raw.priors)) {
    if (!spec.active) continue;
    const minStr = spec.min.trim();
    const maxStr = spec.max.trim();
    const minVal = Number(minStr);
    const maxVal = Number(maxStr);
    if (minStr === '' || maxStr === '' || !Number.isFinite(minVal) || !Number.isFinite(maxVal) || minVal >= maxVal) {
      const msg = `Prior range for ${name} must have finite numbers with min < max.`;
      priorErrors[name] = msg;
      if (!firstPriorError) firstPriorError = msg;
    }
  }

  return {
    nParticles: nParticlesError ? 200 : parsedParticles,
    nPopulations: nPopulationsError ? 5 : parsedPopulations,
    nParticlesError,
    nPopulationsError,
    priorErrors,
    firstPriorError,
    isValid: nParticlesError === null && nPopulationsError === null && firstPriorError === null,
  };
}

export const ABCSMCTab: React.FC<ABCSMCTabProps> = ({ model, bnglText }) => {
  const [isRunning, setIsRunning] = useState(false);
  const [result, setResult] = useState<PosteriorResult | null>(null);
  const [progress, setProgress] = useState<ABCSMCProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [completedModelSource, setCompletedModelSource] = useState<string | null>(null);
  const [completedExperimentalData, setCompletedExperimentalData] = useState<Array<{ time: number; values: Record<string, number> }>>([]);
  const abortControllerRef = useRef<AbortController | null>(null);
  const runGenerationRef = useRef(0);

  useEffect(() => {
    return () => {
      runGenerationRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [model]);

  // Configuration
  const [nParticlesInput, setNParticlesInput] = useState('200');
  const [nPopulationsInput, setNPopulationsInput] = useState('5');
  const [dataInput, setDataInput] = useState(DEFAULT_DATA);
  const [priors, setPriors] = useState<Record<string, AbcPriorSpec>>({});

  // Reset priors from model parameters whenever the model changes
  const [prevModel, setPrevModel] = useState<BNGLModel | null>(null);
  if (model !== prevModel) {
    setPrevModel(model);
    setIsRunning(false);
    setProgress(null);
    setResult(null);
    setError(null);
    setCompletedModelSource(null);
    setCompletedExperimentalData([]);
    if (!model) {
      setPriors({});
    } else {
      setPriors(buildInitialAbcPriors(model.parameters));
    }
  }

  const configValidation = useMemo(
    () => validateAbcSmcConfig({ nParticles: nParticlesInput, nPopulations: nPopulationsInput, priors }),
    [nParticlesInput, nPopulationsInput, priors],
  );
  const nParticles = configValidation.nParticles;
  const nPopulations = configValidation.nPopulations;

  const activePriors = useMemo(() => {
    return Object.entries(priors)
      .filter(([_, p]) => p.active)
      .map(([name, p]) => ({
        name,
        distribution: 'uniform' as const,
        min: Number(p.min),
        max: Number(p.max)
      }));
  }, [priors]);

  const { parsedData, dataError } = useMemo(() => {
    if (!dataInput.trim()) return { parsedData: [], dataError: null };
    try {
      return { parsedData: parseExperimentalData(dataInput), dataError: null };
    } catch (err: any) {
      return { parsedData: [], dataError: err.message };
    }
  }, [dataInput]);

  const observableNames = useMemo(() => (model ? model.observables.map(o => o.name) : []), [model]);
  const dataObsNames = useMemo(() => (parsedData.length > 0 ? Object.keys(parsedData[0].values) : []), [parsedData]);
  const sharedObsNames = useMemo(() => dataObsNames.filter(n => observableNames.includes(n)), [dataObsNames, observableNames]);

  const canRun =
    configValidation.isValid &&
    activePriors.length > 0 &&
    parsedData.length > 0 &&
    sharedObsNames.length > 0 &&
    !isRunning &&
    !dataError;

  const disabledReason = useMemo(() => {
    if (isRunning) return 'Inference is currently running';
    if (configValidation.nParticlesError) return configValidation.nParticlesError;
    if (configValidation.nPopulationsError) return configValidation.nPopulationsError;
    if (configValidation.firstPriorError) return configValidation.firstPriorError;
    if (activePriors.length === 0) return 'Select at least one parameter in Priors Configuration';
    if (dataError) return `Fix experimental data error: ${dataError}`;
    if (parsedData.length === 0) return 'Provide experimental data or click Auto-Generate';
    if (sharedObsNames.length === 0) return 'Experimental data columns must match model observables — click Auto-Generate or update the CSV headers.';
    return undefined;
  }, [activePriors.length, configValidation, dataError, isRunning, parsedData.length, sharedObsNames.length]);

  const handleCancel = () => {
    runGenerationRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsRunning(false);
    setProgress(null);
  };

  const handleRun = async () => {
    if (!model || !canRun) return;

    abortControllerRef.current?.abort();
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const runId = ++runGenerationRef.current;

    setIsRunning(true);
    setError(null);
    setResult(null);
    setCompletedModelSource(null);
    setCompletedExperimentalData([]);
    setProgress(null);

    try {
      const source = bnglText || getRegisteredModelSource(model);
      if (!source || typeof Worker === 'undefined' || typeof bnglService?.analyze !== 'function') {
        throw new Error('ABC-SMC inference requires the loaded BNGL source and BNG3 WASM worker.');
      }

      checkBounds(activePriors);
      if (!Number.isInteger(nParticles) || nParticles < 10 || !Number.isInteger(nPopulations) || nPopulations < 1) {
        throw new Error('Choose at least 10 particles and one population, both whole numbers.');
      }
      const parameterOverrides = bnglService.getParameterOverridesForSource?.(source);
      const { result: bng3Abc } = await bnglService.analyze<{
        numParticles: number;
        totalEvaluations: number;
        posteriorMean: number[];
      }>('abc_smc', {
        bnglSource: source,
        ...(parameterOverrides ? { parameterOverrides } : {}),
        analysisOptions: {
          parameter_names: activePriors.map((p) => p.name),
          observable_names: sharedObsNames,
          time_points: parsedData.map((d) => d.time),
          lower_bounds: activePriors.map((p) => p.min),
          upper_bounds: activePriors.map((p) => p.max),
          observed_values: observationMatrix(parsedData, sharedObsNames),
          distance: 'rmse',
          num_particles: Math.max(10, nParticles),
          max_populations: Math.max(1, nPopulations),
          max_evaluations_per_pop: Math.max(20, nParticles * 4),
        },
      }, { signal: abortController.signal });

      if (runGenerationRef.current !== runId || abortController.signal.aborted) {
        return;
      }

      if (!Number.isInteger(bng3Abc.numParticles) || bng3Abc.numParticles < 1 ||
          !Number.isInteger(bng3Abc.totalEvaluations) || bng3Abc.totalEvaluations < bng3Abc.numParticles ||
          bng3Abc.posteriorMean?.length !== activePriors.length || !bng3Abc.posteriorMean.every(Number.isFinite)) {
        throw new Error('BNG3 returned an empty or invalid posterior.');
      }
      setResult({
        posteriorSummary: Object.fromEntries(activePriors.map((p, i) => [p.name, {
          mean: bng3Abc.posteriorMean[i], priorMin: p.min, priorMax: p.max,
        }])),
        numParticles: bng3Abc.numParticles,
        totalSimulations: bng3Abc.totalEvaluations,
        settings: { particles: nParticles, maxPopulations: nPopulations, activePriors, observableNames: sharedObsNames },
      });
      setCompletedModelSource(bnglText || source);
      setCompletedExperimentalData(parsedData);
    } catch (err: any) {
      if (runGenerationRef.current === runId && !abortController.signal.aborted && err?.name !== 'AbortError') {
        setError(err?.message || "Bayesian inference failed");
      }
    } finally {
      if (abortControllerRef.current === abortController) {
        abortControllerRef.current = null;
      }
      if (runGenerationRef.current === runId) {
        setIsRunning(false);
      }
    }
  };

  const chartData = useMemo(() => {
    if (!result?.posteriorSummary) return [];
    return Object.entries(result.posteriorSummary).map(
      ([name, stats]) => ({
        name,
        mean: stats.mean,
        priorMin: stats.priorMin,
        priorMax: stats.priorMax,
      }),
    );
  }, [result]);

  const exportDescriptor = useMemo(() => {
    if (!result) return null;
    const posteriorRows = Object.entries(result.posteriorSummary).map(([parameter, stats]) => ({
      parameter,
      posterior_mean: stats.mean,
      prior_min: stats.priorMin,
      prior_max: stats.priorMax,
    }));
    const posteriorHeaders = ['parameter', 'posterior_mean', 'prior_min', 'prior_max'];
    const inputHeaders = ['time', ...Array.from(new Set(completedExperimentalData.flatMap((point) => Object.keys(point.values))))];
    const inputRows = completedExperimentalData.map((point) => ({ time: point.time, ...point.values }));
    const fullAdditionalArtifacts = completedExperimentalData.length > 0
      ? [createTextArtifact({
        id: 'abc-input-data',
        label: 'Experimental data used for inference',
        kind: 'data',
        description: 'The parsed measurement table used by the completed ABC-SMC run.',
        format: { value: 'csv', label: 'CSV' },
        path: 'data/experimental-data.csv',
        mimeType: 'text/csv',
        selectedByDefault: true,
        estimatedBytes: inputRows.length * Math.max(1, inputHeaders.length) * 18,
        build: () => toCsvTable(inputRows, inputHeaders),
      })]
      : [];

    return createStructuredAnalysisResultsExportDescriptor({
      analysisType: 'ABC-SMC inference',
      filenamePrefix: 'abc-smc',
      result,
      resultFileName: 'posterior-result',
      resultLabel: 'Posterior means and run counts',
      resultDescription: 'Posterior means, prior bounds, returned particle count and number of evaluations.',
      modelSource: completedModelSource,
      settings: result.settings,
      fullTable: {
        path: 'data/posterior-summary.csv',
        label: 'Posterior summary table',
        description: 'Posterior means and uniform prior bounds.',
        rows: posteriorRows,
        headers: posteriorHeaders,
      },
      fullAdditionalArtifacts,
      currentTable: {
        path: 'data/current-view.csv',
        label: 'Current posterior summary',
        description: 'Posterior summary values shown for the current inference result.',
        rows: posteriorRows,
        headers: posteriorHeaders,
      },
    });
  }, [completedExperimentalData, completedModelSource, result]);

  if (!model) return null;

  return (
    <div className="flex flex-col lg:flex-row gap-6 h-full overflow-hidden">
      {/* Sidebar: Configuration */}
      <div className="w-full lg:w-80 flex flex-col gap-6 overflow-y-auto lg:pr-2 flex-shrink-0">
        <Card className="p-5 border-t-4 border-t-indigo-500 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold text-slate-800 dark:text-slate-100 text-sm uppercase tracking-tight">ABC-SMC Control</h3>
            <div className={`w-2 h-2 rounded-full ${isRunning ? 'bg-amber-500 animate-pulse' : 'bg-slate-300'}`} />
          </div>

          <div className="space-y-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="abc-smc-particles" className="text-xs font-semibold text-slate-500 dark:text-slate-400">Particle Count</label>
              <Input
                id="abc-smc-particles"
                type="number"
                min={10}
                max={5000}
                step={1}
                value={nParticlesInput}
                onChange={e => setNParticlesInput(e.target.value)}
                aria-invalid={configValidation.nParticlesError ? 'true' : 'false'}
                disabled={isRunning}
                className={`h-9 ${configValidation.nParticlesError ? 'border-red-500 focus:ring-red-500' : ''}`}
              />
              {configValidation.nParticlesError ? (
                <p role="alert" className="text-[11px] font-medium text-red-600 dark:text-red-400">{configValidation.nParticlesError}</p>
              ) : (
                <p className="text-[10px] text-slate-600 dark:text-slate-400">Higher = better resolution, slower run (10–5000).</p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="abc-smc-populations" className="text-xs font-semibold text-slate-500 dark:text-slate-400">Populations</label>
              <Input
                id="abc-smc-populations"
                type="number"
                min={1}
                max={50}
                step={1}
                value={nPopulationsInput}
                onChange={e => setNPopulationsInput(e.target.value)}
                aria-invalid={configValidation.nPopulationsError ? 'true' : 'false'}
                disabled={isRunning}
                className={`h-9 ${configValidation.nPopulationsError ? 'border-red-500 focus:ring-red-500' : ''}`}
              />
              {configValidation.nPopulationsError ? (
                <p role="alert" className="text-[11px] font-medium text-red-600 dark:text-red-400">{configValidation.nPopulationsError}</p>
              ) : (
                <p className="text-[10px] text-slate-600 dark:text-slate-400">Number of tolerance reduction steps (1–50).</p>
              )}
            </div>

            <Button
              onClick={handleRun}
              disabled={!canRun}
              title={disabledReason}
              className="w-full h-10 mt-2 font-bold bg-indigo-600 hover:bg-indigo-700 active:scale-[0.98] transition-all"
            >
              {isRunning ? (
                <div className="flex items-center gap-2">
                  <LoadingSpinner className="w-4 h-4" />
                  <span>Processing...</span>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-lg">⚡</span>
                  <span>Start Inference</span>
                </div>
              )}
            </Button>

            {isRunning && (
              <Button
                variant="danger"
                onClick={handleCancel}
                className="w-full h-9 text-xs font-semibold"
              >
                Cancel
              </Button>
            )}

            {!isRunning && !canRun && disabledReason && (
              <p role="status" className="text-[11px] text-amber-700 dark:text-amber-400 mt-2 font-medium">
                ⚠️ {disabledReason}
              </p>
            )}

            {isRunning && progress && (
              <div className="mt-4 p-4 bg-indigo-50/50 dark:bg-indigo-900/10 rounded-lg border border-indigo-100 dark:border-indigo-800/50">
                <div className="flex justify-between text-[11px] font-bold text-indigo-700 dark:text-indigo-400 mb-2">
                  <span>Pop {progress.population + 1} / {progress.totalPopulations}</span>
                  <span>Dist: {formatValue(progress.bestDistance)}</span>
                </div>
                <div className="w-full bg-slate-200 dark:bg-slate-700 h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-indigo-500 h-full transition-all duration-500 ease-out"
                    style={{ width: `${((progress.population + 1) / progress.totalPopulations) * 100}%` }}
                  />
                </div>
                <div className="mt-3 grid grid-cols-1 gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                  <div className="flex justify-between font-mono">
                    <span>Simulations:</span>
                    <span className="font-bold text-slate-700 dark:text-slate-200">{progress.nSimulations.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between font-mono">
                    <span>Acceptance Rate:</span>
                    <span className="font-bold text-slate-700 dark:text-slate-200">
                      {progress.nSimulations > 0 ? ((nParticles / progress.nSimulations) * 100).toFixed(2) : '0'}%
                    </span>
                  </div>
                </div>
              </div>
            )}

            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-900/50 text-red-600 dark:text-red-400 rounded-lg text-xs font-medium animate-in fade-in slide-in-from-top-1">
                ⚠️ {error}
              </div>
            )}
          </div>
        </Card>

        <Card className="p-5 flex flex-col min-h-[400px]">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold text-slate-800 dark:text-slate-100 text-sm uppercase tracking-tight">Priors Configuration</h3>
            <span className="text-[10px] font-bold px-2 py-0.5 bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-800 rounded">{activePriors.length} Selected</span>
          </div>

          <div className="overflow-y-auto flex-1 -mr-2 pr-2 space-y-1">
            {Object.entries(model.parameters).map(([name, value]) => {
              const spec = priors[name] || { min: '0', max: '1', active: false };
              const priorError = configValidation.priorErrors[name];
              return (
                <div
                  key={name}
                  className={`group flex flex-col gap-2 p-3 rounded-lg border transition-all ${
                    spec.active
                      ? priorError
                        ? 'border-red-300 bg-red-50/30 dark:bg-red-950/30 dark:border-red-800/60'
                        : 'border-indigo-200 bg-indigo-50/20 dark:bg-indigo-950/30 dark:border-indigo-800/40'
                      : 'border-transparent opacity-60 grayscale hover:grayscale-0 hover:bg-slate-50 dark:bg-slate-900/50'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={spec.active}
                        onChange={e => setPriors(prev => ({...prev, [name]: {...prev[name], active: e.target.checked}}))}
                        disabled={isRunning}
                        className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span className="text-xs font-mono font-bold truncate max-w-[120px]">{name}</span>
                    </label>
                    <span className="text-[10px] font-mono text-slate-600 dark:text-slate-300">cur: {formatValue(value)}</span>
                  </div>

                  {spec.active && (
                    <>
                      <div className="flex items-center gap-2 animate-in fade-in zoom-in-95 duration-200">
                        <div className="flex-1">
                          <input
                            type="number"
                            step="any"
                            value={spec.min}
                            onChange={e => setPriors(prev => ({...prev, [name]: {...prev[name], min: e.target.value}}))}
                            aria-invalid={priorError ? 'true' : 'false'}
                            className={`w-full text-[10px] bg-white dark:bg-slate-900 border rounded px-1.5 py-1 focus:ring-1 outline-none ${
                              priorError ? 'border-red-500 focus:ring-red-400' : 'border-slate-200 dark:border-slate-700 focus:ring-indigo-300'
                            }`}
                            disabled={isRunning}
                            aria-label={`${name} min`}
                          />
                        </div>
                        <span className="text-[10px] font-bold text-slate-600 dark:text-slate-300">to</span>
                        <div className="flex-1">
                          <input
                            type="number"
                            step="any"
                            value={spec.max}
                            onChange={e => setPriors(prev => ({...prev, [name]: {...prev[name], max: e.target.value}}))}
                            aria-invalid={priorError ? 'true' : 'false'}
                            className={`w-full text-[10px] bg-white dark:bg-slate-900 border rounded px-1.5 py-1 focus:ring-1 outline-none ${
                              priorError ? 'border-red-500 focus:ring-red-400' : 'border-slate-200 dark:border-slate-700 focus:ring-indigo-300'
                            }`}
                            disabled={isRunning}
                            aria-label={`${name} max`}
                          />
                        </div>
                      </div>
                      {priorError && (
                        <p role="alert" className="text-[10px] font-medium text-red-600 dark:text-red-400">{priorError}</p>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col gap-6 overflow-y-auto">
        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
              Experimental Data Editor
            </h3>
            <div className="flex gap-2">
                 <Button
                   variant="subtle"
                   className="h-6 px-2 text-[10px]"
                   onClick={async () => {
                     if (!model) return;
                     try {
                       const simulationOptions = model.simulationOptions ?? {};
                       const res = await bnglService.simulate(model, {
                         method: 'ode',
                        t_end: simulationOptions.t_end || 10,
                        n_steps: simulationOptions.n_steps || 100,
                       });

                       const obsNames = model.observables.map(o => o.name);
                       let csv = `time, ${obsNames.join(', ')}\n`;

                       const totalPoints = res.data.length;
                       const step = Math.max(1, Math.floor((totalPoints - 1) / 9));

                       const selectedIndices = [];
                       for (let i = 0; i < totalPoints; i += step) selectedIndices.push(i);
                       if (selectedIndices[selectedIndices.length - 1] !== totalPoints - 1) {
                          if (selectedIndices.length >= 10) selectedIndices[selectedIndices.length - 1] = totalPoints - 1;
                          else selectedIndices.push(totalPoints - 1);
                       }

                       for (const idx of selectedIndices) {
                         const row = res.data[idx];
                         const rowVals = [String(row.time)];
                         for (const name of obsNames) {
                            const exact = row[name];
                            if (!Number.isFinite(exact)) throw new Error(`Missing simulated value for ${name}.`);
                            // +/- 2.5% random noise
                            const noisy = exact * (1 + (secureRandom() - 0.5) * 0.05);
                            rowVals.push(String(noisy));
                         }
                         csv += rowVals.join(', ') + '\n';
                       }

                       setDataInput(csv);
                     } catch (e) {
                       console.error("Auto-generate failed", e);
                       setDataInput(DEFAULT_DATA);
                     }
                   }}
                 >
                   Auto-Generate
                 </Button>
                 <Button variant="subtle" className="h-6 px-2 text-[10px]" onClick={() => setDataInput('')}>Clear</Button>
            </div>
          </div>
          <textarea
            value={dataInput}
            onChange={e => setDataInput(e.target.value)}
            className="w-full h-32 p-3 font-mono text-xs bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700 rounded-md focus:ring-2 focus:ring-teal-500 outline-none resize-none"
            spellCheck={false}
            placeholder="# time, Obs1, Obs2..."
            disabled={isRunning}
            aria-label="Experimental data editor"
          />
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-slate-500 dark:text-slate-400">Observables: {observableNames.join(', ')}</span>
            {dataError ? (
              <span className="text-red-500 font-bold">{dataError}</span>
            ) : parsedData.length > 0 ? (
              <span className={`font-bold ${sharedObsNames.length > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                {sharedObsNames.length > 0 ? `✓ ${parsedData.length} TP | ${sharedObsNames.length} Matching Obs` : `⚠️ No matching observables!`}
              </span>
            ) : <span className="text-slate-600 dark:text-slate-400">No data parsed</span>}
          </div>
        </Card>

        {result ? (
          <div className="space-y-6 pb-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                 <Card className="p-6 shadow-lg border-t-4 border-t-indigo-500">
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
                      <h4 className="text-lg font-black text-slate-800 dark:text-white uppercase tracking-tight">BNG3 Posterior Means</h4>
                      {exportDescriptor && <ResultsExportControl descriptor={exportDescriptor} className="px-3 py-1.5 text-xs" />}
                    </div>
                    <div className="h-[300px] w-full mt-4">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={chartData} margin={{ top: 10, right: 16, left: 10, bottom: 20 }}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                          <XAxis dataKey="name" fontSize={11} />
                          <YAxis fontSize={11} tickFormatter={(v) => formatValue(v)} />
                          <Tooltip formatter={(val) => [formatValue(typeof val === 'number' ? val : Number(val ?? 0)), 'Posterior Mean']} />
                          <Bar dataKey="mean" fill="#6366f1" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </Card>

                  <Card className="p-6 border-l-4 border-l-indigo-500 shadow-xl overflow-hidden animate-in fade-in slide-in-from-right-4 duration-500">
                    <div className="flex items-center justify-between mb-6">
                      <h3 className="font-bold text-slate-800 dark:text-slate-100 text-base">Inference Metrics</h3>
                      <div className="px-3 py-1 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 rounded-full text-[10px] font-bold ring-1 ring-indigo-200 uppercase">
                        {result.numParticles} returned particles
                      </div>
                    </div>

                    <div className="space-y-6">
                      <div className="grid grid-cols-2 gap-4">
                        <div className="bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800 p-4 rounded-xl border border-slate-100 dark:border-slate-700">
                          <div className="text-[10px] font-bold text-slate-600 dark:text-slate-400 uppercase mb-1">Particles</div>
                          <div className="text-xl font-mono font-black text-indigo-600 dark:text-indigo-400 truncate">
                            {result.numParticles}
                          </div>
                        </div>
                        <div className="bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800 p-4 rounded-xl border border-slate-100 dark:border-slate-700">
                          <div className="text-[10px] font-bold text-slate-600 dark:text-slate-400 uppercase mb-1">Evaluations</div>
                          <div className="text-xl font-mono font-black text-slate-700 dark:text-slate-200">
                            {result.totalSimulations.toLocaleString()}
                          </div>
                        </div>
                      </div>

                      <div className="space-y-3">
                        <h4 className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center gap-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
                          Mean within uniform prior
                        </h4>
                        <div className="space-y-2">
                          {Object.entries(result.posteriorSummary).slice(0, 3).map(([name, stats]) => (
                            <div key={name} className="flex flex-col gap-1">
                              <div className="flex justify-between items-center text-[10px]">
                                <span className="font-mono font-bold text-slate-700 dark:text-slate-200">{name}</span>
                                <span className="text-slate-600 dark:text-slate-400">Mean: {formatValue(stats.mean)}</span>
                              </div>
                              <div className="w-full bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-800 h-1 rounded-full relative overflow-hidden">
                                {(() => {
                                  if (!Number.isFinite(stats.priorMin) || !Number.isFinite(stats.priorMax) || stats.priorMax <= stats.priorMin) return null;
                                  const rawPos = (stats.mean - stats.priorMin) / (stats.priorMax - stats.priorMin);
                                  const pos = Number.isFinite(rawPos) ? rawPos : 0.5;
                                  return <div
                                    className="absolute bg-emerald-500 h-full w-4 -ml-2 rounded-full shadow-[0_0_8px_rgba(16,185,129,0.5)]"
                                    style={{ left: `${Math.min(100, Math.max(0, pos * 100))}%` }}
                                  />;
                                })()}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </Card>
            </div>

            <Card className="p-6">
              <h4 className="text-base font-bold text-slate-800 dark:text-slate-100 mb-6 flex items-center gap-2">
                 Detailed Parameter Statistics
                 <div className="h-px flex-1 bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-800 ml-2" />
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-slate-600 dark:text-slate-400 font-black uppercase tracking-widest text-[10px] border-b pb-4">
                      <th className="pb-4">Parameter</th>
                      <th className="pb-4">Posterior Mean</th>
                      <th className="pb-4">Prior Range</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50 dark:divide-slate-800">
                    {Object.entries(result.posteriorSummary).map(([name, stats]) => (
                      <tr key={name} className="hover:bg-slate-50 dark:bg-slate-900/50/50 dark:hover:bg-slate-800/30 transition-colors">
                        <td className="py-4 font-mono font-bold text-indigo-600 dark:text-indigo-400">{name}</td>
                        <td className="py-4 font-mono">{formatValue(stats.mean)}</td>
                        <td className="py-4">
                          <span className="font-mono bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-800 px-2 py-0.5 rounded text-[10px]">
                            [{formatValue(stats.priorMin)}, {formatValue(stats.priorMax)}]
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        ) : isRunning ? (
            <Card className="p-12 flex flex-col items-center justify-center text-center space-y-4">
                <LoadingSpinner className="w-12 h-12 text-indigo-600" />
                <div className="space-y-1">
                    <h3 className="text-lg font-bold">Inference in Progress</h3>
                    <p className="text-sm text-slate-500 dark:text-slate-400">Evaluating particles…</p>
                </div>
            </Card>
        ) : (
          <EmptyState
            icon={<div className="text-4xl text-indigo-500">🧬</div>}
            title="Bayesian Inference"
            description="Run SMC to infer parameter posterior distributions from experimental data. Configure your priors and data to begin."
            action={{
              label: "Start Analysis",
              onClick: () => handleRun(),
              icon: <span>⚡</span>,
              disabled: !canRun,
              title: !canRun ? disabledReason : undefined,
            }}
          />
        )}
      </div>
    </div>
  );
};
