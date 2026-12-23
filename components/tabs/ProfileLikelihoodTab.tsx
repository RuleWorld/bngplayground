import { secureRandom } from "../../src/utils/secureRandom";
import React, { useEffect, useRef, useState } from 'react';
import { BNGLModel } from '../../types';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { EmptyState } from '../ui/EmptyState';
import { StatusMessage } from '../ui/StatusMessage';
import { useTheme } from '../../hooks/useTheme';
import { profileLikelihood, type ProfileLikelihoodResult } from '../../services/analysis/ProfileLikelihood';
import { bnglService } from '../../services/bnglService';
import { getRegisteredModelSource } from '../../services/modelSourceRegistry';
import { checkBounds, parameterRange, validateFit } from '../../services/analysis/fitDiagnostics';
import { observationMatrix, parseExperimentalData, ExperimentalDataPoint } from '../../src/services/data/experimentalData';
import { formatValue } from '../../src/utils/formatValue';
import {
  LineChart,
  Line,
  ReferenceLine,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor, createTextArtifact } from '../../services/resultsExport';
import { toCsvTable } from '../../src/utils/download';

interface ProfileLikelihoodTabProps {
  model: BNGLModel | null;
  bnglText?: string;
}

type ProfileSummary = Pick<ProfileLikelihoodResult, 'threshold' | 'baselineSSR'> & {
  profiles: Record<string, {
    estimate: number;
    lower: number;
    upper: number;
    grid: number[];
    ssr: number[];
    status: 'bounded' | 'grid limited' | 'flat on grid';
  }>;
  settings: Record<string, unknown>;
};

const DEFAULT_DATA = `time, A, B
0, 100, 0
10, 60, 40
20, 36, 64
30, 22, 78
50, 8, 92`;

export interface ProfileLikelihoodConfigValidation {
  nGrid: number;
  rangeFactor: number;
  nGridError: string | null;
  rangeFactorError: string | null;
  isValid: boolean;
}

export function validateProfileLikelihoodConfig(raw: {
  nGrid: string;
  rangeFactor: string;
}): ProfileLikelihoodConfigValidation {
  const trimmedGrid = raw.nGrid.trim();
  const parsedGrid = Number(trimmedGrid);
  const nGridError =
    trimmedGrid === '' || !Number.isFinite(parsedGrid) || !Number.isInteger(parsedGrid) || parsedGrid < 5 || parsedGrid > 200
      ? 'Enter a whole number between 5 and 200 (e.g. 15).'
      : null;

  const trimmedRange = raw.rangeFactor.trim();
  const parsedRange = Number(trimmedRange);
  const rangeFactorError =
    trimmedRange === '' || !Number.isFinite(parsedRange) || parsedRange <= 1 || parsedRange > 1000
      ? 'Enter a factor greater than 1 (up to 1000, e.g. 10).'
      : null;

  return {
    nGrid: nGridError ? 15 : parsedGrid,
    rangeFactor: rangeFactorError ? 10 : parsedRange,
    nGridError,
    rangeFactorError,
    isValid: nGridError === null && rangeFactorError === null,
  };
}

