import React, { Suspense, useState, useEffect, useMemo, useCallback } from 'react';
import { BNGLModel, SimulationOptions, SimulationResults } from '../types';
import { CHART_COLORS } from '../src/utils/chartColors';
import { Card } from './ui/Card';
import { CustomExpression, evaluateExpression } from './ExpressionInputPanel';
import type { ChartZoomDomain } from './charts/ResultsLineChart';
import {
  DEFAULT_MAX_CHART_POINTS,
  compileChartMathExpression,
  decimateChartData,
} from '../src/utils/chartDecimation';

import { InlineLegend } from './charts/InteractiveLegend';
import { ResultsExportControl } from './ResultsExportDialog';
import { getRegisteredModelSource } from '../services/modelSourceRegistry';
import { bnglService } from '../services/bnglService';

const ResultsLineChart = React.lazy(() => import('./charts/ResultsLineChart'));

interface ResultsChartProps {
  results: SimulationResults | null;
  model: BNGLModel | null;
  visibleSpecies: Set<string>;
  onVisibleSpeciesChange: (species: Set<string>) => void;
  highlightedSeries?: string[];
  expressions?: CustomExpression[];
  isNFsim?: boolean; // Flag to indicate if this is NFsim data (counts vs concentrations)
  isSSA?: boolean;   // Flag for SSA (Gillespie)
  onRequestSpeciesData?: () => Promise<SimulationResults>;
}

const MERGED_PHASE_SUFFIX = '__merged_phases__';

function isLikelyMultiPhaseSuffixRun(results: SimulationResults | null, model: BNGLModel | null): boolean {
  if (!results?.dataBySuffix || !model?.simulationPhases || model.simulationPhases.length < 2) return false;
  const suffixKeys = Object.keys(results.dataBySuffix);
  if (suffixKeys.length <= 1) return false;

  // Branched protocols using save/resetConcentrations or resetParameters produce distinct
  // trajectories starting from reset states and must stay selectable per suffix.
  const hasBranchReset =
    (model.concentrationChanges ?? []).some((change) => change.mode === 'reset') ||
    (model.parameterChanges ?? []).some((change) => change.mode === 'reset');
  if (hasBranchReset) return false;

  // Only merge into a single timeline when consecutive phases advance monotonically in time.
  const ordered = getOrderedSuffixKeys(results, model);
  let prevEndTime = -Infinity;
  for (let i = 0; i < ordered.length; i++) {
    const rows = results.dataBySuffix[ordered[i]] ?? [];
    if (rows.length === 0) continue;
    const firstTime = rows[0]?.time;
    const lastTime = rows[rows.length - 1]?.time;
    if (typeof firstTime !== 'number' || typeof lastTime !== 'number') return false;
    if (i > 0 && firstTime < prevEndTime - 1e-9) {
      return false;
    }
    prevEndTime = lastTime;
  }
  return true;
}

function getOrderedSuffixKeys(results: SimulationResults, model: BNGLModel | null): string[] {
  const suffixMap = results.dataBySuffix;
  if (!suffixMap) return ['__default__'];

  const present = new Set(Object.keys(suffixMap));
  const ordered: string[] = [];

  for (const phase of model?.simulationPhases ?? []) {
    const key = phase.suffix ?? '__default__';
    if (present.has(key) && !ordered.includes(key)) {
      ordered.push(key);
    }
  }

  for (const key of present) {
    if (!ordered.includes(key)) {
      ordered.push(key);
    }
  }

  return ordered.length > 0 ? ordered : ['__default__'];
}

function mergeRowsByTime(rows: Record<string, number>[]): Record<string, number>[] {
  if (rows.length <= 1) return rows;
  const sorted = [...rows].sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  const merged: Record<string, number>[] = [];

  for (const row of sorted) {
    const t = row.time;
    if (merged.length > 0 && Math.abs((merged[merged.length - 1].time ?? 0) - t) < 1e-12) {
      merged[merged.length - 1] = row;
    } else {
      merged.push(row);
    }
  }

  return merged;
}

