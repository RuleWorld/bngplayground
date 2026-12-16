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
  rate: number;
  rateConstant: number;
  reactants: string[];
  products: string[];
  flux: number;
  direction: 'production' | 'consumption' | 'neutral';
}

/**
 * Compute reaction fluxes based on the model's reactions and simulation results.
 * Flux is computed as rate constant * product of reactant concentrations at a given time point.
 */
function computeFluxes(
  results: SimulationResults,
  timePointIndex: number,
  selectedSpecies: string | null
): FluxData[] {
  // Use speciesData for actual species concentrations, not observable data
  const speciesDataPoint = results.speciesData?.[timePointIndex] || results.data[timePointIndex];
  if (!speciesDataPoint) return [];

  // Use expandedReactions from simulation results (generated during network expansion)
  const reactions = results.expandedReactions || [];
  if (reactions.length === 0) return [];

  const fluxes: FluxData[] = [];

  reactions.forEach((reaction, index) => {
    const reactionName = `R${index + 1}`;
    const rateConstant = reaction.rateConstant ?? 1;

    // Compute the flux as rate_constant * product of reactant concentrations
    let flux = rateConstant;
    const reactantConcentrations: number[] = [];

    reaction.reactants.forEach((reactant) => {
      // Find the species concentration from the data point
      const concentration = speciesDataPoint[reactant] ?? 0;
      const numericConc = typeof concentration === 'number' ? concentration : 0;
      reactantConcentrations.push(numericConc);
      flux *= numericConc;
    });

    // Determine direction relative to selected species
    let direction: 'production' | 'consumption' | 'neutral' = 'neutral';
    if (selectedSpecies) {
      const isReactant = reaction.reactants.some((r) => r.includes(selectedSpecies));
      const isProduct = reaction.products.some((p) => p.includes(selectedSpecies));
      if (isReactant && !isProduct) {
        direction = 'consumption';
      } else if (isProduct && !isReactant) {
        direction = 'production';
      } else if (isReactant && isProduct) {
        direction = 'neutral'; // catalytic
      }
    }

    fluxes.push({
      reactionName,
      rate: typeof reaction.rate === 'number' ? reaction.rate : parseFloat(String(reaction.rate)) || 0,
      rateConstant,
      reactants: reaction.reactants,
      products: reaction.products,
      flux,
      direction,
    });
  });

  // Sort by absolute flux value (descending)
  fluxes.sort((a, b) => Math.abs(b.flux) - Math.abs(a.flux));

  return fluxes;
}

export const FluxAnalysisTab: React.FC<FluxAnalysisTabProps> = ({ model, results, modelSource }) => {
  const [selectedTimeIndex, setSelectedTimeIndex] = useState(() => Math.max(0, (results?.data.length ?? 1) - 1));
  const [selectedSpecies, setSelectedSpecies] = useState<string | null>(null);
  const [topN, setTopN] = useState(10);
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
  const [bng3IntegratedFlux, setBng3IntegratedFlux] = useState<number[] | null>(null);

  useEffect(() => {
    const source = modelSource || (model ? getRegisteredModelSource(model) : undefined);
    if (!model || !source || typeof Worker === 'undefined' || typeof bnglService?.analyze !== 'function') {
      setBng3Crnt(null);
      setBng3IntegratedFlux(null);
      return;
    }
    let cancelled = false;
    void Promise.all([
      bnglService.analyze('crnt', { bnglSource: source }),
      bnglService.analyze('flux', { bnglSource: source }),
    ]).then(([crntRes, fluxRes]) => {
      if (cancelled) return;
      setBng3Crnt(crntRes.result as unknown as typeof bng3Crnt);
      const fluxes = (fluxRes.result as { integratedReactionFlux?: number[] })?.integratedReactionFlux;
      setBng3IntegratedFlux(Array.isArray(fluxes) ? fluxes : null);
    }).catch(() => {
      if (!cancelled) {
        setBng3Crnt(null);
        setBng3IntegratedFlux(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [model, modelSource]);

  useEffect(() => {
    setSelectedTimeIndex(Math.max(0, (results?.data.length ?? 1) - 1));
  }, [results]);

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

  const fluxData = useMemo(() => {
    if (!results || !results.data) return [];
    const lastIndex = results.data.length - 1;
    const timeIndex = selectedTimeIndex > lastIndex ? lastIndex : selectedTimeIndex;
    return computeFluxes(results, timeIndex, selectedSpecies);
  }, [results, selectedTimeIndex, selectedSpecies]);

  const topFluxes = useMemo(() => {
    return fluxData.slice(0, topN);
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
      resultLabel: 'Reaction flux values',
      resultDescription: 'Computed reaction rates and directional fluxes at the selected simulation time.',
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
  }, [fluxData, modelSource, results, selectedSpecies, selectedTimeIndex, topFluxes, topN]);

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
          Analyze which reactions contribute most to species dynamics at the selected time point. The initial view uses the last simulated time point; equal flux values are ties. Flux = rate constant × reactant concentrations.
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
              onChange={(e) => setTopN(parseInt(e.target.value, 10))}
              className="w-24"
            >
              <option value="5">5</option>
              <option value="10">10</option>
              <option value="20">20</option>
              <option value="50">All</option>
            </Select>
          </div>
        </div>
      </Card>

      {chartData.length > 0 && (
        <Card className="space-y-4">
          <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-100">
            Top Reaction Fluxes at t = {typeof results.data[selectedTimeIndex]?.time === 'number' ? results.data[selectedTimeIndex].time.toPrecision(4) : results.data[selectedTimeIndex]?.time}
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
