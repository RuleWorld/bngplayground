import React, { Suspense, lazy, useState } from 'react';
import { BNGLModel, SimulationOptions, SimulationResults } from '../types';
import { ResultsChart } from './ResultsChart';
import type { InfluenceEdge, InfluenceGraphData } from '../services/visualization/influenceGraph';
import { bnglService } from '../services/bnglService';
import { evaluateExpressionText, getSeedParameters } from '../services/bngl/expressionEval';
import { isSafeObjectKey } from '../services/bngl/safeObjectKey';
import { ExpressionInputPanel, CustomExpression } from './ExpressionInputPanel';
import { Dropdown, DropdownItem } from './ui/Dropdown';
import { ChevronDownIcon } from './icons/ChevronDownIcon';
import { HelpSection } from './HelpSection';
import { ErrorBoundary } from './ui/ErrorBoundary';

const VisualizationPanelSecondaryTabs = lazy(() =>
  import('./VisualizationPanelSecondaryTabs').then((module) => ({ default: module.VisualizationPanelSecondaryTabs })),
);



interface VisualizationPanelProps {
  model: BNGLModel | null;
  results: SimulationResults | null;
  onSimulate: (options: SimulationOptions, modelOverride?: BNGLModel, modelSourceOverride?: string) => void;
  isSimulating: boolean;
  onCancelSimulation: () => void;
  simulationMethod?: 'ode' | 'ssa' | 'pla' | 'psa' | 'nf' | 'nfsim';
  activeTabIndex?: number;
  onActiveTabIndexChange?: (idx: number) => void;
  bnglCode?: string;
  modelSource?: string | null;
  simulationOptions?: SimulationOptions | null;
  modelId?: string | null;
  modelName?: string | null;
  onLoadModel?: (code: string, name: string, id: string) => void;
  onRestoreVersion?: (code: string) => void;
  onRequestPreparedNetwork?: () => Promise<void>;
  onRequestSpeciesData?: () => Promise<SimulationResults>;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
}

const TabButton: React.FC<{
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  id?: string;
  ariaControls?: string;
}> = ({ active, onClick, children, id, ariaControls }) => (
  <button
    role="tab"
    aria-selected={active}
    id={id}
    aria-controls={ariaControls}
    onClick={onClick}
    className={`whitespace-nowrap py-2 px-3 border-b-2 font-medium text-sm transition-colors ${active
      ? 'border-teal-700 text-teal-700 dark:text-teal-400 dark:border-teal-400'
      : 'border-transparent text-slate-600 hover:text-slate-800 dark:text-slate-300 hover:border-slate-300 dark:hover:text-slate-100 dark:hover:border-slate-600'
      }`}
  >
    {children}
  </button>
);