function mergeSpeciesRowsByTime(
  suffixOrder: string[],
  dataBySuffix: Record<string, Record<string, number>[]>,
  speciesBySuffix?: Record<string, Record<string, number>[]>
): Record<string, number>[] | undefined {
  if (!speciesBySuffix) return undefined;

  const tagged: Array<{ time: number; row: Record<string, number> }> = [];

  for (const suffix of suffixOrder) {
    const dataRows = dataBySuffix[suffix] ?? [];
    const speciesRows = speciesBySuffix[suffix] ?? [];
    for (let i = 0; i < speciesRows.length; i++) {
      const t = dataRows[i]?.time;
      if (typeof t === 'number' && Number.isFinite(t)) {
        tagged.push({ time: t, row: speciesRows[i] });
      }
    }
  }

  tagged.sort((a, b) => a.time - b.time);

  const merged: Array<{ time: number; row: Record<string, number> }> = [];
  for (const item of tagged) {
    if (merged.length > 0 && Math.abs(merged[merged.length - 1].time - item.time) < 1e-12) {
      merged[merged.length - 1] = item;
    } else {
      merged.push(item);
    }
  }

  return merged.map((entry) => entry.row);
}

export function getSelectedSimulationSlice(results: SimulationResults | null, selectedSuffix: string, model: BNGLModel | null) {
  if (!results) {
    return {
      sourceData: [] as Record<string, number>[],
      sourceSpeciesData: undefined as Record<string, number>[] | undefined,
      selectedResults: null as SimulationResults | null,
    };
  }

  if (selectedSuffix === MERGED_PHASE_SUFFIX && results.dataBySuffix) {
    const suffixOrder = getOrderedSuffixKeys(results, model);
    const mergedData = mergeRowsByTime(
      suffixOrder.flatMap((suffix) => results.dataBySuffix?.[suffix] ?? [])
    );
    const mergedSpeciesData = mergeSpeciesRowsByTime(suffixOrder, results.dataBySuffix, results.speciesDataBySuffix);

    return {
      sourceData: mergedData,
      sourceSpeciesData: mergedSpeciesData,
      selectedResults: {
        ...results,
        data: mergedData,
        speciesData: mergedSpeciesData,
      },
    };
  }

  const sourceData = (results.dataBySuffix && results.dataBySuffix[selectedSuffix]) || results.data || [];
  const sourceSpeciesData = (results.speciesDataBySuffix && results.speciesDataBySuffix[selectedSuffix]) || results.speciesData;

  return {
    sourceData,
    sourceSpeciesData,
    selectedResults: {
      ...results,
      data: sourceData,
      speciesData: sourceSpeciesData,
    },
  };
}

export function reconcileVisibleSeries(visibleSpecies: Set<string>, availableSeries: string[]): Set<string> | null {
  if (availableSeries.length === 0) return null;

  const availableSet = new Set(availableSeries);
  const overlapping = Array.from(visibleSpecies).filter(name => availableSet.has(name));
  if (visibleSpecies.size === 0 || overlapping.length === 0) {
    return new Set(availableSeries);
  }

  return null;
}

type ZoomDomain = ChartZoomDomain;

