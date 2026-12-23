import React, { useState, useCallback, useMemo, useRef } from 'react';
import { BNGLModel, SimulationOptions, SimulationResults } from '../../types';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { InfoIcon } from '../icons/InfoIcon';
import { CHART_COLORS } from '../../src/utils/chartColors';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor } from '../../services/resultsExport';
import { bnglService } from '../../services/bnglService';
import { getRegisteredModelSource } from '../../services/modelSourceRegistry';

interface TemporalAnalysisTabProps {
  model: BNGLModel | null;
  results: SimulationResults | null;
  onSimulate: (options: SimulationOptions) => void;
  onCancelSimulation: () => void;
  isSimulating: boolean;
  modelSource?: string | null;
}

interface TemporalSummary {
  numChannels: number;
  numBins: number;
  totalFirings: number;
  activeChannels: number;
  channelStats: Array<{
    reactionIndex: number;
    name: string;
    count: number;
    meanInterEventTime: number | null;
  }>;
}

export const TemporalAnalysisTab: React.FC<TemporalAnalysisTabProps> = ({
  model, results, onSimulate, onCancelSimulation, isSimulating, modelSource,
}) => {
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [temporalResult, setTemporalResult] = useState<TemporalSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<{ min: number; max: number } | null>(null);
  const [showAllChannels, setShowAllChannels] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const runGenerationRef = useRef(0);

  const firingLog = results?.firingLog;

  const [prevModel, setPrevModel] = useState<BNGLModel | null>(model);
  const [prevResults, setPrevResults] = useState<SimulationResults | null>(results);
  if (model !== prevModel || results !== prevResults) {
    setPrevModel(model);
    setPrevResults(results);
    setTemporalResult(null);
    setZoom(null);
    setError(null);
    setIsAnalyzing(false);
  }

  React.useEffect(() => {
    return () => {
      runGenerationRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [model, results]);

  const handleRunSSA = useCallback(() => {
    if (!model) return;
    onSimulate({
      method: 'ssa',
      t_end: model.simulationOptions?.t_end || 100,
      n_steps: model.simulationOptions?.n_steps || 200,
      recordFirings: true,
      maxFiringEvents: 100000,
    } as SimulationOptions);
  }, [model, onSimulate]);

  const handleCancelAnalyze = useCallback(() => {
    runGenerationRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsAnalyzing(false);
  }, []);

  const handleAnalyze = useCallback(async () => {
    if (!firingLog || firingLog.length === 0) return;

    abortControllerRef.current?.abort();
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const runId = ++runGenerationRef.current;

    setIsAnalyzing(true);
    setError(null);

    try {
      const source = modelSource || (model ? getRegisteredModelSource(model) : undefined);
      if (!source || typeof Worker === 'undefined' || typeof bnglService?.analyze !== 'function') {
        throw new Error('Temporal analysis requires the loaded BNGL source and BNG3 WASM worker.');
      }

      const reactionsList = results?.expandedReactions || model?.reactions || [];
      const uniqueIndices = new Set<number>(firingLog.map((e) => e.reactionIndex));
      const channelNames = Array.from({ length: Math.max(reactionsList.length, ...uniqueIndices, 0) + 1 }, (_, i) => {
        const rxn = reactionsList[i] as { name?: string } | undefined;
        return rxn?.name || `R${i + 1}`;
      });

      const { result: bng3It } = await bnglService.analyze<{
        numChannels?: number;
        numBins?: number;
      }>('temporal_it', {
        bnglSource: source,
        analysisOptions: {
          events: firingLog.map((e) => ({ time: e.time, rule_index: e.reactionIndex })),
          channel_names: channelNames,
          num_time_bins: 20,
        },
      }, { signal: abortController.signal });

      if (runGenerationRef.current !== runId || abortController.signal.aborted) {
        return;
      }

      const timesByRxn = new Map<number, number[]>();
      for (const ev of firingLog) {
        const arr = timesByRxn.get(ev.reactionIndex) ?? [];
        arr.push(ev.time);
        timesByRxn.set(ev.reactionIndex, arr);
      }

      const channelStats = Array.from(timesByRxn.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([rxnIdx, times]) => {
          let meanIet: number | null = null;
          if (times.length >= 2) {
            const sorted = [...times].sort((a, b) => a - b);
            meanIet = (sorted[sorted.length - 1] - sorted[0]) / (sorted.length - 1);
          }
          return {
            reactionIndex: rxnIdx,
            name: channelNames[rxnIdx] ?? `R${rxnIdx + 1}`,
            count: times.length,
            meanInterEventTime: meanIet,
          };
        });

      setTemporalResult({
        numChannels: Number(bng3It.numChannels ?? channelStats.length),
        numBins: Number(bng3It.numBins ?? 20),
        totalFirings: firingLog.length,
        activeChannels: channelStats.length,
        channelStats,
      });
    } catch (err: any) {
      if (runGenerationRef.current === runId && !abortController.signal.aborted && err?.name !== 'AbortError') {
        setError(err?.message || 'Temporal analysis failed');
      }
    } finally {
      if (abortControllerRef.current === abortController) {
        abortControllerRef.current = null;
      }
      if (runGenerationRef.current === runId) {
        setIsAnalyzing(false);
      }
    }
  }, [firingLog, model, modelSource, results]);

  const pianoRollData = useMemo(() => {
    if (!firingLog || firingLog.length === 0) return null;

    const reactionNames = new Map<number, string>();
    const reactionTimes = new Map<number, number[]>();

    for (const event of firingLog) {
      if (!reactionTimes.has(event.reactionIndex)) {
        reactionTimes.set(event.reactionIndex, []);
        const rxn = (results?.expandedReactions || model?.reactions)?.[event.reactionIndex] as { name?: string } | undefined;
        reactionNames.set(event.reactionIndex, rxn?.name || `R${event.reactionIndex + 1}`);
      }
      reactionTimes.get(event.reactionIndex)!.push(event.time);
    }

    return { reactionNames, reactionTimes };
  }, [firingLog, model, results]);

  const exportDescriptor = useMemo(() => {
    if (!firingLog || firingLog.length === 0) return null;

    const firingRows = firingLog.map((event, index) => ({
      event_index: index + 1,
      time: event.time,
      reaction_index: event.reactionIndex,
      propensity: event.propensity,
    }));
    const firingHeaders = ['event_index', 'time', 'reaction_index', 'propensity'];
    const currentRows = zoom
      ? firingRows.filter((row) => row.time >= zoom.min && row.time <= zoom.max)
      : firingRows;

    return createStructuredAnalysisResultsExportDescriptor({
      analysisType: 'Temporal firing-log analysis',
      filenamePrefix: 'temporal-analysis',
      result: { firingLog, bng3Temporal: temporalResult },
      resultFileName: 'temporal-result',
      resultLabel: 'Firing events and BNG3 temporal summary',
      resultDescription: 'Reaction-firing events recorded from BNG3 SSA and BNG3 temporal channel binning summary.',
      modelSource,
      settings: { recordedFiringEvents: firingLog.length },
      fullTable: {
        path: 'data/firing-log.csv',
        label: 'Complete reaction firing log',
        description: 'All recorded firing events from the completed BNG3 SSA simulation.',
        rows: firingRows,
        headers: firingHeaders,
      },
      currentTable: {
        path: 'data/current-view.csv',
        label: 'Current temporal view',
        description: 'The currently visible firing-log window.',
        rows: currentRows,
        headers: firingHeaders,
      },
    });
  }, [firingLog, modelSource, temporalResult, zoom]);

  if (!model) {
    return (
      <div className="text-slate-500 dark:text-slate-300 p-4">
        Parse a model to run temporal firing-log analysis.
      </div>
    );
  }

  return (
    <div className="space-y-4 h-full flex flex-col overflow-auto p-2">
      <div className="p-3 rounded-md bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-200 flex items-start gap-3 shrink-0">
        <InfoIcon className="w-5 h-5 mt-0.5 flex-shrink-0" />
        <p className="text-sm">
          <b>Temporal Firing Analysis:</b> Inspects individual reaction firing events recorded by BNG3 SSA
          and summarizes channel activity via BNG3 <code className="font-mono">temporal_it</code>.
        </p>
      </div>

      <Card className="p-4 shrink-0">
        <div className="flex gap-2 items-center flex-wrap">
          <Button onClick={handleRunSSA} disabled={isSimulating}>
            {isSimulating && <LoadingSpinner className="w-4 h-4 mr-2" />}
            {isSimulating ? 'Running SSA...' : '1. Run SSA with Firing Log'}
          </Button>
          <Button
            onClick={handleAnalyze}
            disabled={isAnalyzing || !firingLog || firingLog.length === 0}
            variant={firingLog && firingLog.length > 0 ? 'primary' : 'secondary'}
          >
            {isAnalyzing && <LoadingSpinner className="w-4 h-4 mr-2" />}
            {isAnalyzing ? 'Analyzing...' : '2. Analyze Information Flow'}
          </Button>
          {isSimulating && (
            <Button variant="danger" onClick={onCancelSimulation}>Cancel</Button>
          )}
          {isAnalyzing && (
            <Button variant="danger" onClick={handleCancelAnalyze}>Cancel Analysis</Button>
          )}
          {firingLog && (
            <span className="text-xs text-slate-500 dark:text-slate-300">
              {firingLog.length.toLocaleString()} firing events recorded
            </span>
          )}
          {exportDescriptor && <ResultsExportControl descriptor={exportDescriptor} className="px-3 py-1.5 text-xs" />}
        </div>
      </Card>

      {error && (
        <div className="p-3 rounded-md bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300 text-sm shrink-0">
          {error}
        </div>
      )}

      {temporalResult && (
        <Card className="p-4 shrink-0 space-y-3">
          <div className="flex flex-wrap gap-6 text-sm">
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400 block">BNG3 Channels</span>
              <span className="font-semibold">{temporalResult.numChannels}</span>
            </div>
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400 block">Time Bins</span>
              <span className="font-semibold">{temporalResult.numBins}</span>
            </div>
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400 block">Active Channels</span>
              <span className="font-semibold">{temporalResult.activeChannels}</span>
            </div>
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400 block">Total Firings</span>
              <span className="font-semibold">{temporalResult.totalFirings.toLocaleString()}</span>
            </div>
          </div>
          {temporalResult.channelStats.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 text-left text-slate-500">
                    <th className="py-1 pr-3">Channel</th>
                    <th className="py-1 pr-3 text-right">Firings</th>
                    <th className="py-1 text-right">Mean Inter-Event Time</th>
                  </tr>
                </thead>
                <tbody>
                  {temporalResult.channelStats.map((ch) => (
                    <tr key={ch.reactionIndex} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="py-1 pr-3 font-mono">{ch.name}</td>
                      <td className="py-1 pr-3 text-right font-mono">{ch.count.toLocaleString()}</td>
                      <td className="py-1 text-right font-mono">
                        {ch.meanInterEventTime !== null ? ch.meanInterEventTime.toPrecision(4) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {pianoRollData && (
        <Card className="p-4">
          <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-1">
            Reaction Firing Piano Roll
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-300 mb-3">
            Each row is a reaction channel. Vertical ticks mark individual firing events from BNG3 SSA.
          </p>
          {(() => {
            const tFullMin = 0;
            const tFullMax = firingLog![firingLog!.length - 1]?.time || 1;
            const lo = zoom ? zoom.min : tFullMin;
            const hi = zoom ? zoom.max : tFullMax;
            const step = (tFullMax - tFullMin) / 1000 || 0.001;
            return (
              <div className="flex flex-col gap-1 mb-3 text-xs text-slate-600 dark:text-slate-300">
                <div className="flex items-center gap-2">
                  <span className="w-10">Start</span>
                  <input type="range" min={tFullMin} max={tFullMax} step={step} value={lo}
                    onChange={(e) => setZoom({ min: Math.min(Number(e.target.value), hi - step), max: hi })}
                    className="flex-1" aria-label="Piano roll window start time" />
                  <span className="w-16 text-right font-mono">{lo.toPrecision(3)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-10">End</span>
                  <input type="range" min={tFullMin} max={tFullMax} step={step} value={hi}
                    onChange={(e) => setZoom({ min: lo, max: Math.max(Number(e.target.value), lo + step) })}
                    className="flex-1" aria-label="Piano roll window end time" />
                  <span className="w-16 text-right font-mono">{hi.toPrecision(3)}</span>
                </div>
                {zoom && (
                  <button onClick={() => setZoom(null)}
                    aria-label="Reset zoom"
                    className="self-start mt-1 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700">
                    Reset zoom
                  </button>
                )}
              </div>
            );
          })()}
          {(() => {
            const allReactions = Array.from(pianoRollData.reactionNames.entries()).sort((a, b) => {
              const countDiff = (pianoRollData.reactionTimes.get(b[0])?.length ?? 0) - (pianoRollData.reactionTimes.get(a[0])?.length ?? 0);
              return countDiff !== 0 ? countDiff : a[0] - b[0];
            });
            const MAX_DEFAULT_ROWS = 25;
            const visibleReactions = showAllChannels ? allReactions : allReactions.slice(0, MAX_DEFAULT_ROWS);
            const nRows = visibleReactions.length;
            const rowStride = 32;
            const rowH = 26;
            const rowAreaH = nRows * rowStride;
            const tickAreaH = 34;
            const totalH = Math.max(180, rowAreaH + tickAreaH + 16);
            const tFullMin = 0;
            const tFullMax = firingLog![firingLog!.length - 1]?.time || 1;
            const tMin = zoom ? zoom.min : tFullMin;
            const tMax = zoom ? zoom.max : tFullMax;
            const axisY = rowAreaH + 12;

            return (
              <div className="space-y-2">
                {allReactions.length > MAX_DEFAULT_ROWS && (
                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      Showing {visibleReactions.length} of {allReactions.length} active channels (sorted by firing count)
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllChannels((prev) => !prev)}
                      className="text-primary hover:underline font-medium"
                    >
                      {showAllChannels ? `Show top ${MAX_DEFAULT_ROWS}` : `Show all ${allReactions.length}`}
                    </button>
                  </div>
                )}
                <div className="max-h-[460px] overflow-y-auto rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                  <svg
                    ref={svgRef}
                    width="100%"
                    height={totalH}
                    viewBox={`0 0 1000 ${totalH}`}
                    preserveAspectRatio="xMinYMin meet"
                    className="block w-full bg-white dark:bg-slate-900"
                    role="img"
                    aria-label="Reaction firing piano roll visualization"
                  >
                    <line x1={110} y1={axisY} x2={955} y2={axisY} stroke="#cbd5e1" strokeWidth={1} />
                    {Array.from({ length: 11 }, (_, i) => {
                      const x = 110 + (i / 10) * 845;
                      const t = tMin + (i / 10) * (tMax - tMin);
                      return (
                        <g key={`grid-${i}`}>
                          <line x1={x} y1={10} x2={x} y2={axisY} stroke="#e2e8f0" strokeWidth={0.5} />
                          <text x={x} y={axisY + 14} textAnchor="middle" fontSize="11" fill="#64748b" fontWeight="500">
                            {t.toPrecision(3)}
                          </text>
                        </g>
                      );
                    })}
                    {visibleReactions.map(([rxnIdx, name], row) => {
                      const y = row * rowStride + 10;
                      const times = pianoRollData.reactionTimes.get(rxnIdx) || [];
                      const color = CHART_COLORS[row % CHART_COLORS.length];
                      return (
                        <g key={`rxn-${rxnIdx}`}>
                          <text x={104} y={y + rowH / 2 + 4} textAnchor="end" fontSize="11" fill="#475569" fontWeight="500">
                            {name.length > 14 ? name.substring(0, 14) + '\u2026' : name}
                          </text>
                          <rect x={110} y={y} width={845} height={rowH} fill={row % 2 === 0 ? '#f8fafc' : '#f1f5f9'} opacity={0.75} rx={2} />
                          <text x={962} y={y + rowH / 2 + 4} textAnchor="start" fontSize="10" fill="#64748b">
                            {times.length.toLocaleString()}
                          </text>
                          {(times.length > 3000
                            ? times.filter((_, i) => i % Math.ceil(times.length / 3000) === 0)
                            : times
                          ).filter((t) => t >= tMin && t <= tMax).map((t, i) => {
                            const x = 110 + ((t - tMin) / Math.max(1e-12, tMax - tMin)) * 845;
                            return (
                              <line key={i} x1={x} y1={y + 2} x2={x} y2={y + rowH - 2} stroke={color} strokeWidth={1.25} opacity={0.8} />
                            );
                          })}
                        </g>
                      );
                    })}
                    <text x={532} y={axisY + 30} textAnchor="middle" fontSize="12" fontWeight="bold" fill="#334155">Time</text>
                  </svg>
                </div>
              </div>
            );
          })()}
        </Card>
      )}

      {!firingLog && !isSimulating && (
        <div className="flex-1 flex items-center justify-center text-slate-400 dark:text-slate-300 text-sm">
          Run an SSA simulation with firing log to begin temporal analysis.
        </div>
      )}
    </div>
  );
};
