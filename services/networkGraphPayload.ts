import type { BNGLModel, NetworkAnalysisPayload } from '../types';
import { extractMoleculeNames } from './bngl/patternTokens';
import { buildDirectedReactionGraph, type DirectedEdge } from './bngl/reactionGraph';

function toIndexedEdges(
  edges: DirectedEdge[],
  index: Map<string, number>,
): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  for (const e of edges) {
    const from = index.get(e.from);
    const to = index.get(e.to);
    if (from === undefined || to === undefined || from === to) continue;
    out.push({ from, to });
  }
  return out;
}

export function buildSpeciesReactionGraph(model: BNGLModel): NetworkAnalysisPayload {
  const speciesNames = model.species.map((s) => s.name);
  const speciesIndex = new Map<string, number>(speciesNames.map((n, i) => [n, i]));
  const edges = toIndexedEdges(buildDirectedReactionGraph(model.reactions), speciesIndex);

  return {
    edges,
    nodeLabels: speciesNames,
    directed: true,
    graphType: 'reaction',
  };
}

export function buildMolecularGraph(model: BNGLModel): NetworkAnalysisPayload {
  const molNames = model.moleculeTypes.map((m) => m.name);
  const molIndex = new Map<string, number>(molNames.map((n, i) => [n, i]));

  const edgeSet = new Set<string>();
  const edges: Array<{ from: number; to: number }> = [];

  const processPattern = (patterns: string[]) => {
    const inPattern: number[] = [];
    for (const pattern of patterns) {
      for (const name of extractMoleculeNames(pattern)) {
        const idx = molIndex.get(name);
        if (idx !== undefined && !inPattern.includes(idx)) {
          inPattern.push(idx);
        }
      }
    }
    for (let i = 0; i < inPattern.length; i++) {
      for (let j = i + 1; j < inPattern.length; j++) {
        const a = Math.min(inPattern[i], inPattern[j]);
        const b = Math.max(inPattern[i], inPattern[j]);
        const key = `${a}-${b}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edges.push({ from: a, to: b });
        }
      }
    }
  };

  for (const rule of model.reactionRules) {
    processPattern([...rule.reactants, ...rule.products]);
  }
  if (model.reactions.length > 0 && model.moleculeTypes.length > 1) {
    for (const rxn of model.reactions) {
      processPattern([...rxn.reactants, ...rxn.products]);
    }
  }

  return {
    edges,
    nodeLabels: molNames,
    directed: false,
    graphType: 'molecular',
  };
}

export function buildRegulatoryGraph(model: BNGLModel): NetworkAnalysisPayload {
  const molNames = model.moleculeTypes.map((m) => m.name);
  const molIndex = new Map<string, number>(molNames.map((n, i) => [n, i]));
  const edges = toIndexedEdges(
    buildDirectedReactionGraph(model.reactionRules, { nodesOf: extractMoleculeNames }),
    molIndex,
  );

  return {
    edges,
    nodeLabels: molNames,
    directed: true,
    graphType: 'regulatory',
  };
}

export function buildGraphPayload(
  model: BNGLModel,
  graphType: NetworkAnalysisPayload['graphType'],
): NetworkAnalysisPayload {
  switch (graphType) {
    case 'reaction':
      if (model.reactions.length === 0) {
        throw new Error(
          'Reaction graph requires network expansion (generate_network). ' +
            'No reactions found in the current model.',
        );
      }
      return buildSpeciesReactionGraph(model);
    case 'molecular':
      if (model.moleculeTypes.length === 0) {
        throw new Error('Molecular graph requires at least one molecule type.');
      }
      return buildMolecularGraph(model);
    case 'regulatory':
      if (model.moleculeTypes.length === 0) {
        throw new Error('Regulatory graph requires at least one molecule type.');
      }
      return buildRegulatoryGraph(model);
  }
}
