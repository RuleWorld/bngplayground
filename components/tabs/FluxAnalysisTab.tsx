import React, { useEffect, useMemo, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell, Legend } from 'recharts';
import { BNGLModel, SimulationResults } from '../../types';
import { Card } from '../ui/Card';
import { Select } from '../ui/Select';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor } from '../../services/resultsExport';
import { bnglService } from '../../services/bnglService';
import { getRegisteredModelSource } from '../../services/modelSourceRegistry';

const FLUX_COLORS = {
  production: '#22c55e',
  consumption: '#ef4444',
  neutral: '#3b82f6',
} as const;

interface FluxAnalysisTabProps {
  model: BNGLModel | null;
  results: SimulationResults | null;
  modelSource?: string | null;
}

interface FluxData {
  reactionName: string;
  rate: string;
  rateConstant: number;
  reactants: string[];
  products: string[];
  flux: number;
  direction: 'production' | 'consumption' | 'neutral';
}

export const FluxAnalysisTab: React.FC<FluxAnalysisTabProps> = ({ model, results, modelSource }) => {
  const [selectedTimeIndex, setSelectedTimeIndex] = useState(() => Math.max(0, (results?.data.length ?? 1) - 1));
  const [selectedSpecies, setSelectedSpecies] = useState<string | null>(null);
  const [topN, setTopN] = useState<number | 'all'>(10);
  const [bng3Crnt, setBng3Crnt] = useState<{
    deficiency: number;
    stoichRank: number;
    numComplexes: number;
    numLinkageClasses: number;
    isWeaklyReversible: boolean;
    deficiencyZeroVerdict: string;
    deficiencyOneVerdict: string;
    numConservationLaws: number;
  } | null>(null);
  const [prevResults, setPrevResults] = useState(results);
  const [prevModel, setPrevModel] = useState(model);

  if (results !== prevResults) {
    setPrevResults(results);
    setSelectedTimeIndex(Math.max(0, (results?.data.length ?? 1) - 1));
  }
  if (model !== prevModel) {
    setPrevModel(model);
    setBng3Crnt(null);
    setSelectedSpecies(null);
  }

  const selectedTime = useMemo(() => {
    if (!results?.data || results.data.length === 0) return model?.simulationOptions?.t_end ?? 100;
    const idx = Math.min(selectedTimeIndex, Math.max(0, results.data.length - 1));
    const raw = results.data[idx]?.time;
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : (model?.simulationOptions?.t_end ?? 100);
  }, [model?.simulationOptions?.t_end, results?.data, selectedTimeIndex]);

  // A new selection must invalidate the chart and export in the same render.
  const source = modelSource || (model ? getRegisteredModelSource(model) : undefined);
  const available = Boolean(source && typeof Worker !== 'undefined' && typeof bnglService?.analyze === 'function');
  const request = useMemo(() => ({
    model, results, source, selectedTime, selectedTimeIndex,
  }), [model, results, source, selectedTime, selectedTimeIndex]);
  const [outcome, setOutcome] = useState<{
    request: typeof request;
    fluxes?: number[];
    reactions?: BNGLModel['reactions'];
    error?: string;
  } | null>(null);
  const current = outcome?.request === request ? outcome : null;
  const bng3IntegratedFlux = current?.fluxes;
  const fetchedReactions = current?.reactions;

  useEffect(() => {
    const { model, results, source, selectedTime, selectedTimeIndex } = request;
    if (!model || !results?.expandedReactions?.length || !source || !available) {
      return;
    }
    const expandedReactions = results.expandedReactions;
    let cancelled = false;
    const parameterOverrides = bnglService.getParameterOverridesForSource?.(source);
    const fluxSteps = Math.max(10, Math.min(selectedTimeIndex, 500));
    const fluxPromise = selectedTime > 0
      ? bnglService.analyze('flux', {
          bnglSource: source,
          ...(parameterOverrides ? { parameterOverrides } : {}),
          analysisOptions: { t_end: selectedTime, n_steps: fluxSteps },
        })
      : Promise.resolve({
          result: {
            integratedReactionFlux: new Array(expandedReactions.length).fill(0),
          },
        });
    void Promise.all([
      bnglService.analyze('crnt', { bnglSource: source }),
      fluxPromise,
    ]).then(async ([crntRes, fluxRes]) => {
      if (cancelled) return;
      setBng3Crnt(crntRes.result as unknown as typeof bng3Crnt);
      const fluxes = (fluxRes.result as { integratedReactionFlux?: number[] })?.integratedReactionFlux;
      if (!Array.isArray(fluxes) || !fluxes.length || !fluxes.every(Number.isFinite)) {
        throw new Error('The solver returned incomplete reaction fluxes.');
      }

      let reactions = expandedReactions;
      if (fluxes.length > reactions.length) {
        const prepared = await bnglService.getPreparedNetwork(parameterOverrides, {
          description: 'Load expanded reactions for flux analysis',
        });
        if (cancelled) return;
        reactions = prepared.reactions;
      }
      if (reactions.length !== fluxes.length) {
        throw new Error('Reaction count differs from the flux result. Re-run the simulation.');
      }
      setOutcome({ request, fluxes, reactions });
    }).catch((error: unknown) => {
      if (!cancelled) {
        setBng3Crnt(null);
        const message = error instanceof Error ? error.message : String(error);
        setOutcome({ request, error: message || 'No diagnostic was returned.' });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [available, request]);

  const timePoints = useMemo(() => {
    if (!results?.data) return [];
    return results.data.map((d, i) => ({
      index: i,
      time: d.time ?? i,
    }));
  }, [results]);

  const speciesNames = useMemo(() => {
    if (!model) return [];
    return model.species.map((s) => s.name);
  }, [model]);

  const fluxData = useMemo<FluxData[]>(() => {
    if (!bng3IntegratedFlux || !fetchedReactions) return [];
    return bng3IntegratedFlux
      .map((fluxVal, index): FluxData => {
        const rxn = fetchedReactions[index];
        const reactants = rxn?.reactants ?? [];
        const products = rxn?.products ?? [];
        let direction: 'production' | 'consumption' | 'neutral' = 'neutral';
        if (selectedSpecies) {
          // Expanded reactions repeat a species for each stoichiometric copy.
          const net = products.filter(name => name === selectedSpecies).length
            - reactants.filter(name => name === selectedSpecies).length;
          if (net < 0) direction = 'consumption';
          else if (net > 0) direction = 'production';
        }
        return {
          reactionName: rxn?.name ?? `R${index + 1}`,
          rate: rxn?.rate ?? '',
          rateConstant: rxn?.rateConstant ?? 0,
          reactants,
          products,
          flux: fluxVal,
          direction,
        };
      })
      .sort((a, b) => Math.abs(b.flux) - Math.abs(a.flux));
  }, [bng3IntegratedFlux, fetchedReactions, selectedSpecies]);

  const topFluxes = useMemo(() => {
    return topN === 'all' ? fluxData : fluxData.slice(0, topN);
  }, [fluxData, topN]);

  const chartData = useMemo(() => {
    return topFluxes.map((f) => ({
      name: f.reactionName,
      flux: f.flux,
      direction: f.direction,
      tooltip: `${f.reactants.join(' + ')} → ${f.products.join(' + ')}`,
    }));
  }, [topFluxes]);

  const exportDescriptor = useMemo(() => {
    if (!results || fluxData.length === 0) return null;
    const currentTimeIndex = Math.min(selectedTimeIndex, Math.max(0, results.data.length - 1));
    const rows = (values: FluxData[]) => values.map((flux) => ({
      reaction: flux.reactionName,
      reactants: flux.reactants.join(' + '),
      products: flux.products.join(' + '),
      rate_constant: flux.rateConstant,
      rate: flux.rate,
      flux: flux.flux,
      direction: flux.direction,
    }));
    const headers = ['reaction', 'reactants', 'products', 'rate_constant', 'rate', 'flux', 'direction'];
    const allRows = rows(fluxData);
    const visibleRows = rows(topFluxes);
    return createStructuredAnalysisResultsExportDescriptor({
      analysisType: 'Reaction flux analysis',
      filenamePrefix: 'flux-analysis',
      result: {
        time: results.data[currentTimeIndex]?.time ?? currentTimeIndex,
        selectedSpecies,
        fluxes: fluxData,
      },
      resultFileName: 'flux-result',
      resultLabel: 'Integrated reaction flux values',
      resultDescription: `Time-integrated reaction fluxes over [0, ${selectedTime}] computed by BNG3.`,
      modelSource,
      settings: {
        timePointIndex: currentTimeIndex,
        selectedSpecies: selectedSpecies ?? undefined,
        topN,
      },
      fullTable: {
        path: 'data/all-reaction-fluxes.csv',
        label: 'All reaction fluxes',
        description: 'Complete reaction-flux table at the selected time point.',
        rows: allRows,
        headers,
      },
      currentTable: {
        path: 'data/current-view.csv',
        label: 'Current flux view',
        description: 'The currently displayed top-N fluxes.',
        rows: visibleRows,
        headers,
      },
    });
  }, [fluxData, modelSource, results, selectedSpecies, selectedTime, selectedTimeIndex, topFluxes, topN]);

  if (!model || !results || !results.data || results.data.length === 0) {
    return (
      <Card>
        <div className="text-slate-500 dark:text-slate-400 text-center py-8">
          Run a simulation first to analyze reaction fluxes.
        </div>
      </Card>
    );
  }

  if (!results.expandedReactions || results.expandedReactions.length === 0) {
    return (
      <Card>
        <div className="text-slate-500 dark:text-slate-400 text-center py-8 space-y-2">
          <p className="font-medium">No concrete reactions available for flux analysis.</p>
          <p className="text-sm">
            This feature requires the expanded reaction network. The model has {model.reactionRules?.length ?? 0} reaction rules.
            Re-run the simulation to generate the concrete reactions.
          </p>
          <p className="text-xs mt-4">
            💡 Tip: Check the Regulatory Graph tab for rule-level analysis.
          </p>
        </div>
      </Card>
    );
  }


  const getBarColor = (direction: string) => {
    switch (direction) {
      case 'production':
        return FLUX_COLORS.production;
      case 'consumption':
        return FLUX_COLORS.consumption;
      default:
        return FLUX_COLORS.neutral;
    }
  };

  return (
    <div className="space-y-6">
      {bng3Crnt && (
        <Card className="p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              BNG3 CRNT Structural Analysis
            </span>
            <div className="flex flex-wrap gap-3 text-slate-600 dark:text-slate-300">
              <span>Deficiency δ = <strong>{bng3Crnt.deficiency}</strong></span>
              <span>Linkage classes: <strong>{bng3Crnt.numLinkageClasses}</strong></span>
              <span>Stoich rank: <strong>{bng3Crnt.stoichRank}</strong></span>
              <span>Conservation laws: <strong>{bng3Crnt.numConservationLaws}</strong></span>
              <span>Weakly reversible: <strong>{bng3Crnt.isWeaklyReversible ? 'Yes' : 'No'}</strong></span>
              <span>Zero-deficiency: <strong>{bng3Crnt.deficiencyZeroVerdict}</strong></span>
              {bng3IntegratedFlux && (
                <span>Integrated flux channels: <strong>{bng3IntegratedFlux.length}</strong></span>
              )}
            </div>
          </div>
        </Card>
      )}
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-100">
            Reaction Flux Analysis
          </h3>
          {exportDescriptor && <ResultsExportControl descriptor={exportDescriptor} className="px-3 py-1.5 text-xs" />}
        </div>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Analyze which reactions carry the largest time-integrated flux (∫ v(t) dt) from t = 0 up to the selected horizon. Equal flux values are ties.
        </p>

        <div className="flex flex-wrap gap-4 items-end">
          <div className="space-y-1">
            <label htmlFor="flux-time-point" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
              Time Point
            </label>
            <Select
              id="flux-time-point"
              value={selectedTimeIndex.toString()}
              onChange={(e) => setSelectedTimeIndex(parseInt(e.target.value, 10))}
              className="w-32"
            >
              {timePoints.map((tp) => (
                <option key={tp.index} value={tp.index}>
                  t = {typeof tp.time === 'number' ? tp.time.toFixed(2) : tp.time}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1">
            <label htmlFor="flux-focus-species" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
              Focus Species (optional)
            </label>
            <Select
              id="flux-focus-species"
              value={selectedSpecies ?? ''}
              onChange={(e) => setSelectedSpecies(e.target.value || null)}
              className="w-48"
            >
              <option value="">All reactions</option>
              {speciesNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1">
            <label htmlFor="flux-top-n" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
              Top N
            </label>
            <Select
              id="flux-top-n"
              value={topN.toString()}
              onChange={(e) => setTopN(e.target.value === 'all' ? 'all' : Number(e.target.value))}
              className="w-24"
            >
              <option value="5">5</option>
              <option value="10">10</option>
              <option value="20">20</option>
              <option value="all">All</option>
            </Select>
          </div>
        </div>
      </Card>

      {current?.error && <p role="alert">Flux analysis failed. {current.error}</p>}
      {!available && <p role="alert">Flux analysis requires the model source and a browser worker. Reload the model and run it again.</p>}
      {available && !current && <p role="status">Computing integrated fluxes…</p>}
      {chartData.length > 0 && (
        <Card className="space-y-4">
          <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-100">
            Top Integrated Reaction Fluxes over [0, {typeof results.data[selectedTimeIndex]?.time === 'number' ? results.data[selectedTimeIndex].time.toPrecision(4) : results.data[selectedTimeIndex]?.time}]
          </h3>

          {selectedSpecies && (
            <div className="flex items-center gap-4 text-sm">
              <span className="flex items-center gap-1">
                <span className="w-3 h-3 rounded-full" style={{ backgroundColor: FLUX_COLORS.production }}></span>
                Production
              </span>
              <span className="flex items-center gap-1">
                <span className="w-3 h-3 rounded-full" style={{ backgroundColor: FLUX_COLORS.consumption }}></span>
                Consumption
              </span>
              <span className="flex items-center gap-1">
                <span className="w-3 h-3 rounded-full" style={{ backgroundColor: FLUX_COLORS.neutral }}></span>
                Neutral/Catalytic
              </span>
            </div>
          )}

          <ResponsiveContainer width="100%" height={Math.max(300, chartData.length * 30)}>
            <BarChart
              data={chartData}
              layout="vertical"
              margin={{ top: 5, right: 20, left: 80, bottom: 5 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(128, 128, 128, 0.3)" horizontal={false} />
              <XAxis type="number" tickFormatter={(v) => v.toExponential(1)} />
              <YAxis type="category" dataKey="name" width={70} />
              <Tooltip
                formatter={(value) => (typeof value === 'number' ? value.toExponential(3) : String(value ?? ''))}
                labelFormatter={(label, payload) => {
                  if (payload && payload[0]) {
                    return payload[0].payload.tooltip;
                  }
                  return label;
                }}
              />
              <Legend />
              <Bar dataKey="flux" name="Flux">
                {chartData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={getBarColor(entry.direction)} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </Card>
      )}

      {topFluxes.length > 0 && (
        <Card className="space-y-4">
          <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-100">
            Flux Details
          </h3>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-700 dark:border-slate-700">
                  <th scope="col" className="text-left py-2 px-3 font-medium text-slate-700 dark:text-slate-300">Reaction</th>
                  <th scope="col" className="text-left py-2 px-3 font-medium text-slate-700 dark:text-slate-300">Reactants → Products</th>
                  <th scope="col" className="text-right py-2 px-3 font-medium text-slate-700 dark:text-slate-300">Rate Constant</th>
                  <th scope="col" className="text-right py-2 px-3 font-medium text-slate-700 dark:text-slate-300">Flux</th>
                </tr>
              </thead>
              <tbody>
                {topFluxes.map((f, i) => (
                  <tr
                    key={f.reactionName}
                    className={`border-b border-slate-100 dark:border-slate-800 ${i % 2 === 0 ? 'bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800/50' : ''}`}
                  >
                    <td className="py-2 px-3 font-mono text-slate-700 dark:text-slate-300">{f.reactionName}</td>
                    <td className="py-2 px-3 text-slate-600 dark:text-slate-400">
                      {f.reactants.join(' + ')} → {f.products.join(' + ')}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-600 dark:text-slate-400">
                      {f.rateConstant.toExponential(2)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono font-semibold" style={{ color: getBarColor(f.direction) }}>
                      {f.flux.toExponential(3)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
};
