import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { BNGLModel } from '../../types';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { EmptyState } from '../ui/EmptyState';
import { StatusMessage } from '../ui/StatusMessage';
import { bnglService } from '../../services/bnglService';
import { getRegisteredModelSource } from '../../services/modelSourceRegistry';
import type { SobolResult } from '../../services/analysis/SobolSensitivity';
import { formatValue } from '../../src/utils/formatValue';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor } from '../../services/resultsExport';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  Cell,
  ReferenceLine
} from 'recharts';

import { checkBounds } from '../../services/analysis/fitDiagnostics';

type SobolSummary = Pick<SobolResult, 'observable' | 'nSimulations' | 'totalVariance'> & {
  rows: Array<{ name: string; S1: number; ST: number }>;
  settings: { baseSamples: number; endTime: number; parameterBounds: Array<{ name: string; min: number; max: number }> };
};
interface SobolSensitivityTabProps {
  model: BNGLModel | null;
  bnglText?: string;
}

export const SobolSensitivityTab: React.FC<SobolSensitivityTabProps> = ({ model, bnglText }) => {

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [results, setResults] = useState<SobolSummary | null>(null);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);
  const [completedModelSource, setCompletedModelSource] = useState<string | null>(null);

  // Configuration
  const [nSamples, setNSamples] = useState(256);
  const [selectedObs, setSelectedObs] = useState<string>('');

  // Parameter selection
  const [paramBounds, setParamBounds] = useState<Record<string, { min: string; max: string; active: boolean }>>({});
  const abortControllerRef = useRef<AbortController | null>(null);
  const runGenerationRef = useRef(0);

  // Reset parameter bounds and focus observable whenever the model changes
  const [prevModel, setPrevModel] = useState<BNGLModel | null>(null);
  if (model !== prevModel) {
    setPrevModel(model);
    setIsAnalyzing(false);
    setResults(null);
    setError(null);
    setCompletedModelSource(null);
    setProgress({ current: 0, total: 0 });
    if (!model) {
      setParamBounds({});
      setSelectedObs('');
    } else {
      const initial: Record<string, { min: string; max: string; active: boolean }> = {};
      Object.entries(model.parameters).forEach(([name, value]) => {
        const safeMin = !Number.isFinite(value) || value === 0
          ? 0
          : Number((value > 0 ? value * 0.1 : value * 10).toPrecision(6));
        const safeMax = !Number.isFinite(value) || value === 0
          ? 1
          : Number((value > 0 ? value * 10 : value * 0.1).toPrecision(6));
        initial[name] = {
          min: String(safeMin),
          max: String(safeMax),
          active: true
        };
      });
      setParamBounds(initial);
      setSelectedObs(model.observables[0]?.name ?? '');
    }
  }

  // Abort any in-flight Sobol analysis when switching models or leaving the tab
  useEffect(() => {
    return () => {
      runGenerationRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [model]);

  const activeParams = useMemo(() => {
    return Object.entries(paramBounds)
      .filter(([, b]) => b.active)
      .map(([name, b]) => ({
        name,
        min: b.min.trim() === '' ? Number.NaN : Number(b.min),
        max: b.max.trim() === '' ? Number.NaN : Number(b.max),
      }));
  }, [paramBounds]);

  const boundsValidationError = useMemo(() => {
    for (const { name, min, max } of activeParams) {
      if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return `Enter finite min and max bounds for ${name}.`;
      }
      if (min >= max) {
        return `Min bound must be less than max bound for ${name}.`;
      }
    }
    return null;
  }, [activeParams]);

  const handleCancel = useCallback(() => {
    runGenerationRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsAnalyzing(false);
    setProgress({ current: 0, total: 0 });
  }, []);

  const handleRun = async () => {
    if (!model || activeParams.length === 0 || boundsValidationError) return;

    abortControllerRef.current?.abort();
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const runId = ++runGenerationRef.current;

    setIsAnalyzing(true);
    setError(null);
    setResults(null);
    setCompletedModelSource(null);
    setProgress({ current: 0, total: 0 });

    try {
      const source = bnglText || getRegisteredModelSource(model);
      if (!source || typeof Worker === 'undefined' || typeof bnglService?.analyze !== 'function') {
        throw new Error('Sobol sensitivity requires the loaded BNGL source and BNG3 WASM worker.');
      }

      checkBounds(activeParams);
      const endTime = model.simulationOptions?.t_end ?? 10;
      if (!selectedObs || !Number.isFinite(endTime) || endTime <= 0) {
        throw new Error('Select an observable and use a positive simulation end time.');
      }
      const { result: sobol } = await bnglService.analyze<{
        totalEvaluations: number;
        outputVariance: number;
        s1: number[];
        sT: number[];
      }>('sobol', {
        bnglSource: source,
        analysisOptions: {
          parameter_names: activeParams.map((p) => p.name),
          lower_bounds: activeParams.map((p) => p.min),
          upper_bounds: activeParams.map((p) => p.max),
          observable: selectedObs,
          metric: 'final',
          base_samples: nSamples,
          t_end: endTime,
        },
      }, { signal: abortController.signal });

      if (abortController.signal.aborted || runGenerationRef.current !== runId) {
        return;
      }

      if (!Number.isFinite(sobol.outputVariance) || sobol.outputVariance <= 1e-30) {
        throw new Error('Variance is zero or below the BNG3 threshold. Sobol indices are undefined.');
      }
      if (sobol.s1?.length !== activeParams.length || sobol.sT?.length !== activeParams.length ||
          !sobol.s1.every(Number.isFinite) || !sobol.sT.every(Number.isFinite)) {
        throw new Error('Incomplete or non-finite Sobol indices.');
      }
      setResults({
        observable: selectedObs,
        nSimulations: sobol.totalEvaluations,
        totalVariance: sobol.outputVariance,
        rows: activeParams.map(({ name }, i) => ({ name, S1: sobol.s1[i], ST: sobol.sT[i] })),
        settings: { baseSamples: nSamples, endTime, parameterBounds: activeParams },
      });
      setCompletedModelSource(bnglText || source);
    } catch (err: unknown) {
      if (abortController.signal.aborted || runGenerationRef.current !== runId) {
        return;
      }
      const errName = err instanceof Error ? err.name : '';
      if (errName !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Analysis failed');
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

  const chartData = results?.rows ?? [];

  const exportDescriptor = useMemo(() => {
    if (!results) return null;
    const rows = results.rows.map(({ name, S1, ST }) => ({
      observable: results.observable, parameter: name, S1, ST,
    }));
    const headers = ['observable', 'parameter', 'S1', 'ST'];

    return createStructuredAnalysisResultsExportDescriptor({
      analysisType: 'Sobol sensitivity analysis',
      filenamePrefix: 'sobol-sensitivity',
      result: results,
      resultFileName: 'sobol-indices',
      resultLabel: 'Sobol indices',
      resultDescription: 'First-order and total-order point estimates with output variance and evaluation count.',
      modelSource: completedModelSource,
      settings: { ...results.settings, sampling: 'uniform', focusObservable: results.observable },
      fullTable: {
        path: 'data/sobol-indices.csv',
        label: 'Complete Sobol index table',
        description: 'CSV table preserving parameter labels and point estimates.',
        rows,
        headers,
      },
      currentTable: {
        path: 'data/current-view.csv',
        label: 'Current Sobol view',
        description: 'Sobol indices for the currently focused observable.',
        rows,
        headers,
      },
    });
  }, [completedModelSource, results]);

  if (!model) return null;

  return (
    <div className="flex flex-col 2xl:flex-row gap-6 h-full overflow-y-auto 2xl:overflow-hidden">
      {/* Sidebar: Configuration */}
      <div className="w-full 2xl:w-80 2xl:shrink-0 flex flex-col gap-6 2xl:overflow-y-auto pr-2">
        <Card className="p-5 border-t-4 border-t-amber-500 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold text-slate-800 dark:text-slate-100 text-xs uppercase tracking-widest">Sobol Config</h3>
            <div className={`w-2 h-2 rounded-full ${isAnalyzing ? 'bg-amber-500 animate-pulse' : 'bg-slate-300'}`} />
          </div>
          
          <div className="space-y-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="sobol-base-samples" className="text-xs font-bold text-slate-500 dark:text-slate-400">Base Samples (N)</label>
              <select 
                id="sobol-base-samples"
                value={nSamples} 
                onChange={e => setNSamples(Number(e.target.value))}
                className="bg-white dark:bg-slate-900 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-amber-500 outline-none transition-all cursor-pointer"
                disabled={isAnalyzing}
              >
                <option value={64}>64 (Fastest)</option>
                <option value={128}>128 (Good)</option>
                <option value={256}>256 (Better)</option>
                <option value={512}>512 (Recommended)</option>
                <option value={1024}>1024 (Solid)</option>
              </select>
              <p className="text-[10px] text-slate-600 dark:text-slate-400">Total simulations: {formatValue(nSamples * (2 + activeParams.length))}</p>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400">
              Uniform sampling within each bound. Final value at t = {model.simulationOptions?.t_end ?? 10}.
              BNG3 returns point estimates only.
            </p>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="sobol-focus-obs" className="text-xs font-bold text-slate-500 dark:text-slate-400">Focus Observable</label>
              <select
                id="sobol-focus-obs"
                value={selectedObs}
                onChange={e => setSelectedObs(e.target.value)}
                className="bg-white dark:bg-slate-900 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-amber-500 outline-none transition-all cursor-pointer"
                disabled={isAnalyzing}
              >
                {model.observables.map(o => (
                  <option key={o.name} value={o.name}>{o.name}</option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2 mt-2">
              <Button
                onClick={handleRun}
                disabled={isAnalyzing || activeParams.length === 0 || Boolean(boundsValidationError)}
                className="flex-1 h-10 font-bold bg-amber-600 hover:bg-amber-700 active:scale-[0.98] transition-all shadow-md"
              >
                {isAnalyzing ? (
                  <div className="flex items-center gap-2">
                    <LoadingSpinner className="w-4 h-4" />
                    <span>{progress.total > 0 ? `${progress.current}/${progress.total}` : 'Running...'}</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span>📊</span>
                    <span>Start Analysis</span>
                  </div>
                )}
              </Button>
              {isAnalyzing && (
                <Button
                  type="button"
                  variant="danger"
                  onClick={handleCancel}
                  className="h-10 shrink-0"
                >
                  Cancel
                </Button>
              )}
            </div>

            {boundsValidationError && (
              <div className="rounded-md bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300" role="alert">
                {boundsValidationError}
              </div>
            )}

            {isAnalyzing && progress.total > 0 && (
              <div className="mt-4 p-4 bg-amber-50/50 dark:bg-amber-900/10 rounded-lg border border-amber-100 dark:border-amber-800/50" role="progressbar" aria-valuenow={progress.current} aria-valuemin={0} aria-valuemax={progress.total} aria-label="Sobol analysis progress">
                <div className="flex justify-between text-[11px] font-bold text-amber-700 dark:text-amber-400 mb-2">
                  <span>Simulation Sweep</span>
                  <span>{Math.round((progress.current / progress.total) * 100)}%</span>
                </div>
                <div className="w-full bg-slate-200 dark:bg-slate-700 h-2 rounded-full overflow-hidden">
                  <div 
                    className="bg-amber-500 h-full transition-all duration-300 ease-out" 
                    style={{ width: `${(progress.current / progress.total) * 100}%` }}
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="mt-4">
                <StatusMessage status={{ type: 'error', message: error }} onClose={() => setError(null)} />
              </div>
            )}
          </div>
        </Card>

        <Card className="p-5 flex flex-col min-h-[400px] overflow-hidden">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold text-slate-800 dark:text-slate-100 text-xs uppercase tracking-widest">Parameters</h3>
            <div className="flex items-center gap-2">
              <span className="text-[10px] bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded font-bold">{activeParams.length} Selected</span>
              <button
                type="button"
                onClick={() => setParamBounds((current) => Object.fromEntries(Object.entries(current).map(([name, bounds]) => [name, { ...bounds, active: true }]))) }
                disabled={isAnalyzing || activeParams.length === Object.keys(paramBounds).length}
                className="text-[10px] font-semibold text-amber-700 dark:text-amber-300 underline underline-offset-2 disabled:opacity-40"
              >
                Select all
              </button>
              <button
                type="button"
                onClick={() => setParamBounds((current) => Object.fromEntries(Object.entries(current).map(([name, bounds]) => [name, { ...bounds, active: false }]))) }
                disabled={isAnalyzing || activeParams.length === 0}
                className="text-[10px] font-semibold text-amber-700 dark:text-amber-300 underline underline-offset-2 disabled:opacity-40"
              >
                Clear
              </button>
            </div>
          </div>
          <div className="overflow-y-auto flex-1 -mr-2 pr-2 space-y-1">
            {Object.entries(model.parameters).map(([name, value]) => {
              const b = paramBounds[name] || { min: '0', max: '1', active: false };
              const minNum = b.min.trim() === '' ? Number.NaN : Number(b.min);
              const maxNum = b.max.trim() === '' ? Number.NaN : Number(b.max);
              const hasInvalidBound = b.active && (!Number.isFinite(minNum) || !Number.isFinite(maxNum) || minNum >= maxNum);
              return (
                <div 
                  key={name} 
                  className={`group flex flex-col gap-2 p-3 rounded-lg border transition-all ${
                    hasInvalidBound
                      ? 'border-red-300 bg-red-50/40 dark:border-red-800 dark:bg-red-950/20'
                      : b.active
                        ? 'border-amber-200 bg-amber-50/20 dark:bg-amber-950/30 dark:border-amber-800/40'
                        : 'border-transparent opacity-60 hover:bg-slate-50 dark:bg-slate-900/50'
                  }`}
                >
                  <label className="flex items-center justify-between cursor-pointer">
                    <div className="flex items-center gap-2">
                      <input 
                        type="checkbox" 
                        checked={b.active}
                        onChange={e => setParamBounds(prev => ({...prev, [name]: {...prev[name], active: e.target.checked}}))}
                        disabled={isAnalyzing}
                        className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-600 text-amber-600 focus:ring-amber-500"
                      />
                      <span className="text-xs font-mono font-bold truncate max-w-[120px]">{name}</span>
                    </div>
                    <span className="text-[10px] font-mono text-slate-600 dark:text-slate-300">{formatValue(value)}</span>
                  </label>
                  
                  {b.active && (
                    <div className="flex items-center gap-2 animate-in fade-in zoom-in-95 duration-200">
                      <input 
                        type="number" 
                        value={b.min}
                        onChange={e => setParamBounds(prev => ({...prev, [name]: {...prev[name], min: e.target.value}}))}
                        aria-invalid={hasInvalidBound || undefined}
                        className={`w-full text-[10px] bg-white dark:bg-slate-900 border rounded px-1.5 py-1 focus:ring-1 outline-none ${
                          hasInvalidBound
                            ? 'border-red-400 dark:border-red-600 focus:ring-red-400'
                            : 'border-slate-200 dark:border-slate-700 focus:ring-amber-300'
                        }`}
                        disabled={isAnalyzing}
                        aria-label={`${name} min`}
                      />
                      <span className="text-[10px] font-bold text-slate-600 dark:text-slate-300">→</span>
                      <input 
                        type="number" 
                        value={b.max}
                        onChange={e => setParamBounds(prev => ({...prev, [name]: {...prev[name], max: e.target.value}}))}
                        aria-invalid={hasInvalidBound || undefined}
                        className={`w-full text-[10px] bg-white dark:bg-slate-900 border rounded px-1.5 py-1 focus:ring-1 outline-none ${
                          hasInvalidBound
                            ? 'border-red-400 dark:border-red-600 focus:ring-red-400'
                            : 'border-slate-200 dark:border-slate-700 focus:ring-amber-300'
                        }`}
                        disabled={isAnalyzing}
                        aria-label={`${name} max`}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      {/* Main Content Area */}
      <div className="min-w-0 w-full 2xl:flex-1 flex flex-col gap-6 2xl:overflow-y-auto">
        {results ? (
          <div className="space-y-6 pb-6">
            <Card className="p-6 shadow-xl border-t-4 border-t-amber-500 overflow-hidden relative">
              <div className="absolute -top-10 -right-10 w-40 h-40 bg-amber-500/5 rounded-full blur-3xl" />
              <div className="flex flex-wrap items-center justify-between gap-3 mb-8">
                <div>
                  <h3 className="text-xl font-black text-slate-800 dark:text-white uppercase tracking-tight">Sobol Indices</h3>
                  <div className="flex items-center gap-2 mt-1">
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-400">Observable:</span>
                    <span className="text-xs font-mono font-black text-amber-600">{results.observable} at t = {results.settings.endTime}</span>
                  </div>
                </div>
                <div className="text-[10px] font-bold bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-800 px-3 py-1 rounded-full text-slate-500 dark:text-slate-400">
                  N = {formatValue(results.settings.baseSamples)} · {results.nSimulations} evaluations
                </div>
                {exportDescriptor && <ResultsExportControl descriptor={exportDescriptor} className="px-3 py-1.5 text-xs" />}
              </div>

              <div className="h-[450px] min-h-[350px] min-w-0 w-full bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-900/30 rounded-2xl p-4 sm:p-6 border border-slate-100 dark:border-slate-800">
                <ResponsiveContainer width="100%" height="100%">
                   <BarChart data={chartData} margin={{ top: 20, right: 30, left: 20, bottom: 60 }} barGap={0}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
                    <ReferenceLine y={0} stroke="#94a3b8" strokeWidth={1} />
                    <XAxis 
                      dataKey="name" 
                      angle={-45} 
                      textAnchor="end" 
                      interval={0}
                      fontSize={11}
                      stroke="#94a3b8"
                      fontWeight="bold"
                    />
                    <YAxis 
                      domain={[0, 1.1]} 
                      fontSize={11} 
                      stroke="#94a3b8" 
                      fontWeight="bold"
                      tickFormatter={(v) => v.toFixed(2)}
                      label={{ value: 'Index Magnitude', angle: -90, position: 'insideLeft', fontSize: 10, fill: '#94a3b8', fontWeight: 'bold' }}
                    />
                    <Tooltip 
                      cursor={{ fill: 'rgba(245, 158, 11, 0.05)' }}
                      contentStyle={{ backgroundColor: 'rgba(15, 23, 42, 0.95)', border: 'none', borderRadius: '12px', color: '#fff', fontSize: '11px', boxShadow: '0 20px 25px -5px rgb(0 0 0 / 0.1)' }}
                      itemStyle={{ fontWeight: 'bold' }}
                      formatter={(v, name) => [formatValue(typeof v === 'number' ? v : Number(v ?? 0)), String(name ?? 'Index')]}
                    />
                    <Legend 
                      verticalAlign="top" 
                      align="right" 
                      wrapperStyle={{ paddingBottom: '30px', fontSize: '11px', fontWeight: 'bold' }} 
                    />
                    <Bar dataKey="S1" name="First-order (S1)" fill="#F59E0B" radius={[4, 4, 0, 0]}>
                      {chartData.map((_entry, index) => (
                        <Cell key={`cell-s1-${index}`} fillOpacity={0.9} />
                      ))}
                    </Bar>
                    <Bar dataKey="ST" name="Total-order (ST)" fill="#94A3B8" radius={[4, 4, 0, 0]}>
                      {chartData.map((_entry, index) => (
                        <Cell key={`cell-st-${index}`} fillOpacity={0.4} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <Card className="p-6 bg-amber-50/30 border-l-4 border-l-amber-500">
                <h4 className="font-black text-amber-800 dark:text-amber-400 mb-3 uppercase tracking-widest text-xs">First-Order Analysis (S1)</h4>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Measures the <strong>direct contribution</strong> of each parameter to the variance of the observable. 
                  High S1 indicates a "dominant" parameter. If the sum of all S1 is close to 1, the model is predominantly additive.
                </p>
                <div className="mt-4 space-y-2">
                   {[...chartData].sort((a,b) => b.S1 - a.S1).slice(0, 3).map(d => (
                     <div key={d.name} className="flex justify-between items-center bg-white dark:bg-slate-900 dark:bg-slate-800 p-2 rounded border border-amber-100 dark:border-amber-900/40">
                       <span className="font-mono text-[10px] font-bold">{d.name}</span>
                       <span className="text-[10px] font-black text-amber-600">{formatValue(d.S1)}</span>
                     </div>
                   ))}
                </div>
              </Card>

              <Card className="p-6 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800/50 border-l-4 border-l-slate-400">
                <h4 className="font-black text-slate-800 dark:text-slate-200 mb-3 uppercase tracking-widest text-xs">Interaction Analysis (ST - S1)</h4>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Total-order (ST) includes S1 <strong>plus all interaction effects</strong>. 
                  A large gap between ST and S1 suggests the parameter influences the model through non-linear coupling with other variables.
                </p>
                <div className="mt-4 space-y-2">
                   {[...chartData].sort((a,b) => (b.ST - b.S1) - (a.ST - a.S1)).slice(0, 3).map(d => (
                     <div key={d.name} className="flex justify-between items-center bg-white dark:bg-slate-900 dark:bg-slate-800 p-2 rounded border border-slate-200 dark:border-slate-700 dark:border-slate-700">
                       <span className="font-mono text-[10px] font-bold">{d.name}</span>
                       <span className="text-[10px] font-black text-slate-500 dark:text-slate-400">Δ {formatValue(d.ST - d.S1)}</span>
                     </div>
                   ))}
                </div>
              </Card>
            </div>
          </div>
        ) : (
          <EmptyState 
            icon={<div className="text-4xl text-amber-500">⚖️</div>}
            title="Global Sensitivity Analysis"
            description="Sobol indices identify which parameters most strongly influence your model's behavior through variance decomposition."
            action={{
              label: "Start Analysis",
              onClick: () => handleRun(),
              icon: <span>⚡</span>,
              disabled: isAnalyzing || activeParams.length === 0 || Boolean(boundsValidationError),
              title: activeParams.length === 0
                ? 'Select at least one parameter to run Sobol sensitivity analysis'
                : boundsValidationError ?? undefined,
            }}
          />
        )}
      </div>
    </div>
  );
};
