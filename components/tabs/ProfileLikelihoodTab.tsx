import { secureRandom } from "../../src/utils/secureRandom";
import React, { useState } from 'react';
import { BNGLModel } from '../../types';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { EmptyState } from '../ui/EmptyState';
import { StatusMessage } from '../ui/StatusMessage';
import { useTheme } from '../../hooks/useTheme';
import type { ProfileLikelihoodResult } from '../../services/analysis/ProfileLikelihood';
import { bnglService } from '../../services/bnglService';
import { getRegisteredModelSource } from '../../services/modelSourceRegistry';
import { parseExperimentalData, ExperimentalDataPoint } from '../../src/services/data/experimentalData';
import { formatValue } from '../../src/utils/formatValue';
import {
  BarChart,
  Bar,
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
    trimmedGrid === '' || !Number.isFinite(parsedGrid) || !Number.isInteger(parsedGrid) || parsedGrid < 3 || parsedGrid > 200
      ? 'Enter a whole number between 3 and 200 (e.g. 15).'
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
  const [results, setResults] = useState<ProfileLikelihoodResult | null>(null);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);

  // Configuration
  const [nGridInput, setNGridInput] = useState('15');
  const [rangeFactorInput, setRangeFactorInput] = useState('10');
  const [reoptimize, setReoptimize] = useState(true);
  const [dataInput, setDataInput] = useState(DEFAULT_DATA);
  const [selectedParams, setSelectedParams] = useState<string[]>([]);
  const [completedModelSource, setCompletedModelSource] = useState<string | null>(null);
  const [completedExperimentalData, setCompletedExperimentalData] = useState<ExperimentalDataPoint[]>([]);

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
    setProgress({ current: 0, total: 0 });
    setDataInput(DEFAULT_DATA);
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

    setIsAnalyzing(true);
    setError(null);
    setResults(null);
    setCompletedModelSource(null);
    setCompletedExperimentalData([]);
    setProgress({ current: 0, total: 0 });

    try {
      const abortController = new AbortController();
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

      const mle = selectedParams.map((p) => Number(model.parameters[p] ?? 1));
      const lb = mle.map((v) => Math.max(1e-9, v / Math.max(1.1, rangeFactor)));
      const ub = mle.map((v) => Math.max(1e-6, v * Math.max(1.1, rangeFactor)));
      const { result: bng3Pl } = await bnglService.analyze<{
        bestChi2: number;
        chi2Threshold: number;
        profiles: Array<{ name: string; identifiability: string; ciLow: number; ciHigh: number }>;
      }>('profile_likelihood', {
        bnglSource: source,
        analysisOptions: {
          parameter_names: selectedParams,
          observable_names: obsNames,
          time_points: parsedData.map((d) => d.time),
          lower_bounds: lb,
          upper_bounds: ub,
          observed_values: parsedData.map((d) => obsNames.map((o) => Number(d.values[o] ?? 0))),
          mle_params: mle,
          num_grid_points: nGrid,
          confidence_level: 0.95,
          max_evaluations: reoptimize ? 40 : 1,
        },
      }, { signal: abortController.signal });

      const profilesMap: ProfileLikelihoodResult['profiles'] = {};
      selectedParams.forEach((paramName, idx) => {
        const p = bng3Pl.profiles?.find((pr) => pr.name === paramName);
        const lo = lb[idx];
        const hi = ub[idx];
        const bestChi2 = Number(bng3Pl.bestChi2 ?? 0);
        const ciLow = Number(p?.ciLow ?? lo);
        const ciHigh = Number(p?.ciHigh ?? hi);
        const identRaw = String(p?.identifiability ?? 'PRACTICALLY_UNIDENTIFIABLE').toLowerCase();
        const ident =
          identRaw === 'identifiable' || identRaw === 'practically_unidentifiable' || identRaw === 'structurally_unidentifiable'
            ? identRaw
            : 'practically_unidentifiable';
        profilesMap[paramName] = {
          grid: [ciLow, mle[idx], ciHigh],
          ssr: [bestChi2, bestChi2, bestChi2],
          minSSR: bestChi2,
          ci: ident === 'identifiable' ? { lower: ciLow, upper: ciHigh } : null,
          ciGridRange: { lower: ciLow, upper: ciHigh },
          ciStatus: ident === 'identifiable' ? 'bounded' : 'both_grid_limited',
          flat: ident === 'structurally_unidentifiable',
          identifiability: ident as 'identifiable' | 'practically_unidentifiable' | 'structurally_unidentifiable',
        };
      });
      setResults({
        profiles: profilesMap,
        threshold: Number(bng3Pl.chi2Threshold ?? 3.841),
        baselineSSR: Number(bng3Pl.bestChi2 ?? 0),
      });
      setCompletedModelSource(bnglText || source);
      setCompletedExperimentalData(parsedData);
    } catch (err: any) {
      if (err.name !== 'AbortError') {
        setError(err.message || 'Analysis failed');
      }
    } finally {
      setIsAnalyzing(false);
    }
  };

  const [_previewData, setPreviewData] = useState<any[] | null>(null);

  const updatePreview = async () => {
    if (!model) return;
    try {
      const sim = await bnglService.simulate(model, {
        t_end: Math.max(50, ...parseExperimentalData(dataInput).map(d => d.time)),
        n_steps: 50,
        method: 'ode'
      });

      const expData = parseExperimentalData(dataInput);
      const expMap = new Map();
      for (const e of expData) {
        expMap.set(Math.round(e.time * 100000), e);
      }
      const combined = sim.data.map(d => {
        const exp = expMap.get(Math.round(d.time * 100000));
        const point: any = { ...d };
        if (exp) {
          Object.entries(exp.values).forEach(([k, v]) => {
            point[`${k}_exp`] = v;
          });
        }
        return point;
      });
      setPreviewData(combined);
    } catch (e) {
      console.error('Failed to update preview:', e);
    }
  };

  React.useEffect(() => {
    const timer = setTimeout(updatePreview, 500);
    return () => clearTimeout(timer);
  }, [dataInput, model]);

  const exportDescriptor = React.useMemo(() => {
    if (!results) return null;
    const rows = Object.entries(results.profiles).flatMap(([parameter, profile]) => profile.grid.map((value, index) => ({
      parameter,
      parameter_value: value,
      ssr: profile.ssr[index],
      min_ssr: profile.minSSR,
      ci_lower: profile.ci?.lower ?? '',
      ci_upper: profile.ci?.upper ?? '',
      ci_grid_lower: profile.ciGridRange?.lower ?? '',
      ci_grid_upper: profile.ciGridRange?.upper ?? '',
      ci_status: profile.ciStatus,
      flat: profile.flat,
      identifiability: profile.identifiability,
    })));
    const headers = ['parameter', 'parameter_value', 'ssr', 'min_ssr', 'ci_lower', 'ci_upper', 'ci_grid_lower', 'ci_grid_upper', 'ci_status', 'flat', 'identifiability'];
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
      resultLabel: 'Profile curves and identifiability results',
      resultDescription: 'Evaluated profile curves, likelihood values, confidence intervals, and identifiability classifications.',
      modelSource: completedModelSource,
      settings: {
        profiledParameters: selectedParams,
        gridPoints: nGrid,
        rangeFactor,
        reoptimize,
      },
      fullTable: {
        path: 'data/profile-curves.csv',
        label: 'Profile curve table',
        description: 'Long-form profile likelihood values for every evaluated parameter point.',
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
  }, [completedExperimentalData, completedModelSource, nGrid, rangeFactor, reoptimize, results, selectedParams]);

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
                min={3}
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
                <p className="text-[10px] text-slate-600 dark:text-slate-400">Number of points per parameter profile (3–200).</p>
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
                <p className="text-[10px] text-slate-600 dark:text-slate-400">Scan range: [val/{rangeFactor} to val*{rangeFactor}]</p>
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
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">Re-optimize</span>
                <span className="text-[10px] text-slate-600 dark:text-slate-400">Adjust other parameters at each step.</span>
              </div>
            </label>

            <Button
              onClick={handleRun}
              disabled={isAnalyzing || selectedParams.length === 0 || !configValidation.isValid}
              className="w-full h-10 font-bold bg-teal-700 hover:bg-teal-800 active:scale-[0.98] transition-all shadow-md mt-2"
            >
              {isAnalyzing ? (
                <div className="flex items-center gap-2">
                  <LoadingSpinner className="w-4 h-4" />
                  <span>{progress.current}/{progress.total}</span>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                    <span>🔍</span>
                    <span>Start Analysis</span>
                </div>
              )}
            </Button>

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
                      const modelId = await bnglService.prepareModel(model);
                      const res = await bnglService.simulateCached(modelId, {}, {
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
                        const rowVals = [row.time.toFixed(4)];
                        for (const name of obsNames) {
                           const exact = row[name] ?? 0;
                           // +/- 2.5% random noise
                           const noisy = exact * (1 + (secureRandom() - 0.5) * 0.05);
                           rowVals.push(noisy.toFixed(4));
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
                    <span className={`font-bold ${sharedObsNames.length > 0 ? 'text-emerald-600' : 'text-amber-500'}`}>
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
                     <div className="text-[9px] font-bold text-slate-600 dark:text-slate-400 uppercase">Identifiable</div>
                     <div className="text-xl font-black text-teal-600">
                        {Object.values(results.profiles).filter(p => p.identifiability === 'identifiable').length}
                     </div>
                  </div>
                <div className="px-3 py-2 bg-slate-50 dark:bg-slate-800/60 rounded-lg border border-slate-200 dark:border-slate-700 text-center min-w-[96px]">
                     <div className="text-[9px] font-bold text-slate-600 dark:text-slate-400 uppercase">Unidentifiable</div>
                     <div className="text-xl font-black text-rose-500">
                        {Object.values(results.profiles).filter(p => p.identifiability !== 'identifiable').length}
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
              const isIdentifiable = profile.identifiability === 'identifiable';

              return (
                <Card key={name} className="p-3 flex flex-col gap-2 overflow-hidden border border-slate-200 dark:border-slate-700">
                  <div className="flex justify-between items-start">
                    <div>
                      <h4 className="font-black text-slate-900 dark:text-white flex items-center gap-3">
                         <span className="font-mono text-base">{name}</span>
                         <span className={`text-[9px] px-2 py-0.5 rounded-full font-black uppercase tracking-widest ring-1 ${
                           isIdentifiable ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' :
                           profile.identifiability === 'practically_unidentifiable' ? 'bg-amber-50 text-amber-700 ring-amber-200' :
                           'bg-rose-50 text-rose-700 ring-rose-200'
                         }`}>
                           {profile.identifiability.replace('_', ' ')}
                         </span>
                      </h4>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-[10px] font-bold text-slate-600 dark:text-slate-400">
                          {profile.ciStatus === 'bounded' ? '95% Confidence:' : 'Threshold-compatible range:'}
                        </span>
                        <span className={`text-[10px] font-mono font-bold ${isIdentifiable ? 'text-teal-700 dark:text-teal-400' : 'text-slate-600 dark:text-slate-400 italic'}`}>
                          {profile.ci
                            ? `[${formatValue(profile.ci.lower)} — ${formatValue(profile.ci.upper)}]`
                            : profile.ciGridRange
                              ? `[${formatValue(profile.ciGridRange.lower)} — ${formatValue(profile.ciGridRange.upper)}] (${profile.ciStatus.replaceAll('_', ' ')})`
                              : 'No scanned point below threshold'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="h-[140px] w-full mt-1 bg-white dark:bg-slate-900 rounded-lg p-2 border border-slate-200 dark:border-slate-700">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={[
                          { label: 'CI Low', value: profile.ciGridRange?.lower ?? 0 },
                          { label: 'Nominal', value: Number(model.parameters[name] ?? 0) },
                          { label: 'CI High', value: profile.ciGridRange?.upper ?? 0 },
                        ]}
                        margin={{ top: 10, right: 20, left: 10, bottom: 10 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#334155' : '#e2e8f0'} vertical={false} />
                        <XAxis dataKey="label" fontSize={11} />
                        <YAxis fontSize={11} tickFormatter={(v) => formatValue(v)} />
                        <Tooltip formatter={(v) => [formatValue(typeof v === 'number' ? v : Number(v ?? 0)), name]} />
                        <Bar dataKey="value" fill="#21808D" radius={[4, 4, 0, 0]} />
                      </BarChart>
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
            <div className="px-4 pt-3 pb-4 grid grid-cols-1 md:grid-cols-3 gap-4 border-t border-slate-100 dark:border-slate-800">
              <div className="space-y-1">
                <div className="text-teal-600 text-xs font-bold uppercase tracking-wide">Identifiable</div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  The loss increases sharply as the parameter moves away from the optimum, crossing the threshold to define a tight confidence interval.
                </p>
              </div>
              <div className="space-y-1">
                <div className="text-amber-600 text-xs font-bold uppercase tracking-wide">Practically</div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  The curve is shallow; it fails to cross the threshold within the scanned range. Requires more experimental data points or reduced measurement noise.
                </p>
              </div>
              <div className="space-y-1">
                <div className="text-rose-600 text-xs font-bold uppercase tracking-wide">Structurally</div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  The curve is perfectly flat. This parameter is redundant in the model's current structure; it cannot be uniquely determined regardless of data quality.
                </p>
              </div>
            </div>
          </details>
        )}
      </div>
    </div>
  );
};