export const ProfileLikelihoodTab: React.FC<ProfileLikelihoodTabProps> = ({ model, bnglText }) => {
  const [theme] = useTheme();
  const isDark = theme === 'dark';

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [results, setResults] = useState<ProfileSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Configuration
  const [nGridInput, setNGridInput] = useState('15');
  const [rangeFactorInput, setRangeFactorInput] = useState('10');
  const [reoptimize, setReoptimize] = useState(true);
  const [dataInput, setDataInput] = useState(DEFAULT_DATA);
  const [selectedParams, setSelectedParams] = useState<string[]>([]);
  const [completedModelSource, setCompletedModelSource] = useState<string | null>(null);
  const [completedExperimentalData, setCompletedExperimentalData] = useState<ExperimentalDataPoint[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);
  const runGenerationRef = useRef(0);

  useEffect(() => {
    return () => {
      runGenerationRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [model]);

  const configValidation = validateProfileLikelihoodConfig({
    nGrid: nGridInput,
    rangeFactor: rangeFactorInput,
  });
  const nGrid = configValidation.nGrid;
  const rangeFactor = configValidation.rangeFactor;

  // Reset selected parameters whenever the model changes
  const [prevModel, setPrevModel] = useState<BNGLModel | null>(null);
  if (model !== prevModel) {
    setPrevModel(model);
    setIsAnalyzing(false);
    setResults(null);
    setError(null);
    setCompletedModelSource(null);
    setCompletedExperimentalData([]);
    if (!model) {
      setSelectedParams([]);
    } else {
      const names = Object.keys(model.parameters);
      setSelectedParams(names.slice(0, 2));
    }
  }

  // Full reset so the user can start over with a fresh dataset.
  const handleStartOver = () => {
    setResults(null);
    setCompletedModelSource(null);
    setCompletedExperimentalData([]);
    setError(null);
    setDataInput(DEFAULT_DATA);
  };



  const handleCancel = () => {
    runGenerationRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsAnalyzing(false);
  };

  const handleRun = async () => {
    if (!model || selectedParams.length === 0) return;

    if (!configValidation.isValid) {
      setError(configValidation.nGridError || configValidation.rangeFactorError || 'Fix invalid profiling settings before running.');
      return;
    }

    let parsedData: ExperimentalDataPoint[];
    try {
      parsedData = parseExperimentalData(dataInput);
      if (parsedData.length === 0) {
        throw new Error("No data points found. Click 'Auto-Generate' in the Experimental Data Editor to create synthetic data, or paste your own CSV.");
      }
    } catch (err: any) {
      setError(err.message);
      return;
    }

    abortControllerRef.current?.abort();
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const runId = ++runGenerationRef.current;

    setIsAnalyzing(true);
    setError(null);
    setResults(null);
    setCompletedModelSource(null);
    setCompletedExperimentalData([]);

    try {
      const source = bnglText || getRegisteredModelSource(model);
      if (!source || typeof Worker === 'undefined' || typeof bnglService?.analyze !== 'function') {
        throw new Error('Profile likelihood requires the loaded BNGL source and BNG3 WASM worker.');
      }

      const obsNames = Array.from(new Set(parsedData.flatMap((d) => Object.keys(d.values)))).filter((o) =>
        model.observables.some((mo) => mo.name === o),
      );
      if (obsNames.length === 0) {
        throw new Error('Experimental data contains no observables matching the current model.');
      }

      if (!Number.isInteger(nGrid) || nGrid < 5 || !Number.isFinite(rangeFactor) || rangeFactor <= 1) {
        throw new Error('Use at least 5 grid points and a range factor above 1.');
      }
      const initial = selectedParams.map(name => model.parameters[name]);
      const bounds = selectedParams.map((name, i) => ({ name, ...parameterRange(initial[i], rangeFactor) }));
      checkBounds(bounds);
      const timePoints = parsedData.map(d => d.time);
      const parameterOverrides = bnglService.getParameterOverridesForSource(source) ?? {};
      const common = {
        parameter_names: selectedParams,
        observable_names: obsNames,
        time_points: timePoints,
        lower_bounds: bounds.map(p => p.min),
        upper_bounds: bounds.map(p => p.max),
        observed_values: observationMatrix(parsedData, obsNames),
      };
      // Fit the MLE baseline first so profiles are anchored at the local optimum
      // (matches ProfileLikelihood.jl / LikelihoodProfiler.jl semantics).
      const { result: fit } = await bnglService.analyze<{
        bestParams: number[]; bestCost: number; converged: boolean;
      }>('fit_parameters', {
        bnglSource: source,
        parameterOverrides,
        analysisOptions: { ...common, initial_guess: initial, method: 'nelder_mead', max_evaluations: 1000 },
      }, { signal: abortController.signal });
      if (runGenerationRef.current !== runId || abortController.signal.aborted) return;
      validateFit(fit, common.lower_bounds, common.upper_bounds);
      if (!fit.converged) throw new Error('The baseline fit did not converge. Check the bounds and data.');

      const mleMap = Object.fromEntries(selectedParams.map((name, i) => [name, fit.bestParams[i]]));
      const boundsMap = Object.fromEntries(bounds.map(({ name, min, max }) => [name, { min, max }]));
      const phaseOptions = timePoints.length === 2
        ? { method: 'ode' as const, t_start: timePoints[0], t_end: timePoints[1], n_steps: 1 }
        : { method: 'ode' as const, t_start: timePoints[0], t_end: timePoints[timePoints.length - 1], sample_times: timePoints };

      const profile = await profileLikelihood({
        simulate: (overrides) => bnglService.runActions(source, {
          mode: 'one_phase',
          parameterOverrides: { ...parameterOverrides, ...overrides },
          phaseOptions,
        }, { signal: abortController.signal }),
        parameters: mleMap,
        parameterNames: selectedParams,
        nuisanceParameterNames: selectedParams,
        experimentalData: parsedData,
        nGrid,
        rangeFactor,
        bounds: boundsMap,
        reoptimize,
        alpha: 0.95,
        maxReoptEval: 80,
        signal: abortController.signal,
      });

      if (runGenerationRef.current !== runId || abortController.signal.aborted) return;

      if (!Number.isFinite(profile.baselineSSR) || !Number.isFinite(profile.threshold) ||
          profile.threshold <= profile.baselineSSR) {
        throw new Error('Inconsistent profile baseline or threshold.');
      }
      const profiles: ProfileSummary['profiles'] = Object.create(null);
      bounds.forEach(({ name, min, max }, i) => {
        const p = profile.profiles[name];
        const estimate = fit.bestParams[i];
        const lower = p?.ci?.lower ?? p?.ciGridRange?.lower ?? min;
        const upper = p?.ci?.upper ?? p?.ciGridRange?.upper ?? max;
        if (!p || !Number.isFinite(lower) || !Number.isFinite(upper)) {
          throw new Error(`Invalid profile summary for ${name}.`);
        }
        const status: 'bounded' | 'grid limited' | 'flat on grid' =
          p.ciStatus === 'bounded'
            ? 'bounded'
            : p.identifiability === 'structurally_unidentifiable'
              ? 'flat on grid'
              : 'grid limited';
        profiles[name] = {
          estimate,
          lower,
          upper,
          grid: p.grid,
          ssr: p.ssr,
          status,
        };
      });
      setResults({
        profiles,
        threshold: profile.threshold,
        baselineSSR: profile.baselineSSR,
        settings: { bounds, observableNames: obsNames, gridPoints: nGrid, rangeFactor, reoptimize, confidenceLevel: 0.95, noiseVariance: 1 },
      });
      setCompletedModelSource(bnglText || source);
      setCompletedExperimentalData(parsedData);
    } catch (err: any) {
      if (runGenerationRef.current === runId && !abortController.signal.aborted && err?.name !== 'AbortError') {
        setError(err?.message || 'Analysis failed');
      }
    } finally {
      if (abortControllerRef.current === abortController) {
        abortControllerRef.current = null;
      }
      if (runGenerationRef.current === runId) {
        setIsAnalyzing(false);
      }
    }
  };

  const exportDescriptor = React.useMemo(() => {
    if (!results) return null;
    const rows = Object.entries(results.profiles).flatMap(([parameter, profile]) =>
      profile.grid.map((value, index) => ({
        parameter,
        parameter_value: value,
        ssr: profile.ssr[index],
        estimate: profile.estimate,
        lower: profile.lower,
        upper: profile.upper,
        status: profile.status,
        baseline_ssr: results.baselineSSR,
        threshold: results.threshold,
      })),
    );
    const headers = ['parameter', 'parameter_value', 'ssr', 'estimate', 'lower', 'upper', 'status', 'baseline_ssr', 'threshold'];
    const inputHeaders = ['time', ...Array.from(new Set(completedExperimentalData.flatMap((point) => Object.keys(point.values))))];
    const inputRows = completedExperimentalData.map((point) => ({ time: point.time, ...point.values }));
    const fullAdditionalArtifacts = completedExperimentalData.length > 0
      ? [createTextArtifact({
        id: 'profile-input-data',
        label: 'Experimental data used for profiling',
        kind: 'data',
        description: 'The parsed measurement table used by the completed profile-likelihood analysis.',
        format: { value: 'csv', label: 'CSV' },
        path: 'data/experimental-data.csv',
        mimeType: 'text/csv',
        selectedByDefault: true,
        estimatedBytes: inputRows.length * Math.max(1, inputHeaders.length) * 18,
        build: () => toCsvTable(inputRows, inputHeaders),
      })]
      : [];

    return createStructuredAnalysisResultsExportDescriptor({
      analysisType: 'Profile likelihood',
      filenamePrefix: 'profile-likelihood',
      result: results,
      resultFileName: 'profile-result',
      resultLabel: 'Profile curves and identifiability summaries',
      resultDescription: 'Evaluated 1D profile likelihood curves, fitted MLE estimates, 95% threshold crossings, and identifiability status.',
      modelSource: completedModelSource,
      settings: results.settings,
      fullTable: {
        path: 'data/profile-curves.csv',
        label: 'Profile curve table',
        description: 'Evaluated profile likelihood SSR values across each parameter scan including threshold crossings.',
        rows,
        headers,
      },
      fullAdditionalArtifacts,
      currentTable: {
        path: 'data/current-view.csv',
        label: 'Current profile view',
        description: 'The profile curves currently shown in the results panel.',
        rows,
        headers,
      },
    });
  }, [completedExperimentalData, completedModelSource, results]);

  if (!model) return null;

  return (
    <div className="flex flex-col xl:flex-row gap-6 h-full min-h-0 overflow-hidden">
      {/* Sidebar: Configuration */}
      <div className="w-full xl:w-80 xl:max-w-80 flex-shrink-0 flex flex-col gap-6 overflow-y-auto pr-2 min-h-0">
        <Card className="p-5 border-t-4 border-t-teal-500 shadow-sm">
          <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-4 text-xs uppercase tracking-widest">Profiling Settings</h3>

          <div className="space-y-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="pl-grid-resolution" className="text-xs font-bold text-slate-500 dark:text-slate-400">Grid Resolution</label>
              <input
                id="pl-grid-resolution"
                type="number"
                min={5}
                max={200}
                step={1}
                value={nGridInput}
                onChange={e => setNGridInput(e.target.value)}
                aria-invalid={configValidation.nGridError ? 'true' : 'false'}
                className={`bg-white dark:bg-slate-900 dark:bg-slate-800 border rounded-lg px-3 py-2 text-sm focus:ring-2 outline-none transition-all ${
                  configValidation.nGridError
                    ? 'border-red-500 focus:ring-red-500'
                    : 'border-slate-200 dark:border-slate-700 focus:ring-teal-500'
                }`}
                disabled={isAnalyzing}
              />
              {configValidation.nGridError ? (
                <p role="alert" className="text-[11px] font-medium text-red-600 dark:text-red-400">{configValidation.nGridError}</p>
              ) : (
                <p className="text-[10px] text-slate-600 dark:text-slate-400">Number of points per parameter profile (5–200).</p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="pl-range-factor" className="text-xs font-bold text-slate-500 dark:text-slate-400">Range Factor</label>
              <input
                id="pl-range-factor"
                type="number"
                min={1.1}
                max={1000}
                step="any"
                value={rangeFactorInput}
                onChange={e => setRangeFactorInput(e.target.value)}
                aria-invalid={configValidation.rangeFactorError ? 'true' : 'false'}
                className={`bg-white dark:bg-slate-900 dark:bg-slate-800 border rounded-lg px-3 py-2 text-sm focus:ring-2 outline-none transition-all ${
                  configValidation.rangeFactorError
                    ? 'border-red-500 focus:ring-red-500'
                    : 'border-slate-200 dark:border-slate-700 focus:ring-teal-500'
                }`}
                disabled={isAnalyzing}
              />
              {configValidation.rangeFactorError ? (
                <p role="alert" className="text-[11px] font-medium text-red-600 dark:text-red-400">{configValidation.rangeFactorError}</p>
              ) : (
                <p className="text-[10px] text-slate-600 dark:text-slate-400">Range between val/{rangeFactor} and val×{rangeFactor}. Zero uses [0, 1].</p>
              )}
            </div>

            <label className="flex items-center gap-3 p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800/50 cursor-pointer border border-transparent hover:border-slate-200 dark:border-slate-700 transition-all">
              <input
                type="checkbox"
                checked={reoptimize}
                onChange={e => setReoptimize(e.target.checked)}
                disabled={isAnalyzing}
                className="w-4 h-4 rounded text-teal-600 focus:ring-teal-500"
              />
              <div className="flex flex-col">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">Re-optimize nuisance parameters</span>
                <span className="text-[10px] text-slate-600 dark:text-slate-400">Warm-started nuisance fit at each profile step.</span>
              </div>
            </label>

            <p className="text-xs text-slate-600 dark:text-slate-400">
              Starts integration at the first measurement time, fits an MLE baseline, and steps outward with crossing bisection.
              The 95% threshold assumes independent Gaussian errors with unit variance.
            </p>

            <Button
              onClick={handleRun}
              disabled={isAnalyzing || selectedParams.length === 0 || !configValidation.isValid}
              className="w-full h-10 font-bold bg-teal-700 hover:bg-teal-800 active:scale-[0.98] transition-all shadow-md mt-2"
            >
              {isAnalyzing ? (
                <div className="flex items-center gap-2">
                  <LoadingSpinner className="w-4 h-4" />
                  <span>Fitting and profiling…</span>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                    <span>🔍</span>
                    <span>Start Analysis</span>
                </div>
              )}
            </Button>

            {isAnalyzing && (
              <Button
                variant="danger"
                onClick={handleCancel}
                className="w-full h-9 text-xs font-semibold"
              >
                Cancel
              </Button>
            )}

            {error && (
              <div className="mt-4">
                <StatusMessage status={{ type: 'error', message: error }} onClose={() => setError(null)} />
              </div>
            )}
          </div>
        </Card>

        <Card className="p-5 flex flex-col min-h-[300px] overflow-hidden">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold text-slate-800 dark:text-slate-100 text-xs uppercase tracking-widest">Parameters</h3>
            <span className="text-[10px] bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-800 px-2 py-0.5 rounded font-bold">{selectedParams.length} Selected</span>
          </div>
          <div className="overflow-y-auto flex-1 -mr-2 pr-2 space-y-1">
            {Object.keys(model.parameters).map(name => (
              <label
                key={name}
                className={`flex items-center gap-3 p-2.5 rounded-lg border transition-all cursor-pointer ${
                  selectedParams.includes(name)
                    ? 'border-teal-200 bg-teal-50/20 dark:border-teal-800/30'
                    : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-900/50 text-slate-600 dark:text-slate-300'
                }`}
              >
                <input
                  type="checkbox"
                  checked={selectedParams.includes(name)}
                  onChange={e => {
                    if (e.target.checked) setSelectedParams(prev => [...prev, name]);
                    else setSelectedParams(prev => prev.filter(n => n !== name));
                  }}
                  disabled={isAnalyzing}
                  className="w-4 h-4 rounded text-teal-600 focus:ring-teal-500 cursor-pointer"
                />
                <span className="font-mono text-xs font-bold text-slate-700 dark:text-slate-200">{name}</span>
              </label>
            ))}
          </div>
        </Card>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col gap-3 overflow-y-auto min-h-0 pb-2 pr-2">
        {(!results || isAnalyzing) && (
        <div className={`grid grid-cols-1 ${results || isAnalyzing ? '' : 'xl:grid-cols-2'} gap-4 shrink-0`}>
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
                    setIsAnalyzing(true);
                    setError(null);
                    try {
                      // Run a quick deterministic simulation to generate synthetic data
                      const res = await bnglService.simulate(model, {
                        method: 'ode',
                        t_end: (model.simulationOptions ?? {}).t_end || 10,
                        n_steps: (model.simulationOptions ?? {}).n_steps || 100,
                      });

                      const obsNames = model.observables.map(o => o.name);
                      let csv = `time, ${obsNames.join(', ')}\n`;

                      // We want 10 points
                      const totalPoints = res.data.length;
                      const step = Math.max(1, Math.floor((totalPoints - 1) / 9));

                      const selectedIndices = [];
                      for (let i = 0; i < totalPoints; i += step) selectedIndices.push(i);
                      // Ensure the last point is always included if we didn't perfectly hit it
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
                    } catch (e: any) {
                      console.error("Auto-generate failed", e);
                      setError("Failed to generate synthetic data: " + e.message);
                    } finally {
                      setIsAnalyzing(false);
                    }
                  }}
                  disabled={isAnalyzing}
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
              disabled={isAnalyzing}
              aria-label="Experimental data editor"
            />
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-500 dark:text-slate-400">Observables: {model.observables.map(o => o.name).join(', ')}</span>
              {(() => {
                try {
                  const parsed = parseExperimentalData(dataInput);
                  if (parsed.length === 0) return <span className="text-slate-600 dark:text-slate-400">No data parsed</span>;
                  const dataObsNames = Object.keys(parsed[0].values);
                  const sharedObsNames = dataObsNames.filter(n => model.observables.map(o => o.name).includes(n));
                  return (
                    <span className={`font-bold ${sharedObsNames.length > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}`}>
                      {sharedObsNames.length > 0 ? `✓ ${parsed.length} TP | ${sharedObsNames.length} Matching Obs` : `⚠️ No matching observables!`}
                    </span>
                  );
                } catch (err: any) {
                  return <span className="text-red-500 font-bold">{err.message}</span>;
                }
              })()}
            </div>
          </Card>

          {!results && !isAnalyzing && (
             <Card className="h-full min-h-[300px] flex items-center justify-center bg-slate-50/50 dark:bg-slate-800/30 border-dashed">
               <EmptyState
                  icon={<div className="text-4xl text-teal-500">🔍</div>}
                  title="Waiting for Analysis"
                  description="Profile likelihood evaluates the sensitivity of the loss function to each parameter individually. Select parameters and click Start Analysis."
                  action={{
                     label: "Start Analysis",
                     onClick: () => handleRun(),
                     icon: <span>⚡</span>,
                     disabled: selectedParams.length === 0 || !configValidation.isValid,
                     title: selectedParams.length === 0
                       ? 'Select at least one parameter to run profile likelihood'
                       : !configValidation.isValid
                         ? configValidation.nGridError || configValidation.rangeFactorError || 'Fix invalid profiling settings'
                         : undefined,
                  }}
                  className="w-full h-full p-2"
               />
             </Card>
          )}
        </div>
        )}

        {/* Results Summary & Dynamic Profile Charts */}
        {results && (
          <div className="flex flex-col gap-3 pb-1">
            {/* Horizontal Summary Strip */}
            <Card className="p-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-between">
               <div className="flex items-center gap-4">
                  <div className="w-10 h-10 bg-teal-100 rounded-full flex items-center justify-center text-xl shadow-inner">✅</div>
                  <div>
                    <h3 className="text-lg font-black text-slate-800 dark:text-slate-100 leading-tight">Analysis Complete</h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400 font-medium tracking-tight">Likelihood threshold at SSR = <span className="text-teal-700 dark:text-teal-400 font-bold">{formatValue(results.threshold)}</span></p>
                  </div>
               </div>

              <div className="flex flex-wrap gap-3">
                <div className="px-3 py-2 bg-slate-50 dark:bg-slate-800/60 rounded-lg border border-slate-200 dark:border-slate-700 text-center min-w-[96px]">
                     <div className="text-[9px] font-bold text-slate-600 dark:text-slate-400 uppercase">Bounded</div>
                     <div className="text-xl font-black text-teal-600">
                        {Object.values(results.profiles).filter(p => p.status === 'bounded').length}
                     </div>
                  </div>
                <div className="px-3 py-2 bg-slate-50 dark:bg-slate-800/60 rounded-lg border border-slate-200 dark:border-slate-700 text-center min-w-[96px]">
                     <div className="text-[9px] font-bold text-slate-600 dark:text-slate-400 uppercase">Unresolved</div>
                     <div className="text-xl font-black text-rose-500">
                        {Object.values(results.profiles).filter(p => p.status !== 'bounded').length}
                     </div>
                  </div>
                <Button
                  variant="subtle"
                  className="h-8 px-3 text-xs self-center"
                  onClick={handleStartOver}
                >
                  ↻ Start Over / Load New Data
                </Button>
                {exportDescriptor && <ResultsExportControl descriptor={exportDescriptor} className="h-8 px-3 text-xs self-center" />}
              </div>
            </Card>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {Object.entries(results.profiles).map(([name, profile]) => {
              const isIdentifiable = profile.status === 'bounded';

              return (
                <Card key={name} className="p-3 flex flex-col gap-2 overflow-hidden border border-slate-200 dark:border-slate-700">
                  <div className="flex justify-between items-start">
                    <div>
                      <h4 className="font-black text-slate-900 dark:text-white flex items-center gap-3">
                         <span className="font-mono text-base">{name}</span>
                         <span className={`text-[9px] px-2 py-0.5 rounded-full font-black uppercase tracking-widest ring-1 ${
                           isIdentifiable ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' :
                           profile.status === 'grid limited' ? 'bg-amber-50 text-amber-700 ring-amber-200' :
                           'bg-rose-50 text-rose-700 ring-rose-200'
                         }`}>
                           {profile.status}
                         </span>
                      </h4>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-[10px] font-bold text-slate-600 dark:text-slate-400">
                          {isIdentifiable ? 'Approximate 95% interval' : 'Grid limits or crossings'}
                        </span>
                        <span className={`text-[10px] font-mono font-bold ${isIdentifiable ? 'text-teal-700 dark:text-teal-400' : 'text-slate-600 dark:text-slate-400 italic'}`}>
                          [{formatValue(profile.lower)} — {formatValue(profile.upper)}]
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="h-[160px] w-full mt-1 bg-white dark:bg-slate-900 rounded-lg p-2 border border-slate-200 dark:border-slate-700">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={profile.grid.map((val, idx) => ({
                          val,
                          ssr: Number.isFinite(profile.ssr[idx]) ? Math.min(profile.ssr[idx], results.threshold * 5) : null,
                        }))}
                        margin={{ top: 10, right: 20, left: 10, bottom: 10 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#334155' : '#e2e8f0'} vertical={false} />
                        <XAxis dataKey="val" type="number" domain={['dataMin', 'dataMax']} fontSize={10} tickFormatter={(v) => formatValue(v)} />
                        <YAxis fontSize={10} tickFormatter={(v) => formatValue(v)} />
                        <Tooltip
                          labelFormatter={(v) => `${name} = ${formatValue(typeof v === 'number' ? v : Number(v ?? 0))}`}
                          formatter={(v) => [formatValue(typeof v === 'number' ? v : Number(v ?? 0)), 'SSR']}
                        />
                        <ReferenceLine y={results.threshold} stroke="#ef4444" strokeDasharray="4 4" />
                        <ReferenceLine x={profile.estimate} stroke="#0d9488" strokeDasharray="2 2" />
                        <Line type="monotone" dataKey="ssr" stroke="#21808D" strokeWidth={2} dot={{ r: 2 }} connectNulls={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      )}

        {results && (
          <details className="shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 mt-1">
            <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold text-slate-700 dark:text-slate-200">
              Likelihood Profile Guide
            </summary>
            <p className="px-4 pb-4 text-xs text-slate-600 dark:text-slate-400">
              A bounded range has two interior threshold crossings. A grid limit can mean the scan was too narrow
              or too coarse. Flatness on this grid alone cannot establish structural non-identifiability.
              Check stability under finer grids and different starting values.
            </p>
          </details>
        )}
      </div>
    </div>
  );
};
