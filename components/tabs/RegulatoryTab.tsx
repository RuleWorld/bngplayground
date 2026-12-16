import React, { useEffect, useMemo, useState } from 'react';
import { BNGLModel } from '../../types';
import type { AtomRuleGraph } from '../../types/visualization';
import { ARGraphViewer } from '../ARGraphViewer';
import { buildAtomRuleGraph } from '../../services/visualization/arGraphBuilder';
import { getRuleId, getRuleLabel } from '../../services/ruleIdentity';
import { bnglService } from '../../services/bnglService';
import { getRegisteredModelSource } from '../../services/modelSourceRegistry';

interface RegulatoryTabProps {
  model: BNGLModel | null;
  selectedRuleId?: string | null;
  onSelectRule?: (ruleId: string | null) => void;
  /**
   * Value forwarded to internal ARGraphViewer to force a fit when changed.
   */
  forceFitTrigger?: any;
}


export const RegulatoryTab: React.FC<RegulatoryTabProps> = ({ model, selectedRuleId, onSelectRule, forceFitTrigger }) => {
  const localArGraph = useMemo<AtomRuleGraph>(() => {
    if (!model) {
      return { nodes: [], edges: [] };
    }
    const reactionRules = model.reactionRules ?? [];
    return buildAtomRuleGraph(reactionRules, {
      getRuleId,
      getRuleLabel,
      observables: model.observables.map(o => ({ name: o.name, pattern: o.pattern })),
      functions: model.functions?.map(f => ({ name: f.name, expression: f.expression })),
      includeRateLawDeps: false,  // we don't show parameters like ka/kd in regulatory view
      atomization: 'bng2',        // strict BNG2 atomic-pattern parity
    });
  }, [model]);

  const [bng3RegGraph, setBng3RegGraph] = useState<AtomRuleGraph | null>(null);
  const [bng3Error, setBng3Error] = useState<string | null>(null);

  useEffect(() => {
    setBng3Error(null);
    if (!model || typeof Worker === 'undefined' || typeof bnglService?.exportText !== 'function') {
      setBng3RegGraph(null);
      return;
    }
    const source = getRegisteredModelSource(model);
    if (!source) {
      setBng3RegGraph(null);
      return;
    }
    let cancelled = false;
    void bnglService
      .exportText('regulatory', { outputFormat: 'json', description: 'BNG3 Regulatory Graph' }, source)
      .then(({ text }) => {
        if (cancelled || !text.trim()) return;
        const raw = JSON.parse(text) as {
          nodes?: Array<{ id: string; label?: string; type?: string }>;
          edges?: Array<{ source: string; target: string; effect?: number; label?: string }>;
        };
        if (!Array.isArray(raw?.nodes) || !Array.isArray(raw?.edges)) return;
        setBng3RegGraph({
          nodes: raw.nodes.map((n) => ({
            id: String(n.id),
            type: n.type === 'rule' ? 'rule' : 'atom',
            label: String(n.label ?? n.id),
          })),
          edges: raw.edges.map((e) => ({
            from: String(e.source),
            to: String(e.target),
            edgeType: (e.effect ?? 0) >= 0 ? 'produces' : 'consumes',
          })),
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setBng3RegGraph(null);
          setBng3Error(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [model]);

  const arGraph = bng3RegGraph ?? localArGraph;

  if (!model) {
    return <div className="text-slate-500 dark:text-slate-400">Parse a model to inspect regulatory structure.</div>;
  }

  if ((model.reactionRules ?? []).length === 0) {
    return <div className="text-slate-500 dark:text-slate-400">This model has no reaction rules to analyse.</div>;
  }

  return (
    <div className="flex flex-col h-full gap-2">
      {bng3Error && (
        <div className="text-xs text-red-700 bg-red-50 dark:text-red-200 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded px-3 py-2" role="alert">
          BNG3 regulatory graph failed: {bng3Error}
        </div>
      )}
      {arGraph.nodes.length > 0 ? (
        <ARGraphViewer arGraph={arGraph} selectedRuleId={selectedRuleId} onSelectRule={onSelectRule} forceFitTrigger={forceFitTrigger} />
      ) : (
        <div className="flex h-full items-center justify-center text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-900 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 dark:border-slate-700 rounded-lg min-h-[500px]">
          No graph nodes generated. Check if rules are parsed correctly.
        </div>
      )}
    </div>
  );
};
