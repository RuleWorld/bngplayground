import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { BNGLModel, SimulationOptions, SimulationResults } from '../../types';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { InfoIcon } from '../icons/InfoIcon';
import type { ModelVersion, SemanticDiff, VersionDAG } from '../../services/historical';
import {
  bisectBehavior,
  computeSemanticDiff,
} from '../../services/historical';
import { bnglService } from '../../services/bnglService';
import {
  clearModelVersionDAG,
  getVersionHistoryKey,
  loadModelVersionDAG,
  recordModelSnapshot,
  subscribeVersionHistory,
} from '../../services/versionHistoryStore';

interface VersionHistoryTabProps {
  model: BNGLModel | null;
  bnglCode: string;
  onCodeChange: (code: string) => void;
  results: SimulationResults | null;
  onSimulate: (options: SimulationOptions) => void;
  isSimulating: boolean;
  modelId?: string | null;
  modelName?: string | null;
}

export const VersionHistoryTab: React.FC<VersionHistoryTabProps> = ({
  model, bnglCode, onCodeChange, modelId, modelName,
}) => {
  const modelKey = useMemo(
    () => getVersionHistoryKey(modelName ?? model?.name, modelId),
    [modelName, model?.name, modelId]
  );

  const [dag, setDag] = useState<VersionDAG | null>(() => loadModelVersionDAG(modelKey));
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(
    () => loadModelVersionDAG(modelKey)?.headId ?? null
  );
  const [compareVersionId, setCompareVersionId] = useState<string | null>(null);
  const [versionLabel, setVersionLabel] = useState<string>('');
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [bisectionObservable, setBisectionObservable] = useState<string>('');
  const [bisectionThreshold, setBisectionThreshold] = useState<number>(0);
  const [bisectionResult, setBisectionResult] = useState<any>(null);
  const [isBisecting, setIsBisecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prevModelKey, setPrevModelKey] = useState<string>(modelKey);
  const bnglCodeRef = useRef<string>(bnglCode);

  useEffect(() => {
    bnglCodeRef.current = bnglCode;
  }, [bnglCode]);

  if (modelKey !== prevModelKey) {
    setPrevModelKey(modelKey);
    const existing = loadModelVersionDAG(modelKey);
    setDag(existing);
    setSelectedVersionId(existing?.headId ?? null);
    setCompareVersionId(null);
    setBisectionResult(null);
    setSaveNotice(null);
  }

  // Subscribe to persisted history updates and seed an initial snapshot if none exists yet
  useEffect(() => {
    const unsubscribe = subscribeVersionHistory(modelKey, (updatedDag) => {
      setDag(updatedDag);
      setSelectedVersionId((prev) => {
        if (!updatedDag) return null;
        if (prev && updatedDag.versions.has(prev)) return prev;
        return updatedDag.headId;
      });
    });

    const initialCode = bnglCodeRef.current;
    if (!loadModelVersionDAG(modelKey) && initialCode.trim().length > 0) {
      try {
        recordModelSnapshot(modelKey, initialCode, 'Initial model');
      } catch {
        // Ignore storage write errors on initial snapshot
      }
    }

    return unsubscribe;
  }, [modelKey]);

  const selectedVersion = useMemo<ModelVersion | null>(() => {
    if (!dag) return null;
    if (selectedVersionId && dag.versions.has(selectedVersionId)) {
      return dag.versions.get(selectedVersionId) ?? null;
    }
    return dag.versions.get(dag.headId) ?? null;
  }, [dag, selectedVersionId]);

  const compareVersion = useMemo<ModelVersion | null>(() => {
    if (!dag || !compareVersionId) return null;
    return dag.versions.get(compareVersionId) ?? null;
  }, [dag, compareVersionId]);

  const headVersion = useMemo<ModelVersion | null>(() => {
    if (!dag) return null;
    return dag.versions.get(dag.headId) ?? null;
  }, [dag]);

  const hasUnsavedChanges = useMemo(() => {
    if (!bnglCode.trim()) return false;
    if (!headVersion) return true;
    return headVersion.code.replace(/\r\n/g, '\n').trim() !== bnglCode.replace(/\r\n/g, '\n').trim();
  }, [bnglCode, headVersion]);

  // Save current code as a new persisted version
  const saveVersion = useCallback(() => {
    if (!bnglCode.trim()) return;
    try {
      const label = versionLabel.trim() || undefined;
      const result = recordModelSnapshot(modelKey, bnglCode, label, { force: Boolean(label) });
      setDag(result.dag);
      setSelectedVersionId(result.head.id);
      setVersionLabel('');
      setError(null);
      setSaveNotice(
        result.added
          ? `Saved "${result.head.label || 'Snapshot'}"`
          : 'No code changes since HEAD — enter a custom label to force a checkpoint.'
      );
    } catch (err: any) {
      setError(err.message || 'Failed to save version');
    }
  }, [modelKey, bnglCode, versionLabel]);

  const handleClearHistory = useCallback(() => {
    if (!dag) return;
    if (typeof window !== 'undefined' && !window.confirm('Clear saved version history for this model?')) {
      return;
    }
    clearModelVersionDAG(modelKey);
    setDag(null);
    setSelectedVersionId(null);
    setCompareVersionId(null);
    setBisectionResult(null);
    setSaveNotice('Version history cleared.');
  }, [dag, modelKey]);

  // Get history newest-first
  const history = useMemo(() => {
    if (!dag) return [];
    try {
      const versions: ModelVersion[] = [];
      let currentId: string | undefined = dag.headId;
      const visited = new Set<string>();
      while (currentId && !visited.has(currentId)) {
        visited.add(currentId);
        const version = dag.versions.get(currentId);
        if (!version) break;
        versions.push(version);
        currentId = version.parentIds.length > 0 ? version.parentIds[0] : undefined;
      }
      return versions;
    } catch {
      return [];
    }
  }, [dag]);

  // Active semantic diff: compares against chosen baseline if set, otherwise parent diff
  const displayedDiff = useMemo<SemanticDiff | undefined>(() => {
    if (!selectedVersion) return undefined;
    if (compareVersion && compareVersion.id !== selectedVersion.id) {
      return computeSemanticDiff(compareVersion.code, selectedVersion.code);
    }
    return selectedVersion.diff;
  }, [selectedVersion, compareVersion]);

  // Load a version's code into the editor
  const loadVersion = useCallback((version: ModelVersion) => {
    onCodeChange(version.code);
    setSaveNotice(`Loaded "${version.label || version.id.slice(0, 8)}" into editor.`);
  }, [onCodeChange]);

  // Run behavioral bisection
  const handleBisect = useCallback(async () => {
    if (!dag || !bisectionObservable) return;
    setIsBisecting(true);
    setBisectionResult(null);
    setError(null);

    try {
      const tEnd = model?.simulationOptions?.t_end || 100;
      const property = {
        type: 'observable_value' as const,
        observableName: bisectionObservable,
        timePoint: tEnd,
        predicate: 'above' as const,
        threshold: bisectionThreshold,
      };
      const simulatorFn = async (code: string) => {
        const parsedModel = await bnglService.parse(code, { description: 'Version bisection parse' });
        return await bnglService.simulate(
          parsedModel,
          { method: 'ode', t_end: tEnd, n_steps: 200 },
          { description: 'Version bisection simulate' },
        );
      };
      const result = await bisectBehavior(dag, property, simulatorFn);
      setBisectionResult(result);
    } catch (err: any) {
      setError(err.message || 'Bisection failed');
    } finally {
      setIsBisecting(false);
    }
  }, [dag, bisectionObservable, bisectionThreshold, model]);

  const formatTime = (ts: number) => {
    const d = new Date(ts);
    return d.toLocaleTimeString();
  };

  if (!model && !dag) {
    return (
      <div className="text-slate-500 dark:text-slate-400 p-4">
        Parse a model to use version tracking.
      </div>
    );
  }

  return (
    <div className="space-y-4 h-full flex flex-col overflow-auto p-2">
      <div className="p-3 rounded-md bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-200 flex items-start gap-3 shrink-0">
        <InfoIcon className="w-5 h-5 mt-0.5 flex-shrink-0" />
        <p className="text-sm">
          <b>Model Version History:</b> Edits are automatically saved to browser storage on Parse and Run,
          or manually with custom labels. Compare any two versions with semantic diffs or bisect behavioral changes.
        </p>
      </div>

      {/* Controls */}
      <Card className="p-4 shrink-0">
        <div className="flex flex-wrap gap-2 items-center">
          <input
            type="text"
            value={versionLabel}
            onChange={(e) => setVersionLabel(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') saveVersion(); }}
            placeholder="Snapshot label (optional)"
            aria-label="Snapshot label"
            className="flex-1 min-w-[160px] px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100"
          />
          <Button onClick={saveVersion} disabled={!hasUnsavedChanges && !versionLabel.trim()}>
            {dag ? 'Save Version' : 'Start Tracking'}
          </Button>
          {history.length > 0 && (
            <Button variant="secondary" onClick={handleClearHistory}>
              Clear
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 mt-2 text-xs text-slate-500 dark:text-slate-400">
          <span>
            {history.length > 0
              ? `${history.length} version${history.length !== 1 ? 's' : ''} saved locally${hasUnsavedChanges ? ' · Unsaved edits in editor' : ' · Up to date with HEAD'}`
              : 'No versions yet'}
          </span>
          {saveNotice && (
            <span className="text-primary dark:text-primary-400 font-medium">{saveNotice}</span>
          )}
        </div>
      </Card>

      {error && (
        <div className="p-3 rounded-md bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm" role="alert">
          {error}
        </div>
      )}

      <div className="flex flex-col md:flex-row gap-4 flex-1 min-h-0">
        {/* Timeline (left panel) */}
        <Card className="w-full md:w-64 p-3 overflow-auto shrink-0 max-h-64 md:max-h-none">
          <h3 className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2 uppercase tracking-wide">
            Version Timeline
          </h3>
          {history.length === 0 ? (
            <p className="text-xs text-slate-600 dark:text-slate-300">No versions yet. Click "Start Tracking" to begin.</p>
          ) : (
            <div className="space-y-1">
              {history.map((version, idx) => {
                const isHead = version.id === dag?.headId;
                const isSelected = selectedVersion?.id === version.id;
                const isCompare = compareVersionId === version.id;
                const nChanges = version.diff?.changes?.length ?? 0;
                const hasStructural = version.diff?.changes?.some(c => c.section === 'rules' || c.section === 'molecule_types') ?? false;
                const hasParametric = version.diff?.changes?.some(c => c.section === 'parameters') ?? false;
                const changeColor = hasStructural
                  ? 'bg-blue-500' : hasParametric
                  ? 'bg-orange-500' : 'bg-slate-400';

                return (
                  <button
                    key={version.id}
                    onClick={() => setSelectedVersionId(version.id)}
                    className={`w-full text-left p-2 rounded-md text-xs transition-colors ${
                      isSelected
                        ? 'bg-blue-100 dark:bg-blue-900/40 border border-blue-300 dark:border-blue-700'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <div className={`w-2.5 h-2.5 rounded-full ${changeColor} shrink-0`}
                        style={{ transform: `scale(${Math.min(1.5, 0.8 + nChanges * 0.15)})` }}
                      />
                      <div className="flex-1 min-w-0">
                        <div className="font-medium truncate">
                          {version.label || `Version ${history.length - idx}`}
                          {isHead && <span className="ml-1 text-blue-700 dark:text-blue-300">(HEAD)</span>}
                          {isCompare && <span className="ml-1 text-amber-800 dark:text-amber-300">(Base)</span>}
                        </div>
                        <div className="text-slate-600 dark:text-slate-300 truncate">
                          {formatTime(version.timestamp)} · {nChanges} change{nChanges !== 1 ? 's' : ''}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        {/* Detail panel (center) */}
        <div className="flex-1 space-y-4 overflow-auto min-w-0">
          {selectedVersion ? (
            <>
              <Card className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {selectedVersion.label || `Version ${selectedVersion.id.slice(0, 8)}`}
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={() => loadVersion(selectedVersion)}>
                      Load This Version
                    </Button>
                    <Button variant="secondary"
                      onClick={() => setCompareVersionId(compareVersionId === selectedVersion.id ? null : selectedVersion.id)}>
                      {compareVersionId === selectedVersion.id ? 'Clear Compare' : 'Compare From Here'}
                    </Button>
                  </div>
                </div>

                {compareVersion && (
                  <div className="flex items-center justify-between gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 px-2.5 py-1.5 rounded mb-3">
                    <span>
                      {compareVersion.id === selectedVersion.id
                        ? `Baseline set to "${compareVersion.label || compareVersion.id.slice(0, 8)}" — select another version in the timeline to diff against it.`
                        : `Comparing "${compareVersion.label || compareVersion.id.slice(0, 8)}" → "${selectedVersion.label || selectedVersion.id.slice(0, 8)}"`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setCompareVersionId(null)}
                      className="underline shrink-0"
                    >
                      Reset
                    </button>
                  </div>
                )}

                {/* Semantic Diff */}
                <div className="space-y-2">
                  {displayedDiff && displayedDiff.changes.length > 0 ? (
                    <>
                      {displayedDiff.summary && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 italic">
                          {displayedDiff.summary}
                        </p>
                      )}
                      {displayedDiff.changes.filter(c => c.type === 'added').length > 0 && (
                        <div>
                          <h4 className="text-xs font-semibold text-green-700 dark:text-green-400 mb-1">
                            Added ({displayedDiff.changes.filter(c => c.type === 'added').length})
                          </h4>
                          {displayedDiff.changes.filter(c => c.type === 'added').map((c, i) => (
                            <div key={i} className="text-xs p-1.5 bg-green-50 dark:bg-green-900/20 rounded mb-1 font-mono break-all">
                              <span className="text-green-700 dark:text-green-300">+ [{c.section}] {c.name}</span>
                              {c.newValue && (
                                <div className="text-green-600 dark:text-green-400 font-sans mt-0.5">{c.newValue}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {displayedDiff.changes.filter(c => c.type === 'removed').length > 0 && (
                        <div>
                          <h4 className="text-xs font-semibold text-red-700 dark:text-red-400 mb-1">
                            Removed ({displayedDiff.changes.filter(c => c.type === 'removed').length})
                          </h4>
                          {displayedDiff.changes.filter(c => c.type === 'removed').map((c, i) => (
                            <div key={i} className="text-xs p-1.5 bg-red-50 dark:bg-red-900/20 rounded mb-1 font-mono break-all">
                              <span className="text-red-700 dark:text-red-300">- [{c.section}] {c.name}</span>
                              {c.oldValue && (
                                <div className="text-red-600 dark:text-red-400 font-sans mt-0.5">{c.oldValue}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {displayedDiff.changes.filter(c => c.type === 'modified').length > 0 && (
                        <div>
                          <h4 className="text-xs font-semibold text-amber-700 dark:text-amber-400 mb-1">
                            Modified ({displayedDiff.changes.filter(c => c.type === 'modified').length})
                          </h4>
                          {displayedDiff.changes.filter(c => c.type === 'modified').map((c, i) => (
                            <div key={i} className="text-xs p-1.5 bg-amber-50 dark:bg-amber-900/20 rounded mb-1 font-mono break-all">
                              {c.oldValue && <div className="text-red-600 dark:text-red-400">- {c.oldValue}</div>}
                              {c.newValue && <div className="text-green-600 dark:text-green-400">+ {c.newValue}</div>}
                              {c.detail && (
                                <div className="text-amber-600 dark:text-amber-400 font-sans mt-0.5">{c.detail}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      {compareVersion && compareVersion.id !== selectedVersion.id
                        ? 'No semantic differences between these two versions.'
                        : selectedVersion.parentIds.length > 0
                          ? 'No semantic changes since the previous version.'
                          : 'Initial version — no changes.'}
                    </p>
                  )}
                </div>
              </Card>
            </>
          ) : (
            <div className="flex items-center justify-center h-full text-slate-600 dark:text-slate-300 text-sm">
              Select a version from the timeline to view its details.
            </div>
          )}

          {/* Bisection Interface */}
          {history.length >= 3 && (
            <Card className="p-4">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100 mb-2">
                Behavioral Bisection
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                Find which version caused a behavioral change using binary search.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="vh-observable" className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 block">
                    Observable
                  </label>
                  <select
                    id="vh-observable"
                    value={bisectionObservable}
                    onChange={e => setBisectionObservable(e.target.value)}
                    className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs"
                  >
                    <option value="">Select...</option>
                    {model?.observables?.map(o => (
                      <option key={o.name} value={o.name}>{o.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="vh-threshold" className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 block">
                    Threshold
                  </label>
                  <input
                    id="vh-threshold"
                    type="number"
                    value={bisectionThreshold}
                    onChange={e => setBisectionThreshold(Number(e.target.value))}
                    className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs"
                    step="any"
                  />
                </div>
                <div className="flex items-end">
                  <Button onClick={handleBisect}
                    disabled={isBisecting || !bisectionObservable}>
                    {isBisecting && <LoadingSpinner className="w-3 h-3 mr-1" />}
                    {isBisecting ? 'Bisecting...' : 'Find Causing Edit'}
                  </Button>
                </div>
              </div>
              {bisectionResult && (
                <div className="mt-3 p-2 bg-amber-50 dark:bg-amber-900/20 rounded text-xs">
                  <p className="font-semibold text-amber-700 dark:text-amber-400">
                    Behavioral change between: {bisectionResult.transitionFrom?.label || bisectionResult.transitionFrom?.id?.slice(0, 8)}
                    {' → '}
                    {bisectionResult.transitionTo?.label || bisectionResult.transitionTo?.id?.slice(0, 8)}
                  </p>
                  <p className="text-slate-500 mt-1">
                    {bisectionResult.steps} simulations performed
                  </p>
                </div>
              )}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
};
