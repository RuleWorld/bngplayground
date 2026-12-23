/**
 * Side-by-side comparison panel for "what-if" analysis.
 * Runs two simulations with different parameters and shows results together.
 */

import React, { useMemo, useState, useCallback } from 'react';
import { BNGLModel, SimulationOptions, SimulationResults } from '../types';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { LoadingSpinner } from './ui/LoadingSpinner';
import { bnglService } from '../services/bnglService';
import { CHART_COLORS } from '../src/utils/chartColors';
import { TimeSeriesChart, TimeSeriesSeries } from './charts/TimeSeriesChart';
import { getSimulationOptionsFromParsedModel } from '../services/bngl/simulationOptions';
import { toggleSetMember } from '../services/collections';
import { ResultsExportControl } from './ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor, createTextArtifact } from '../services/resultsExport';
import { toCsvTable } from '../src/utils/download';

interface ComparisonPanelProps {
  model: BNGLModel | null;
  baseResults: SimulationResults | null;
  bnglText?: string;
  simulationOptions?: SimulationOptions | null;
}

export const ComparisonPanel: React.FC<ComparisonPanelProps> = ({ model, baseResults, bnglText, simulationOptions }) => {
  const [isComparing, setIsComparing] = useState(false);
  const [comparisonResults, setComparisonResults] = useState<SimulationResults | null>(null);
  const [appliedComparison, setAppliedComparison] = useState<{ param: string; factor: number } | null>(null);
  const [selectedParam, setSelectedParam] = useState<string>('');
  const [comparisonFactor, setComparisonFactor] = useState<number>(2);
  const [error, setError] = useState<string | null>(null);
  const [visibleObservables, setVisibleObservables] = useState<Set<string>>(new Set());
  const [comparisonModelSource, setComparisonModelSource] = useState<string | null>(null);
  const [prevSync, setPrevSync] = useState<{ model: BNGLModel | null; baseResults: SimulationResults | null }>({
    model,
    baseResults,
  });

  if (prevSync.model !== model || prevSync.baseResults !== baseResults) {
    const modelChanged = prevSync.model !== model;
    setPrevSync({ model, baseResults });
    setComparisonResults(null);
    setAppliedComparison(null);
    setComparisonModelSource(null);
    if (modelChanged) {
      setError(null);
      if (selectedParam && (!model || !Object.prototype.hasOwnProperty.call(model.parameters, selectedParam))) {
        setSelectedParam('');
      }
    }
  }

  // Convert parameters Record to array for easier UI handling
  const parameterEntries = model ? Object.entries(model.parameters) : [];
  const effectiveSelectedParam =
    selectedParam && model && Object.prototype.hasOwnProperty.call(model.parameters, selectedParam)
      ? selectedParam
      : '';

  const observableNames = useMemo(() => {
    return model?.observables?.map((o) => o.name) ?? [];
  }, [model]);

  const defaultComparisonOptions = useMemo(() => {
    if (!model) return null;
    return getSimulationOptionsFromParsedModel(model, 'default');
  }, [model]);

  const runComparison = useCallback(async () => {
    if (!model || !effectiveSelectedParam) return;

    const targetParam = effectiveSelectedParam;
    const targetFactor = comparisonFactor;

    setIsComparing(true);
    setError(null);
    setComparisonResults(null);
    setAppliedComparison(null);
    setComparisonModelSource(null);

    try {
      // Find the parameter value
      const originalValue = model.parameters[targetParam];
      if (originalValue === undefined) throw new Error('Parameter not found');

      const newValue = originalValue * targetFactor;
      const comparisonOptions = simulationOptions ?? defaultComparisonOptions ?? {
        method: 'default' as const,
        t_end: 100,
        n_steps: 100,
      };
      const source = bnglText || bnglService.getModelSource(model);

      let results: SimulationResults;
      if (source && typeof bnglService.simulateWithSourceOverrides === 'function') {
        results = await bnglService.simulateWithSourceOverrides(
          source,
          { [targetParam]: newValue },
          comparisonOptions,
          { description: `Comparison: ${targetParam} × ${targetFactor}` }
        );
      } else {
        results = await bnglService.simulatePreparedWithOverrides(
          { [targetParam]: newValue },
          comparisonOptions,
          { description: `Comparison: ${targetParam} × ${targetFactor}` },
          model
        );
      }

      setComparisonResults(results);
      setAppliedComparison({ param: targetParam, factor: targetFactor });
      setComparisonModelSource(bnglText || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Comparison failed');
      setComparisonResults(null);
      setAppliedComparison(null);
    } finally {
      setIsComparing(false);
    }
  }, [bnglText, comparisonFactor, defaultComparisonOptions, effectiveSelectedParam, model, simulationOptions]);

  const displayedFactor = appliedComparison?.factor ?? comparisonFactor;
  const displayedParam = appliedComparison?.param ?? effectiveSelectedParam;
  const controlsOutOfSync = Boolean(
    appliedComparison &&
    (effectiveSelectedParam !== appliedComparison.param || comparisonFactor !== appliedComparison.factor)
  );

  // Merge base and comparison results for plotting
  const mergedData = useMemo(() => {
    if (!baseResults?.data || !comparisonResults?.data || !appliedComparison) return null;

    const baseData = baseResults.data;
    const compData = comparisonResults.data;

    return baseData.map((point, i) => {
      const merged: Record<string, number> = { time: point.time };

      // ⚡ Bolt Performance Optimization:
      // Avoid Object.keys().forEach in inner loop over data arrays
      // to prevent large array allocations when processing simulation results.

      // Add base results
      for (const key in point) {
        if (key !== 'time' && Object.prototype.hasOwnProperty.call(point, key)) {
          merged[`${key} (base)`] = point[key];
        }
      }

      // Add comparison results
      if (compData[i]) {
        for (const key in compData[i]) {
          if (key !== 'time' && Object.prototype.hasOwnProperty.call(compData[i], key)) {
            merged[`${key} (${displayedFactor}×)`] = compData[i][key];
          }
        }
      }

      return merged;
    });
  }, [appliedComparison, baseResults, comparisonResults, displayedFactor]);

  const observablesToPlot = useMemo(() => {
    if (!mergedData || mergedData.length === 0) return [] as string[];
    const keys = new Set(Object.keys(mergedData[0] ?? {}));
    return observableNames.filter((name) => keys.has(`${name} (base)`) || keys.has(`${name} (${displayedFactor}×)`));
  }, [mergedData, observableNames, displayedFactor]);

  const chartSeries = useMemo<TimeSeriesSeries[]>(() => {
    return observablesToPlot.flatMap((name, index) => {
      const color = CHART_COLORS[index % CHART_COLORS.length];
      return [
        {
          name: `${name} (base)`,
          color,
          strokeWidth: 2
        },
        {
          name: `${name} (${displayedFactor}×)`,
          color,
          strokeWidth: 2,
          strokeDasharray: '5 3'
        }
      ];
    });
  }, [observablesToPlot, displayedFactor]);

  const handleToggleObservable = (name: string) => {
    setVisibleObservables((prev) => toggleSetMember(prev, name));
  };

  const handleIsolateObservable = (name: string) => {
    setVisibleObservables((prev) => {
      if (prev.size === 1 && prev.has(name)) return new Set(chartSeries.map(s => s.name));
      return new Set([name]);
    });
  };

  const exportDescriptor = useMemo(() => {
    if (!baseResults || !comparisonResults || !mergedData || mergedData.length === 0) return null;
    const allHeaders = Object.keys(mergedData[0] ?? {});
    const currentHeaders = allHeaders.filter((header) => header === 'time' || visibleObservables.has(header));
    const currentRows = mergedData.map((row) => Object.fromEntries(currentHeaders.map((header) => [header, row[header]])));
    const differenceRows = baseResults.data.map((point, index) => {
      const modified = comparisonResults.data[index] ?? {};
      return Object.fromEntries([
        ['time', point.time],
        ...observableNames.map((name) => [name, (modified[name] ?? 0) - (point[name] ?? 0)]),
      ]);
    });
    const differenceHeaders = ['time', ...observableNames];
    const differenceArtifact = createTextArtifact({
      id: 'comparison-differences',
      label: 'Derived differences',
      kind: 'analysis',
      description: 'Modified-scenario minus base-scenario values at each shared time point.',
      format: { value: 'csv', label: 'CSV' },
      path: 'analysis/differences.csv',
      mimeType: 'text/csv',
      selectedByDefault: true,
      estimatedBytes: differenceRows.length * Math.max(1, differenceHeaders.length) * 18,
      build: () => toCsvTable(differenceRows, differenceHeaders),
    });

    return createStructuredAnalysisResultsExportDescriptor({
      analysisType: 'What-if comparison',
      filenamePrefix: 'what-if-comparison',
      result: { base: baseResults, modified: comparisonResults },
      resultFileName: 'comparison-result',
      resultLabel: 'Base and modified simulation results',
      resultDescription: 'Both complete trajectories used in the comparison.',
      modelSource: comparisonModelSource,
      settings: {
        parameter: displayedParam,
        multiplier: displayedFactor,
      },
      fullTable: {
        path: 'data/comparison-trajectories.csv',
        label: 'Complete comparison trajectories',
        description: 'Base and modified observable values aligned by time.',
        rows: mergedData,
        headers: allHeaders,
      },
      fullAdditionalArtifacts: [differenceArtifact],
      currentTable: currentHeaders.length > 1 ? {
        path: 'data/current-view.csv',
        label: 'Current comparison view',
        description: 'The currently visible base and modified series.',
        rows: currentRows,
        headers: currentHeaders,
      } : undefined,
    });
  }, [baseResults, comparisonModelSource, comparisonResults, displayedFactor, displayedParam, mergedData, observableNames, visibleObservables]);

  const chartSeriesKey = chartSeries.map((s) => s.name).join('\0');
  const [prevSeriesKey, setPrevSeriesKey] = useState(chartSeriesKey);
  if (prevSeriesKey !== chartSeriesKey) {
    setPrevSeriesKey(chartSeriesKey);
    setVisibleObservables(chartSeries.length > 0 ? new Set(chartSeries.map((s) => s.name)) : new Set());
  }

  if (!model) {
    return (
      <Card className="p-4">
        <p className="text-slate-500 dark:text-slate-400">
          Parse a model to use comparison features.
        </p>
      </Card>
    );
  }

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-100">
          What-If Comparison
        </h3>
        {exportDescriptor && visibleObservables.size === 0 && (
          <span role="status" className="text-xs text-slate-600 dark:text-slate-300">
            Show a series to export the current view, or choose Full result.
          </span>
        )}
        {exportDescriptor && <ResultsExportControl descriptor={exportDescriptor} className="px-3 py-1.5 text-xs" />}
      </div>

      <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
        Compare simulation results with modified parameter values.
      </p>

      <div className="flex flex-wrap gap-3 mb-4">
        <div className="flex-1 min-w-[200px]">
          <label htmlFor="comparison-param-select" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
            Parameter to modify
          </label>
          <select
            id="comparison-param-select"
            value={effectiveSelectedParam}
            onChange={(e) => setSelectedParam(e.target.value)}
            className="w-full rounded border border-slate-300 dark:border-slate-600 dark:border-slate-600 px-2 py-1.5 text-sm bg-white dark:bg-slate-900 dark:bg-slate-800"
          >
            <option value="">Select parameter...</option>
            {parameterEntries.map(([name, value]) => (
              <option key={name} value={name}>
                {name} = {value}
              </option>
            ))}
          </select>
        </div>

        <div className="w-32">
          <label htmlFor="comparison-factor-select" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
            Multiply by
          </label>
          <select
            id="comparison-factor-select"
            value={comparisonFactor}
            onChange={(e) => setComparisonFactor(Number(e.target.value))}
            className="w-full rounded border border-slate-300 dark:border-slate-600 dark:border-slate-600 px-2 py-1.5 text-sm bg-white dark:bg-slate-900 dark:bg-slate-800"
          >
            <option value={0.1}>0.1×</option>
            <option value={0.5}>0.5×</option>
            <option value={2}>2×</option>
            <option value={5}>5×</option>
            <option value={10}>10×</option>
          </select>
        </div>

        <div className="flex items-end">
          <Button
            onClick={runComparison}
            disabled={!effectiveSelectedParam || isComparing || !baseResults}
            variant="primary"
          >
            {isComparing && <LoadingSpinner className="w-4 h-4 mr-2" />}
            {isComparing ? 'Comparing...' : 'Compare'}
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-2 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 text-sm rounded">
          {error}
        </div>
      )}

      {!baseResults && (
        <div className="p-4 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800 rounded text-center text-slate-500 dark:text-slate-300">
          Run a simulation first to enable comparison.
        </div>
      )}

      {mergedData && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center gap-4 mb-4 text-xs">
            <span className="flex items-center gap-1.5 px-2 py-1 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800 rounded border border-slate-100 dark:border-slate-700">
              <span className="w-6 h-0.5 bg-slate-400"></span>
              <span className="text-slate-600 dark:text-slate-300 font-medium whitespace-nowrap">Base Model</span>
            </span>
            <span className="flex items-center gap-1.5 px-2 py-1 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800 rounded border border-slate-100 dark:border-slate-700">
              <span className="w-6 h-0.5 bg-slate-400 border-dashed" style={{ borderBottom: '2px dashed' }}></span>
              <span className="text-slate-600 dark:text-slate-300 font-medium whitespace-nowrap">
                Modified ({displayedParam} × {displayedFactor}×)
              </span>
            </span>
            {controlsOutOfSync && (
              <span role="status" className="text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 px-2 py-1 rounded">
                Settings changed — click Compare to update plot.
              </span>
            )}
          </div>

          <div className="h-[450px] w-full">
            <TimeSeriesChart
              data={mergedData}
              series={chartSeries}
              visibleSeries={visibleObservables}
              onSeriesToggle={handleToggleObservable}
              onSeriesIsolate={handleIsolateObservable}
              yAxisLabel="Concentration"
              animationDuration={1500}
            />
          </div>
        </div>
      )}
    </Card>
  );
};