export const VisualizationPanel: React.FC<VisualizationPanelProps> = ({
  model,
  results,
  onSimulate,
  isSimulating,
  onCancelSimulation,
  simulationMethod,
  activeTabIndex,
  onActiveTabIndexChange,
  bnglCode,
  modelSource,
  simulationOptions,
  modelId,
  modelName,
  onLoadModel,
  onRestoreVersion,
  onRequestPreparedNetwork,
  onRequestSpeciesData,
  isExpanded = false,
  onToggleExpand,
}) => {
  const [visibleSpecies, setVisibleSpecies] = useState<Set<string>>(() =>
    model ? new Set(model.observables.map((o) => o.name)) : new Set()
  );
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(null);
  const [expressions, setExpressions] = useState<CustomExpression[]>([]);
  const reactionRules = React.useMemo(() => model?.reactionRules ?? [], [model?.reactionRules]);

  // Filter parameter names to only those used in seed species (as requested by user)
  const seedParameterNames = React.useMemo(() => {
    if (!bnglCode) return [];
    return getSeedParameters(bnglCode);
  }, [bnglCode]);

  const modelIdentity = `${modelId ?? ''}|${modelName ?? ''}|${model?.name ?? ''}`;
  const [prevModelSync, setPrevModelSync] = useState<{
    model: BNGLModel | null;
    identity: string;
    seedParamsKey: string;
  }>({
    model,
    identity: modelIdentity,
    seedParamsKey: seedParameterNames.join('\0'),
  });

  const currentSeedParamsKey = seedParameterNames.join('\0');
  if (
    prevModelSync.model !== model ||
    prevModelSync.identity !== modelIdentity ||
    prevModelSync.seedParamsKey !== currentSeedParamsKey
  ) {
    const identityChanged =
      prevModelSync.identity !== modelIdentity &&
      prevModelSync.identity !== '||' &&
      modelIdentity !== '||';
    setPrevModelSync({
      model,
      identity: modelIdentity,
      seedParamsKey: currentSeedParamsKey,
    });

    if (!model) {
      setVisibleSpecies(new Set());
      setSelectedRuleId(null);
      if (identityChanged) {
        setExpressions([]);
      }
    } else {
      let nextExpressions = identityChanged ? [] : expressions;
      if (nextExpressions.length > 0) {
        const testVarsMap = new Map<string, number>();
        testVarsMap.set('time', 1);
        for (const obs of model.observables) {
          if (isSafeObjectKey(obs.name)) testVarsMap.set(obs.name, 1);
        }
        for (const paramName of seedParameterNames) {
          if (isSafeObjectKey(paramName)) testVarsMap.set(paramName, 1);
        }
        for (const speciesName of results?.speciesHeaders ?? []) {
          if (isSafeObjectKey(speciesName)) testVarsMap.set(speciesName, 1);
        }
        nextExpressions = nextExpressions.filter((expr) => {
          if (expr.type === 'bngl') return true;
          return !Number.isNaN(evaluateExpressionText(expr.expression, testVarsMap, new Set()));
        });
      }
      if (nextExpressions !== expressions) {
        setExpressions(nextExpressions);
      }

      const nextVisible = new Set(model.observables.map((o) => o.name));
      for (const expr of nextExpressions) {
        nextVisible.add(expr.name);
      }
      setVisibleSpecies(nextVisible);

      if (reactionRules.length === 0) {
        setSelectedRuleId(null);
      } else if (selectedRuleId) {
        const hasRule = reactionRules.some((rule, index) => {
          const ruleId = rule.name ?? `rule_${index + 1}`;
          return ruleId === selectedRuleId;
        });
        if (!hasRule) {
          setSelectedRuleId(null);
        }
      }
    }
  }

  // Local active tab state if not controlled
  const [localActiveTab, setLocalActiveTab] = useState(0);
  const activeTab = activeTabIndex ?? localActiveTab;
  const setActiveTab = (idx: number) => {
    setLocalActiveTab(idx);
    onActiveTabIndexChange?.(idx);
  };

  const [networkViewMode, setNetworkViewMode] = useState<'regulatory' | 'rules' | 'contact' | 'influence' | 'analysis'>('contact');
  const auxiliaryRequestRef = React.useRef(new Set<string>());
  const [isLoadingAuxiliary, setIsLoadingAuxiliary] = useState(false);
  const [auxiliaryError, setAuxiliaryError] = useState<string | null>(null);

  // Wrapper to sync expression names with visibleSpecies for legend toggle
  const handleExpressionsChange = React.useCallback((newExpressions: CustomExpression[]) => {
    // Find newly added expressions and add them to visibleSpecies
    const newNames = newExpressions.map(e => e.name);
    const oldNames = expressions.map(e => e.name);

    setVisibleSpecies(prev => {
      const updated = new Set(prev);
      // Add new expression names
      newNames.forEach(name => {
        if (!oldNames.includes(name)) {
          updated.add(name);
        }
      });
      // Remove deleted expression names
      oldNames.forEach(name => {
        if (!newNames.includes(name)) {
          updated.delete(name);
        }
      });
      return updated;
    });

    setExpressions(newExpressions);
  }, [expressions]);

  // Tab definitions:
  // 0: Time Courses
  // 1: Network (Regulatory / Contact / Rules / Influence / Analysis)
  // Analysis Group:
  // 2: Parameter Scan
  // 3: Steady State
  // 4: Identifiability (FIM)
  // 5: Parameter Estimation
  // 6: Flux Analysis
  // 7: Verification
  // 8: What-If Compare
  // 9: Rule Cartoons
  // 10: Model Explorer
  // 11: Trajectory Explorer
  // 12: Jupyter Export

  // Map activeTab to a group for UI highlighting
  const isAnalysisTab = (activeTab >= 2 && activeTab <= 9) || activeTab >= 11;

  const [localInfluenceGraphState, setLocalInfluenceGraphState] = useState<{
    key: string;
    data: InfluenceGraphData;
  } | null>(null);

  const localInfluenceKey =
    activeTab === 1 && networkViewMode === 'influence' && model && reactionRules.length > 0
      ? `${modelIdentity}:${reactionRules.length}`
      : null;

  React.useEffect(() => {
    if (!localInfluenceKey) return;
    let cancelled = false;
    void Promise.all([
      import('../services/visualization/buildRuleOverlays'),
      import('../services/visualization/computeInfluence'),
    ])
      .then(([{ buildRuleOverlays }, { computeInfluenceGraph }]) => {
        if (cancelled) return;
        const overlays = buildRuleOverlays(reactionRules);
        setLocalInfluenceGraphState({
          key: localInfluenceKey,
          data: computeInfluenceGraph(overlays, reactionRules),
        });
      })
      .catch(() => {
        if (!cancelled) setLocalInfluenceGraphState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [localInfluenceKey, reactionRules]);

  const localInfluenceGraphData: InfluenceGraphData =
    localInfluenceKey && localInfluenceGraphState?.key === localInfluenceKey
      ? localInfluenceGraphState.data
      : { nodes: [], edges: [] };

  const influenceRequestKey =
    activeTab === 1 && networkViewMode === 'influence' && model && bnglCode
      ? `${modelIdentity}:${bnglCode.length}:${reactionRules.length}`
      : null;
  const [bng3InfluenceGraphState, setBng3InfluenceGraphState] = useState<{
    key: string;
    data: InfluenceGraphData;
  } | null>(null);

  React.useEffect(() => {
    if (
      !influenceRequestKey ||
      !bnglCode ||
      typeof Worker === 'undefined' ||
      typeof bnglService?.exportText !== 'function'
    ) {
      return;
    }
    let cancelled = false;
    void bnglService
      .exportText('rinf', { outputFormat: 'json', description: 'BNG3 Rule Influence Graph' }, bnglCode)
      .then(({ text }) => {
        if (cancelled || !text.trim()) return;
        const raw = JSON.parse(text) as {
          nodes?: Array<{ id: number; label?: string }>;
          edges?: Array<{ sourceRule?: number; targetRule?: number; source?: number; target?: number; mediatingSpecies?: string }>;
        };
        if (!Array.isArray(raw?.nodes) || !Array.isArray(raw?.edges)) return;
        const nodes = raw.nodes.map((n, idx) => {
          const ruleIndex = Number(n.id ?? idx);
          const rule = reactionRules[ruleIndex];
          const expr = rule
            ? `${(rule.reactants ?? []).join(' + ') || '0'} -> ${(rule.products ?? []).join(' + ') || '0'}`
            : String(n.label ?? `Rule_${ruleIndex + 1}`);
          return {
            ruleIndex,
            ruleName: String(n.label ?? rule?.name ?? `Rule_${ruleIndex + 1}`),
            ruleExpression: expr,
          };
        });
        const grouped = new Map<string, InfluenceEdge>();
        for (const e of raw.edges) {
          const sourceRuleIndex = Number(e.sourceRule ?? e.source ?? 0);
          const targetRuleIndex = Number(e.targetRule ?? e.target ?? 0);
          const key = `${sourceRuleIndex}->${targetRuleIndex}`;
          const reason = e.mediatingSpecies ? `Mediating species: ${e.mediatingSpecies}` : 'Rule influence';
          const existing = grouped.get(key);
          if (existing) {
            if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
          } else {
            grouped.set(key, {
              sourceRuleIndex,
              targetRuleIndex,
              activation: 1,
              inhibition: -1,
              reasons: [reason],
            });
          }
        }
        setBng3InfluenceGraphState({
          key: influenceRequestKey,
          data: { nodes, edges: Array.from(grouped.values()) },
        });
      })
      .catch(() => {
        if (!cancelled) setBng3InfluenceGraphState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [influenceRequestKey, bnglCode, reactionRules]);

  const influenceGraphData =
    influenceRequestKey && bng3InfluenceGraphState?.key === influenceRequestKey
      ? bng3InfluenceGraphState.data
      : localInfluenceGraphData;

  React.useEffect(() => {
    if (!results) return;
    const needsNetwork = (activeTab === 6 || activeTab === 19) && !results.expandedReactions && (model?.reactionRules?.length ?? 0) > 0;
    const needsSpecies = activeTab === 6 && !results.speciesData;
    const requestKey = `tab:${activeTab}`;
    if ((!needsNetwork && !needsSpecies) || auxiliaryRequestRef.current.has(requestKey)) return;
    auxiliaryRequestRef.current.add(requestKey);
    setIsLoadingAuxiliary(true);
    setAuxiliaryError(null);
    void (async () => {
      try {
        if (needsNetwork) await onRequestPreparedNetwork?.();
        if (needsSpecies) await onRequestSpeciesData?.();
      } catch (cause) {
        setAuxiliaryError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        auxiliaryRequestRef.current.delete(requestKey);
        setIsLoadingAuxiliary(false);
      }
    })();
  }, [activeTab, model, results, onRequestPreparedNetwork, onRequestSpeciesData]);

  return (
    <div role="region" aria-label="Visualization panel" className="flex h-full min-h-0 flex-col gap-0 border rounded-lg border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm relative">
      {/* Header / Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 px-2 bg-slate-50 dark:bg-slate-900/50 border-b border-slate-200 dark:border-slate-700 shrink-0 rounded-t-lg min-w-0">
        <nav className="flex flex-wrap items-center space-x-1 min-w-0" aria-label="Visualization views">
          <div className="flex flex-wrap items-center space-x-1 min-w-0" role="tablist" aria-label="Tabs">
            <TabButton active={activeTab === 0} onClick={() => setActiveTab(0)} id="viz-tab-0" ariaControls="viz-tabpanel-0">
              📈 Time Courses
            </TabButton>

            <TabButton active={activeTab === 1} onClick={() => setActiveTab(1)} id="viz-tab-1" ariaControls="viz-tabpanel-1">
              🔗 Network
            </TabButton>
          </div>

          {/* Analysis Dropdown (sibling outside role="tablist" to satisfy ARIA required-children) */}
          <div className="relative flex items-center">
            <Dropdown
              trigger={
                <button aria-label="Analysis options" aria-haspopup="menu" className={`flex items-center gap-1 py-2 px-3 border-b-2 font-medium text-sm transition-colors ${isAnalysisTab || activeTab === 10
                  ? 'border-teal-700 text-teal-700 dark:text-teal-400 dark:border-teal-400'
                  : 'border-transparent text-slate-600 dark:text-slate-300 hover:text-slate-800 hover:border-slate-300 dark:hover:text-slate-100 dark:hover:border-slate-600'
                  }`}>
                  📊 Analysis
                  <ChevronDownIcon className="w-3 h-3" />
                </button>
              }
            >
              <div className="grid grid-cols-2 gap-x-2" style={{ width: '28rem' }}>
                {/* Left column */}
                <div>
                  <div className="px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Parameter Analysis</div>
                  <DropdownItem onClick={() => setActiveTab(2)}>🔍 Parameter Scan</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(4)}>🎯 Local Sensitivity</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(14)}>📊 Global Sensitivity (Sobol)</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(5)}>🧬 Parameter Estimation (VI)</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(16)}>🎲 ABC-SMC (Inference)</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(15)}>📈 Profile Likelihood</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(3)}>⚖️ Steady State</DropdownItem>
                  <div className="border-t border-slate-100 dark:border-slate-700 my-1" />
                  <div className="px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Advanced</div>
                  <DropdownItem onClick={() => setActiveTab(18)}>🔀 Bifurcation Analysis</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(19)}>🎵 Temporal Info Theory</DropdownItem>
                </div>
                {/* Right column */}
                <div>
                  <div className="px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Model Analysis</div>
                  <DropdownItem onClick={() => setActiveTab(11)}>☄️ Trajectory Explorer</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(6)}>🌊 Flux Analysis</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(9)}>🎨 Rule Cartoons</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(8)}>🤔 What-If Compare</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(7)}>✅ Verification</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(10)}>🌎 Model Explorer</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(12)}>📓 Jupyter Export</DropdownItem>
                  <div className="border-t border-slate-100 dark:border-slate-700 my-1" />
                  <div className="px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Experimental</div>
                  <DropdownItem onClick={() => setActiveTab(20)}>📜 Version History</DropdownItem>
                  <DropdownItem onClick={() => setActiveTab(22)}>💊 PK/PD Framework</DropdownItem>
                </div>
              </div>

            </Dropdown>
          </div>

        </nav>

        <div className="flex flex-wrap items-center gap-1.5 ml-auto my-1 min-w-0">
          {/* Network View Toggle - only visible on Network tab */}
          {activeTab === 1 && (
            <div role="group" aria-label="Network View Mode" className="flex flex-wrap items-center gap-0.5 bg-white dark:bg-slate-800 rounded-md border border-slate-200 dark:border-slate-700 p-0.5 max-w-full min-w-0">
            <button
              onClick={() => setNetworkViewMode('contact')}
              aria-pressed={networkViewMode === 'contact'}
              aria-label="Switch to Contact Map view"
              className={`px-2 py-0.5 text-xs font-medium rounded whitespace-nowrap shrink-0 ${networkViewMode === 'contact'
                ? 'bg-slate-100 dark:bg-slate-800/50 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-700 dark:hover:text-slate-100'
                }`}
            >
              Contact Map
            </button>

            <button
              onClick={() => setNetworkViewMode('regulatory')}
              aria-pressed={networkViewMode === 'regulatory'}
              aria-label="Switch to Regulatory view"
              className={`px-2 py-0.5 text-xs font-medium rounded whitespace-nowrap shrink-0 ${networkViewMode === 'regulatory'
                  ? 'bg-slate-100 dark:bg-slate-800/50 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-700 dark:hover:text-slate-100'
                }`}
            >
              Regulatory
            </button>

            <button
              onClick={() => setNetworkViewMode('rules')}
              aria-pressed={networkViewMode === 'rules'}
              aria-label="Switch to Rules view"
              className={`px-2 py-0.5 text-xs font-medium rounded whitespace-nowrap shrink-0 ${networkViewMode === 'rules'
                ? 'bg-slate-100 dark:bg-slate-800/50 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-700 dark:hover:text-slate-100'
                }`}
            >
              Rules
            </button>

            <button
              onClick={() => setNetworkViewMode('influence')}
              aria-pressed={networkViewMode === 'influence'}
              aria-label="Switch to Influence view"
              className={`px-2 py-0.5 text-xs font-medium rounded whitespace-nowrap shrink-0 ${networkViewMode === 'influence'
                ? 'bg-slate-100 dark:bg-slate-800/50 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-700 dark:hover:text-slate-100'
                }`}
            >
              Influence
            </button>
            <button
              onClick={() => setNetworkViewMode('analysis')}
              aria-pressed={networkViewMode === 'analysis'}
              aria-label="Switch to Analysis view"
              className={`px-2 py-0.5 text-xs font-medium rounded whitespace-nowrap shrink-0 ${networkViewMode === 'analysis'
                ? 'bg-slate-100 dark:bg-slate-800/50 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-500 dark:text-slate-300 hover:text-slate-700 dark:hover:text-slate-100'
                }`}
            >
              Analysis
            </button>
          </div>
          )}

          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-pressed={isExpanded}
              title={isExpanded ? 'Restore split view' : 'Expand visualization panel (collapse editor)'}
              aria-label={isExpanded ? 'Restore split view' : 'Expand visualization panel'}
              className={`rounded border px-2 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                isExpanded
                  ? 'border-teal-500/60 bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
              }`}
            >
              {isExpanded ? 'Split' : 'Expand'}
            </button>
          )}
        </div>
      </div>


      {/* Content Panels */}
      <div className="flex-1 min-h-0 flex flex-col p-4 overflow-hidden">
        {isLoadingAuxiliary && (
          <div className="mb-2 text-xs text-slate-500 dark:text-slate-300" role="status">Loading requested simulation data…</div>
        )}
        {auxiliaryError && <div className="mb-2 text-xs text-red-600 dark:text-red-400" role="alert">{auxiliaryError}</div>}
        <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-slate-500 dark:text-slate-300">Loading analysis…</div>}>
        {activeTab === 0 && (
          <div role="tabpanel" id="viz-tabpanel-0" aria-labelledby="viz-tab-0" aria-label="Time courses" className="flex-1 min-h-0 flex flex-col overflow-y-auto pb-2">
            <HelpSection
              title="Time Courses"
              description="Visualize how your model's observables (species or groups of species) evolve over simulated time. This is the primary way to observe the dynamic behavior of your biological system."
              features={[
                "Real-time plotting of observables",
                "Custom mathematical expressions",
                "Toggle visibility of specific trajectories",
                "Export data as CSV or JSON"
              ]}
              plotDescription="The chart shows concentration (or molecular count) on the Y-axis vs. simulated time on the X-axis. Higher peaks represent higher abundance of that molecule at that specific time."
            />
            <ErrorBoundary label="tab:time-courses">
              <div className="min-h-0 shrink-0">
                <ResultsChart
                  results={results}
                  model={model}
                  isNFsim={simulationMethod === 'nf'}
                  // PLA outputs stochastic count-style trajectories, so render with SSA chart semantics.
                  isSSA={simulationMethod === 'ssa' || simulationMethod === 'pla'}
                  visibleSpecies={visibleSpecies}
                  onVisibleSpeciesChange={setVisibleSpecies}
                  expressions={expressions}
                  modelSource={modelSource}
                  simulationOptions={simulationOptions}
                  onRequestSpeciesData={onRequestSpeciesData}
                />
              </div>
              <div className="mt-4 shrink-0">
                <ExpressionInputPanel
                  expressions={expressions}
                  onExpressionsChange={handleExpressionsChange}
                  observableNames={model?.observables?.map((o) => o.name) ?? []}
                  parameterNames={seedParameterNames}
                  speciesNames={results?.speciesHeaders ?? []}
                  hasSpeciesData={!!results?.speciesData && results.speciesData.length > 0}
                  onRequestSpeciesData={onRequestSpeciesData ? async () => { await onRequestSpeciesData(); } : undefined}
                />
              </div>
            </ErrorBoundary>
          </div>
        )}

        {activeTab !== 0 && (
          <VisualizationPanelSecondaryTabs
            activeTab={activeTab}
            networkViewMode={networkViewMode}
            setActiveTab={setActiveTab}
            setNetworkViewMode={setNetworkViewMode}
            model={model}
            results={results}
            onSimulate={onSimulate}
            isSimulating={isSimulating}
            onCancelSimulation={onCancelSimulation}
            simulationMethod={simulationMethod}
            bnglCode={bnglCode}
            modelSource={modelSource}
            simulationOptions={simulationOptions}
            modelId={modelId}
            modelName={modelName}
            onLoadModel={onLoadModel}
            onRestoreVersion={onRestoreVersion}
            selectedRuleId={selectedRuleId}
            setSelectedRuleId={setSelectedRuleId}
            influenceGraphData={influenceGraphData}
          />
        )}

        </Suspense>
      </div>
    </div>
  );
};