import { toggleSetMember } from '../services/collections';
export const ResultsChart: React.FC<ResultsChartProps & {
  modelSource?: string | null;
  simulationOptions?: SimulationOptions | null;
}> = ({ results, model, isNFsim, visibleSpecies, onVisibleSpeciesChange, highlightedSeries = [], expressions = [], modelSource, simulationOptions, onRequestSpeciesData }) => {
  const [zoomHistory, setZoomHistory] = useState<ZoomDomain[]>([]);
  const [selection, setSelection] = useState<ZoomDomain | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'search'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [wrapperRef, setWrapperRef] = useState<HTMLDivElement | null>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [xAxisScale, setXAxisScale] = useState<'linear' | 'log'>('linear');
  const [yAxisScale, setYAxisScale] = useState<'linear' | 'log'>('linear');
  const [selectedSuffix, setSelectedSuffix] = useState<string>('__default__');
  const useMergedPhaseView = useMemo(
    () => isLikelyMultiPhaseSuffixRun(results, model),
    [results, model]
  );

  const availableSuffixes = useMemo(() => {
    if (useMergedPhaseView) return [MERGED_PHASE_SUFFIX];
    if (!results?.dataBySuffix) return ['__default__'];
    return getOrderedSuffixKeys(results, model);
  }, [results, model, useMergedPhaseView]);

  const isNFsimMode = useMemo(() => {
    if (typeof isNFsim === 'boolean') return isNFsim;
    const method = model?.simulationPhases?.[0]?.method;
    return method === 'nf' || method === 'nfsim';
  }, [isNFsim, model]);

  // Reset zoom when scale changes
  const handleXScaleChange = () => {
    setXAxisScale(prev => prev === 'linear' ? 'log' : 'linear');
    setZoomHistory([]);
    setSelection(null);
  };

  const handleYScaleChange = () => {
    setYAxisScale(prev => prev === 'linear' ? 'log' : 'linear');
    setZoomHistory([]);
    setSelection(null);
  };

  useEffect(() => {
    if (!wrapperRef) return;

    const updateDimensions = (nextWidth: number, nextHeight: number) => {
      if (nextWidth <= 0 || nextHeight <= 0) return;
      setDimensions((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight }
      );
    };

    const rafId = window.requestAnimationFrame(() => {
      updateDimensions(wrapperRef.offsetWidth, wrapperRef.offsetHeight);
    });

    const observer = new ResizeObserver(entries => {
      window.requestAnimationFrame(() => {
        const entry = entries[0];
        if (entry) {
          const { width, height } = entry.contentRect;
          updateDimensions(width, height);
        }
      });
    });

    observer.observe(wrapperRef);
    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [wrapperRef]);

  const hasValidDimensions = dimensions.width > 0 && dimensions.height > 0;

  // Reset zoom state when the results object changes to avoid carrying zoom across runs
  const [prevResults, setPrevResults] = useState(results);
  const [prevDefaultSuffix, setPrevDefaultSuffix] = useState(availableSuffixes[0] || '__default__');
  const nextDefaultSuffix = availableSuffixes[0] || '__default__';
  if (results !== prevResults || nextDefaultSuffix !== prevDefaultSuffix) {
    setPrevResults(results);
    setPrevDefaultSuffix(nextDefaultSuffix);
    setZoomHistory([]);
    setSelection(null);
    setSelectedSuffix(nextDefaultSuffix);
  }

  const [bnglPatternProjections, setBnglPatternProjections] = useState<
    Record<string, { indices: number[]; weights: number[] }>
  >({});

  useEffect(() => {
    const bnglExpressions = expressions.filter((e) => e.type === 'bngl');
    const source = modelSource || (model ? getRegisteredModelSource(model) : undefined);
    if (bnglExpressions.length === 0 || !source) {
      return;
    }

    let cancelled = false;
    void (async () => {
      if (typeof bnglService.evalObservable !== 'function') return;
      const next: Record<string, { indices: number[]; weights: number[] }> = {};
      for (const expr of bnglExpressions) {
        try {
          const resp = await bnglService.evalObservable(
            expr.expression,
            'Molecules',
            undefined,
            undefined,
            source,
          );
          if (
            Array.isArray(resp.matching_species_indices) &&
            Array.isArray(resp.matching_species_weights)
          ) {
            next[expr.expression] = {
              indices: resp.matching_species_indices,
              weights: resp.matching_species_weights,
            };
          }
        } catch {
          // Fall back to computeDynamicObservable if BNG3 session_eval_observable is unavailable
        }
      }
      if (!cancelled && Object.keys(next).length > 0) {
        setBnglPatternProjections((prev) => ({ ...prev, ...next }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [expressions, model, modelSource]);

  const { sourceData, sourceSpeciesData, selectedResults } = useMemo(
    () => getSelectedSimulationSlice(results, selectedSuffix, model),
    [results, selectedSuffix, model]
  );

  // Compute chart data with expression values
  const chartData = useMemo(() => {
    if (!results || !selectedResults) return [];
    if (expressions.length === 0) return sourceData;

    // Pre-compute BNGL expression values (once for all time points)
    const bnglExpressionValues: Map<string, number[]> = new Map();
    const bnglExpressions = expressions.filter(e => e.type === 'bngl');

    // 1. Prepare parameters map (filtering by seed species if bnglCode is available)
    const paramsMap = new Map<string, number>();
    if (model) {
      // Find seed parameters if we have access to the BNGL code
      // We'll prioritize the ones the user expects to see
      // Note: VisualizationPanel already computes this for autocomplete,
      // but we re-derive here for the computation logic.
      const seedParams = model.parameters ? Object.keys(model.parameters) : [];

      for (const pName of seedParams) {
        paramsMap.set(pName, model.parameters[pName]);
      }
    }

    if (bnglExpressions.length > 0 && sourceSpeciesData && results.speciesHeaders) {
      const spHeaders = results.speciesHeaders;
      for (const expr of bnglExpressions) {
        const bng3Proj = bnglPatternProjections[expr.expression];
        if (bng3Proj) {
          const vals = sourceSpeciesData.map((row) => {
            let sum = 0;
            for (let k = 0; k < bng3Proj.indices.length; k++) {
              const spName = spHeaders[bng3Proj.indices[k]];
              const weight = bng3Proj.weights[k] ?? 1;
              if (spName !== undefined) {
                sum += weight * (Number(row[spName]) || 0);
              }
            }
            return sum;
          });
          bnglExpressionValues.set(expr.name, vals);
        } else {
          // Await BNG3 session_eval_observable projection; do not evaluate patterns in TS.
          bnglExpressionValues.set(expr.name, new Array(sourceData.length).fill(0));
        }
      }
    } else if (bnglExpressions.length > 0) {
      console.warn('[ResultsChart] Cannot compute BNGL expressions - missing speciesData or speciesHeaders');
    }

    // Pre-compile custom math expressions once across the entire trajectory
    const samplePoint = sourceData[0];
    const sampleSpeciesPoint = sourceSpeciesData?.[0];
    const mathVariableNames = new Set<string>(['time']);
    if (model?.parameters) {
      for (const pName of Object.keys(model.parameters)) mathVariableNames.add(pName);
    }
    if (samplePoint) {
      for (const key of Object.keys(samplePoint)) {
        if (key !== 'time' && typeof samplePoint[key] === 'number') mathVariableNames.add(key);
      }
    }
    if (sampleSpeciesPoint) {
      for (const sName of Object.keys(sampleSpeciesPoint)) mathVariableNames.add(sName);
    }
    const variableNameList = Array.from(mathVariableNames);
    const compiledMathEvaluators = new Map<string, ((vars: Record<string, number>) => number | null) | null>();
    for (const expr of expressions) {
      if (expr.type !== 'bngl') {
        compiledMathEvaluators.set(expr.id, compileChartMathExpression(expr.expression, variableNameList));
      }
    }

    // Reuse a single scratch variable map across synchronous row evaluations to avoid per-row GC churn
    const variables: Record<string, number> = {
      ...(model?.parameters ?? {}),
      time: 0,
    };

    return sourceData.map((point, index) => {
      const newPoint: Record<string, any> = { ...point };
      variables.time = point.time ?? 0;

      // Add observable data
      for (const key of Object.keys(point)) {
        if (key !== 'time' && typeof point[key] === 'number') {
          variables[key] = point[key];
        }
      }

      // Add species concentration data if available
      const speciesPoint = sourceSpeciesData?.[index];
      if (speciesPoint) {
        for (const sName of Object.keys(speciesPoint)) {
          variables[sName] = speciesPoint[sName];
        }
      }

      // Evaluate each expression
      for (let eIdx = 0; eIdx < expressions.length; eIdx++) {
        const expr = expressions[eIdx];
        if (expr.type === 'bngl') {
          const values = bnglExpressionValues.get(expr.name);
          newPoint[expr.name] = values ? values[index] : 0;
        } else {
          const compiled = compiledMathEvaluators.get(expr.id);
          const value = compiled ? compiled(variables) : evaluateExpression(expr.expression, variables);
          newPoint[expr.name] = value ?? 0;
        }
      }

      return newPoint;
    });
  }, [results, selectedResults, sourceData, sourceSpeciesData, expressions, selectedSuffix, model, bnglPatternProjections]);

  const speciesToPlot = useMemo(
    () => (results?.headers ?? []).filter(h => h !== 'time'),
    [results?.headers],
  );

  const plotSeriesKeys = useMemo(() => {
    const exprKeys = expressions.map(expr => expr.name);
    return [...speciesToPlot, ...exprKeys];
  }, [speciesToPlot, expressions]);

  useEffect(() => {
    const reconciled = reconcileVisibleSeries(visibleSpecies, plotSeriesKeys);
    if (reconciled) {
      onVisibleSpeciesChange(reconciled);
    }
  }, [visibleSpecies, plotSeriesKeys, onVisibleSpeciesChange]);

  const plotData = useMemo(() => {
    if (!chartData || chartData.length === 0) return [];
    const useLogX = xAxisScale === 'log';
    const useLogY = yAxisScale === 'log';
    if (!useLogX && !useLogY) return chartData;

    return chartData
      .filter(point => !useLogX || (typeof point.time === 'number' && point.time > 0))
      .map((point) => {
        const next: Record<string, any> = { ...point };

        if (useLogX && typeof point.time === 'number' && point.time > 0) {
          next.__time = Math.log10(point.time);
        }

        if (useLogY) {
          plotSeriesKeys.forEach((seriesKey) => {
            const val = point[seriesKey];
            if (typeof val === 'number' && val > 0) {
              next[`__${seriesKey}`] = Math.log10(val);
            } else {
              next[`__${seriesKey}`] = null;
            }
          });
        }

        return next;
      });
  }, [chartData, plotSeriesKeys, xAxisScale, yAxisScale]);

  const handleMouseDown = useCallback((e: any) => {
    if (e && e.activeLabel) {
      setSelection({
        x1: e.activeLabel, x2: e.activeLabel,
        y1: e.activeCoordinate.y, y2: e.activeCoordinate.y // Placeholder
      });
    }
  }, []);

  const handleMouseMove = useCallback((e: any) => {
    if (e && e.activeLabel) {
      setSelection((prev) => (prev ? { ...prev, x2: e.activeLabel } : null));
    }
  }, []);

  const handleMouseUp = useCallback(() => {
    setSelection((prev) => {
      if (prev) {
        const { x1, x2 } = prev;
        if (typeof x1 === 'number' && typeof x2 === 'number' && Math.abs(x1 - x2) > 0.001) {
          const newDomain: ZoomDomain = {
            x1: Math.min(x1, x2),
            x2: Math.max(x1, x2),
            y1: 'dataMin',
            y2: 'dataMax'
          };
          setZoomHistory((history) => [...history, newDomain]);
        }
      }
      return null;
    });
  }, []);

  const handleDoubleClick = useCallback(() => {
    setZoomHistory([]);
  }, []);
  const filterVisibleSpecies = useCallback((name: string) => {
    if (filterMode === 'all') return true;
    if (filterMode === 'search') return searchTerm.trim() === '' ? true : name.toLowerCase().includes(searchTerm.toLowerCase());
    return true;
  }, [filterMode, searchTerm]);
  const currentDomain = zoomHistory.length > 0 ? zoomHistory[zoomHistory.length - 1] : undefined;
  const highlightSet = useMemo(() => new Set(highlightedSeries), [highlightedSeries]);

  // Use external legend for consistent layout and spacing
  const useExternalLegend = true;

  const chartMarginBottom = 36;

  const handleToggleSeries = useCallback((name: string) => {
    onVisibleSpeciesChange(toggleSetMember(visibleSpecies, name));
  }, [onVisibleSpeciesChange, visibleSpecies]);

  const handleLegendHighlight = useCallback((name: string) => {
    // If only this one is currently visible, toggle back to showing all
    if (visibleSpecies.size === 1 && visibleSpecies.has(name)) {
      // Restore all from the current filtered list (or all available headers)
      onVisibleSpeciesChange(new Set(speciesToPlot));
    } else {
      // Isolate just this one
      onVisibleSpeciesChange(new Set([name]));
    }
  }, [onVisibleSpeciesChange, speciesToPlot, visibleSpecies]);

  const formatAxisValue = useCallback((value: number, axis: 'x' | 'y') => {
    if (axis === 'x' && xAxisScale === 'log') {
      return Number.isFinite(value) ? value.toFixed(3) : String(value);
    }
    if (axis === 'y' && yAxisScale === 'log') {
      return Number.isFinite(value) ? value.toFixed(3) : String(value);
    }
    const abs = Math.abs(value);
    if (abs === 0) return '0';
    if (abs >= 1e9) return (value / 1e9).toFixed(1) + 'B';
    if (abs >= 1e6) return (value / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return (value / 1e3).toFixed(1) + 'K';
    if (abs > 0 && abs < 1e-3) return value.toExponential(2);
    if (abs < 0.01) return value.toPrecision(2);

    // Check if it's an integer to avoid 1.00 or 2.00, but keep 1.50
    if (Number.isInteger(value)) return value.toString();

    // For values between 0.01 and 1000, use up to 2 decimal places but trim unnecessary zeros
    const formatted = value.toFixed(2);
    return formatted.replace(/\.?0+$/, '');
  }, [xAxisScale, yAxisScale]);

  const timeKey = xAxisScale === 'log' ? '__time' : 'time';

  const xDomain = useMemo<readonly [number | 'dataMin', number | 'dataMax']>(() => {
    if (currentDomain) return [currentDomain.x1, currentDomain.x2] as const;
    if (xAxisScale !== 'log' || plotData.length === 0) return ['dataMin', 'dataMax'] as const;

    let minVal = Infinity;
    let maxVal = -Infinity;
    for (let i = 0; i < plotData.length; i++) {
      const val = plotData[i][timeKey];
      if (typeof val === 'number' && Number.isFinite(val)) {
        if (val < minVal) minVal = val;
        if (val > maxVal) maxVal = val;
      }
    }
    if (minVal === Infinity || maxVal === -Infinity) return ['dataMin', 'dataMax'] as const;
    const padding = Math.max(1e-6, maxVal - minVal) * 0.08;
    return [minVal, maxVal + padding] as const;
  }, [currentDomain, plotData, timeKey, xAxisScale]);

  const yDomain = useMemo<readonly [number | 'dataMin', number | 'dataMax']>(() => {
    if (currentDomain) return [currentDomain.y1, currentDomain.y2] as const;
    if (yAxisScale !== 'log') return [0, 'dataMax'] as const;
    if (plotData.length === 0) return ['dataMin', 'dataMax'] as const;

    const activeLogKeys = plotSeriesKeys
      .filter((key) => visibleSpecies.has(key))
      .map((key) => `__${key}`);
    let minVal = Infinity;
    let maxVal = -Infinity;
    for (let i = 0; i < plotData.length; i++) {
      const point = plotData[i];
      for (let k = 0; k < activeLogKeys.length; k++) {
        const val = point[activeLogKeys[k]];
        if (typeof val === 'number' && Number.isFinite(val)) {
          if (val < minVal) minVal = val;
          if (val > maxVal) maxVal = val;
        }
      }
    }
    if (minVal === Infinity || maxVal === -Infinity) return ['dataMin', 'dataMax'] as const;
    const padding = Math.max(1e-6, maxVal - minVal) * 0.08;
    return [minVal - padding, maxVal + padding] as const;
  }, [currentDomain, plotData, plotSeriesKeys, visibleSpecies, yAxisScale]);

  const filteredSpecies = useMemo(
    () => speciesToPlot.filter(filterVisibleSpecies).map((name, colorIndex) => ({ name, colorIndex })),
    [speciesToPlot, filterVisibleSpecies],
  );

  const activeDataKeys = useMemo(() => {
    const keys: string[] = [];
    for (let i = 0; i < filteredSpecies.length; i++) {
      const name = filteredSpecies[i].name;
      if (visibleSpecies.has(name)) {
        keys.push(yAxisScale === 'log' ? `__${name}` : name);
      }
    }
    for (let i = 0; i < expressions.length; i++) {
      const name = expressions[i].name;
      if (visibleSpecies.has(name)) {
        keys.push(yAxisScale === 'log' ? `__${name}` : name);
      }
    }
    return keys;
  }, [expressions, filteredSpecies, visibleSpecies, yAxisScale]);

  const displayPlotData = useMemo(
    () =>
      decimateChartData(
        plotData,
        timeKey,
        activeDataKeys,
        DEFAULT_MAX_CHART_POINTS,
        currentDomain ? [currentDomain.x1, currentDomain.x2] : undefined,
      ),
    [activeDataKeys, currentDomain, plotData, timeKey],
  );

  const legendPayload = useMemo(
    () => [
      ...filteredSpecies.map(({ name, colorIndex }) => ({
        value: name,
        color: CHART_COLORS[colorIndex % CHART_COLORS.length],
        inactive: !visibleSpecies.has(name),
      })),
      ...expressions
        .filter((expr) => filterVisibleSpecies(expr.name))
        .map((expr) => ({
          value: expr.name,
          color: expr.color,
          inactive: !visibleSpecies.has(expr.name),
        })),
    ],
    [expressions, filterVisibleSpecies, filteredSpecies, visibleSpecies],
  );

  const buildExportDescriptor = useCallback(async () => {
    if (!results) return null;
    const currentViewSeries = plotSeriesKeys.filter((name) =>
      (visibleSpecies.size === 0 || visibleSpecies.has(name)) && filterVisibleSpecies(name));
    const currentViewHeaders = ['time', ...currentViewSeries];
    const visibleRows = chartData.filter((row) => {
      if (!currentDomain) return true;
      const time = typeof row.time === 'number' ? row.time : Number(row.time);
      const xValue = xAxisScale === 'log' && time > 0 ? Math.log10(time) : time;
      return Number.isFinite(xValue)
        && typeof currentDomain.x1 === 'number'
        && typeof currentDomain.x2 === 'number'
        && xValue >= currentDomain.x1
        && xValue <= currentDomain.x2;
    });
    const currentViewRows = visibleRows.map((row) =>
      Object.fromEntries(currentViewHeaders.map((header) => [header, row[header]])),
    );
    const { createSimulationResultsExportDescriptor } = await import('../services/resultsExport');
    return createSimulationResultsExportDescriptor({
      results,
      modelSource,
      simulationOptions,
      currentRows: currentViewRows,
      currentHeaders: currentViewHeaders,
      currentFigureSvg: () => wrapperRef?.querySelector('svg')?.outerHTML ?? null,
      requestFullSpeciesData: onRequestSpeciesData,
    });
  }, [chartData, currentDomain, filterVisibleSpecies, modelSource, onRequestSpeciesData, plotSeriesKeys, results, simulationOptions, visibleSpecies, wrapperRef, xAxisScale]);

  if (!results || sourceData.length === 0) {
    return (
      <Card className="flex h-96 max-w-full items-center justify-center overflow-hidden">
        <p className="text-slate-500 dark:text-slate-400">Run a simulation to see the results.</p>
      </Card>
    );
  }



  const yAxisBaseLabel = isNFsimMode ? 'Counts' : 'Concentration';
  const yAxisLabel = yAxisScale === 'log' ? `log(${yAxisBaseLabel})` : yAxisBaseLabel;
  const xAxisLabel = xAxisScale === 'log' ? 'log(Time)' : 'Time';

  return (
    <Card className="max-w-full flex flex-col h-auto">
      {/* Suffix Tabs (if multiple available) */}
      {availableSuffixes.length > 1 && (
        <div className="flex flex-wrap gap-1.5 p-2 px-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50">
          {availableSuffixes.map(sfx => (
            <button
              key={sfx}
              onClick={() => { setSelectedSuffix(sfx); setZoomHistory([]); setSelection(null); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:focus-visible:ring-blue-400 ${
                selectedSuffix === sfx
                  ? 'bg-white dark:bg-slate-900 border-blue-200 text-blue-700 shadow-sm dark:bg-blue-900/40 dark:border-blue-700 dark:text-blue-300'
                  : 'bg-transparent border-transparent text-slate-600 dark:text-slate-400 hover:bg-slate-200/50 dark:text-slate-400 dark:hover:bg-slate-800/50'
              }`}
            >
              {sfx === '__default__' ? 'Default Output' : sfx}
            </button>
          ))}
        </div>
      )}

      <div 
        ref={setWrapperRef}
        className="h-[clamp(300px,42vh,520px)] w-full relative text-slate-700 dark:text-slate-300"
        style={{ width: '100%' }}
      >
        {hasValidDimensions ? (
          <Suspense
            fallback={
              <div className="w-full h-full flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
                Loading chart...
              </div>
            }
          >
            <ResultsLineChart
              width={dimensions.width}
              height={dimensions.height}
              plotData={displayPlotData}
              chartMarginBottom={chartMarginBottom}
              timeKey={timeKey}
              xAxisLabel={xAxisLabel}
              yAxisLabel={yAxisLabel}
              yAxisScale={yAxisScale}
              xDomain={xDomain}
              yDomain={yDomain}
              formatAxisValue={formatAxisValue}
              filteredSpecies={filteredSpecies}
              expressions={expressions}
              visibleSpecies={visibleSpecies}
              highlightSet={highlightSet}
              selection={selection}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onDoubleClick={handleDoubleClick}
            />
          </Suspense>
        ) : (
          <div className="w-full h-full flex items-center justify-center text-slate-500 dark:text-slate-400">
            Initializing chart dimensions...
          </div>
        )}
      </div>

      {/* External legend */}
      {useExternalLegend && (
        <div className="py-4 px-2 border-t border-slate-50 dark:border-slate-800/20 max-h-48 overflow-y-auto">
          <InlineLegend
            payload={legendPayload}
            onToggle={handleToggleSeries}
            onIsolate={handleLegendHighlight}
          />
        </div>
      )}



      {/* Toolbar: uses @container so buttons compact cleanly based on panel width, never wrapping mid-label */}
      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 shrink-0 @container">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="inline-flex gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md shrink-0">
              <button
                className={`whitespace-nowrap px-2.5 py-1 text-xs font-medium rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:focus-visible:ring-blue-400 ${filterMode === 'all' ? 'bg-white dark:bg-slate-700 shadow-sm text-slate-700 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300 hover:text-slate-800 dark:hover:text-slate-100'}`}
                onClick={() => setFilterMode('all')}
                aria-pressed={filterMode === 'all'}
              >
                All
              </button>
              <button
                className={`whitespace-nowrap px-2.5 py-1 text-xs font-medium rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:focus-visible:ring-blue-400 ${filterMode === 'search' ? 'bg-white dark:bg-slate-700 shadow-sm text-slate-700 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300 hover:text-slate-800 dark:hover:text-slate-100'}`}
                onClick={() => setFilterMode('search')}
                aria-pressed={filterMode === 'search'}
              >
                Search
              </button>
            </div>
            {filterMode === 'search' && (
              <input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filter series..."
                aria-label="Filter series"
                className="w-28 @[540px]:w-36 border border-slate-200 dark:border-slate-700 px-2 py-1 rounded text-xs bg-transparent dark:text-slate-200 focus:ring-2 focus:ring-blue-500 outline-none"
              />
            )}

            {/* Scale toggles */}
            <div className="flex items-center gap-1 pl-2 border-l border-slate-200 dark:border-slate-700 shrink-0">
              <span className="hidden @[560px]:inline text-xs text-slate-500 dark:text-slate-300 mr-0.5 whitespace-nowrap">
                Scale:
              </span>
              <button
                onClick={handleXScaleChange}
                aria-pressed={xAxisScale === 'log'}
                className={`whitespace-nowrap shrink-0 px-2 py-1 text-xs font-medium rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:focus-visible:ring-blue-400 ${xAxisScale === 'log' ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'}`}
                title={`X-axis scale: ${xAxisScale === 'log' ? 'Log' : 'Linear'} (click to toggle; resets zoom)`}
              >
                X:{' '}
                {xAxisScale === 'log' ? (
                  'Log'
                ) : (
                  <>
                    <span className="hidden @[480px]:inline">Linear</span>
                    <span className="@[480px]:hidden">Lin</span>
                  </>
                )}
              </button>
              <button
                onClick={handleYScaleChange}
                aria-pressed={yAxisScale === 'log'}
                className={`whitespace-nowrap shrink-0 px-2 py-1 text-xs font-medium rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:focus-visible:ring-blue-400 ${yAxisScale === 'log' ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'}`}
                title={`Y-axis scale: ${yAxisScale === 'log' ? 'Log' : 'Linear'} (click to toggle; resets zoom)`}
              >
                Y:{' '}
                {yAxisScale === 'log' ? (
                  'Log'
                ) : (
                  <>
                    <span className="hidden @[480px]:inline">Linear</span>
                    <span className="@[480px]:hidden">Lin</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 ml-auto">
            {((results as SimulationResults & { provenance?: { bng3_commit?: string; abi_version?: number } } | null)?.provenance?.bng3_commit) && (
              <span
                className="whitespace-nowrap shrink-0 text-[10px] font-mono text-slate-600 dark:text-slate-300 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800/60"
                title={`BNG3 commit ${(results as any).provenance.bng3_commit} (ABI v${(results as any).provenance.abi_version ?? '?'})`}
                data-testid="bng3-provenance-badge"
              >
                BNG3 {String((results as any).provenance.bng3_commit).slice(0, 8)}
              </span>
            )}
            {/* Reset View Button */}
            <button
              onClick={() => { setZoomHistory([]); setSelection(null); onVisibleSpeciesChange(new Set(speciesToPlot)); }}
              title="Reset zoom and visible series"
              className="whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:focus-visible:ring-blue-400"
            >
              <span className="hidden @[520px]:inline">Reset View</span>
              <span className="@[520px]:hidden">Reset</span>
            </button>

            <ResultsExportControl
              getDescriptor={buildExportDescriptor}
              analysisType="Time Courses"
              className="px-2.5 py-1.5 text-xs"
            />
          </div>
        </div>
      </div>
    </Card>
  );
};
