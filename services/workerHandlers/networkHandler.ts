/**
 * Handlers for 'generate_network' and 'analyse_network' worker messages.
 *
 * Extracted from bnglWorker.ts. All shared state is passed via parameters.
 */

import type {
  BNGLModel,
  WorkerResponse,
  SerializedWorkerError,
  NetworkGeneratorOptions,
  NetworkAnalysisPayload,
} from '../../types';

import { analyzeWithBng3, exportTextWithBng3, generateNetworkWithBng3 } from '../bng3Loader';
import { parseNetFile } from '../bngl/NetParser';
import type { JobState } from './types';

// ---- Shared context contract ------------------------------------------------


export interface WorkerContext {
  safePostMessage: (msg: any) => void;
  registerJob: (id: number) => void;
  markJobComplete: (id: number) => void;
  ensureNotCancelled: (id: number) => void;
  serializeError: (error: unknown) => SerializedWorkerError;
  workerVerboseLog: (...args: any[]) => void;
}

// ---- Handlers ---------------------------------------------------------------

export async function handleGenerateNetwork(
  id: number,
  payload: unknown,
  jobStates: Map<number, JobState>,
  ctx: WorkerContext,
): Promise<void> {
  ctx.registerJob(id);
  const jobEntry = jobStates.get(id);
  if (!jobEntry) return; // Should not happen

  try {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Generate network payload missing');
    }

    const p = payload as { model: BNGLModel; options?: NetworkGeneratorOptions; bnglSource?: string; source?: string };
    let { model, options } = p;

    if (!model) {
      throw new Error('Model missing in generate_network payload');
    }

    // Check for model-defined generate_network action to override defaults
    if (model.actions) {
      const genAction = model.actions
        .slice()
        .reverse()
        .find((a) => a.type === 'generate_network');
      if (genAction) {
        const actionMaxIter = Number(genAction.args['max_iter']);
        if (!isNaN(actionMaxIter)) {
          ctx.workerVerboseLog(
            `[Worker] Overriding maxIterations with model action value: ${actionMaxIter}`,
          );
          options = { ...options, maxIterations: actionMaxIter };
        }

        const actionMaxAgg = Number(genAction.args['max_agg']);
        if (!isNaN(actionMaxAgg)) {
          ctx.workerVerboseLog(
            `[Worker] Overriding maxAgg with model action value: ${actionMaxAgg}`,
          );
          options = { ...options, maxAgg: actionMaxAgg };
        }

        const actionMaxStoich = Number(genAction.args['max_stoich']);
        if (!isNaN(actionMaxStoich)) {
          ctx.workerVerboseLog(
            `[Worker] Overriding maxStoich with model action value: ${actionMaxStoich}`,
          );
          options = { ...options, maxStoich: actionMaxStoich as any };
        }
      }
    }

    // Prepare model with merged network options.
    // Preserve parser-populated options (e.g., max_stoich maps) unless explicitly overridden.
    const mergedNetworkOptions: Record<string, any> = { ...(model.networkOptions || {}) };
    if (options?.maxSpecies !== undefined)
      mergedNetworkOptions.maxSpecies = options.maxSpecies;
    if (options?.maxReactions !== undefined)
      mergedNetworkOptions.maxReactions = options.maxReactions;
    if (options?.maxIterations !== undefined)
      mergedNetworkOptions.maxIter = options.maxIterations;
    if (options?.maxAgg !== undefined) mergedNetworkOptions.maxAgg = options.maxAgg;
    if (options?.maxStoich !== undefined) {
      mergedNetworkOptions.maxStoich =
        options.maxStoich instanceof Map
          ? Object.fromEntries(options.maxStoich.entries())
          : options.maxStoich;
    }

    const bnglSource =
      (typeof p.bnglSource === 'string' && p.bnglSource.trim())
        ? p.bnglSource
        : (typeof p.source === 'string' && p.source.trim())
          ? p.source
          : ((model as unknown as { bnglSource?: string; source?: string }).bnglSource ??
             (model as unknown as { bnglSource?: string; source?: string }).source);

    if (!bnglSource?.trim()) {
      throw new Error('Network generation requires original BNGL source for BNG3 WASM execution.');
    }

    const netResp = await generateNetworkWithBng3({
      bnglSource,
      sourceName: model.name ?? 'inline.bngl',
      ...(mergedNetworkOptions.maxSpecies !== undefined ? { maxSpecies: Number(mergedNetworkOptions.maxSpecies) } : {}),
      ...(mergedNetworkOptions.maxReactions !== undefined ? { maxReactions: Number(mergedNetworkOptions.maxReactions) } : {}),
      ...(mergedNetworkOptions.maxIter !== undefined ? { maxIterations: Number(mergedNetworkOptions.maxIter) } : {}),
      ...(mergedNetworkOptions.maxAgg !== undefined ? { maxAgg: Number(mergedNetworkOptions.maxAgg) } : {}),
    });
    if (netResp.status === 'limit' || netResp.provenance?.truncated) {
      throw new Error(
        `Network generation budget exceeded (${netResp.provenance?.truncation_reason ?? 'limit'}): ${netResp.species_count} species, ${netResp.reaction_count} reactions.`,
      );
    }
    const netText = await exportTextWithBng3({
      bnglSource,
      sourceName: model.name ?? 'inline.bngl',
      format: 'net',
      generateNetwork: true,
      ...(mergedNetworkOptions.maxSpecies !== undefined ? { maxSpecies: Number(mergedNetworkOptions.maxSpecies) } : {}),
      ...(mergedNetworkOptions.maxReactions !== undefined ? { maxReactions: Number(mergedNetworkOptions.maxReactions) } : {}),
      ...(mergedNetworkOptions.maxIter !== undefined ? { maxIterations: Number(mergedNetworkOptions.maxIter) } : {}),
    });
    const parsedNet = parseNetFile(netText);
    const generatedModel: BNGLModel = {
      ...model,
      networkOptions: mergedNetworkOptions,
      species: parsedNet.model.species.length > 0 ? parsedNet.model.species : model.species,
      reactions: parsedNet.model.reactions,
    };

    const response: WorkerResponse = {
      id,
      type: 'generate_network_success',
      payload: generatedModel,
    };
    ctx.safePostMessage(response);
  } catch (error) {
    console.error(`[Worker] Generate network error for job ${id}:`, error);
    const response: WorkerResponse = {
      id,
      type: 'generate_network_error',
      payload: ctx.serializeError(error),
    };
    ctx.safePostMessage(response);
  } finally {
    ctx.markJobComplete(id);
  }
}

export async function handleAnalyseNetwork(
  id: number,
  payload: unknown,
  _jobStates: Map<number, JobState>,
  ctx: WorkerContext,
): Promise<void> {
  ctx.workerVerboseLog(`[Worker] Received analyse_network request ${id}`);
  ctx.registerJob(id);
  try {
    const analysisPayload = payload as NetworkAnalysisPayload;
    if (!analysisPayload || !Array.isArray(analysisPayload.nodeLabels)) {
      throw new Error('analyse_network: invalid or missing NetworkAnalysisPayload');
    }
    const { result: bng3Metrics } = await analyzeWithBng3<{
      numNodes?: number;
      numEdges?: number;
      globalClustering?: number;
      diameter?: number;
      averageShortestPathLength?: number;
      numCommunities?: number;
      modularity?: number;
      numConnectedComponents?: number;
      hubSpeciesIndices?: number[];
    }>({
      analysis: 'network_metrics',
      options: {
        node_labels: analysisPayload.nodeLabels,
        edges: analysisPayload.edges.map((e) => [e.from, e.to]),
        directed: analysisPayload.directed,
        compute_centrality: true,
      },
    });
    const nNodes = analysisPayload.nodeLabels.length;
    const inDegree = new Array<number>(nNodes).fill(0);
    const outDegree = new Array<number>(nNodes).fill(0);
    const degree = new Array<number>(nNodes).fill(0);
    for (const edge of analysisPayload.edges) {
      if (edge.from >= 0 && edge.from < nNodes && edge.to >= 0 && edge.to < nNodes) {
        outDegree[edge.from]++;
        inDegree[edge.to]++;
        degree[edge.from]++;
        if (!analysisPayload.directed || edge.from !== edge.to) {
          degree[edge.to]++;
        }
      }
    }
    const numConnected = Number(bng3Metrics.numConnectedComponents ?? 1);
    const result = {
      nodeCount: Number(bng3Metrics.numNodes ?? nNodes),
      edgeCount: Number(bng3Metrics.numEdges ?? analysisPayload.edges.length),
      nodeLabels: analysisPayload.nodeLabels,
      graphType: analysisPayload.graphType,
      degree,
      inDegree,
      outDegree,
      hubNodeIndices: Array.isArray(bng3Metrics.hubSpeciesIndices) ? bng3Metrics.hubSpeciesIndices.map(Number) : [],
      betweenness: [],
      closeness: [],
      pagerank: [],
      localClustering: [],
      communityIds: [],
      globalClustering: Number(bng3Metrics.globalClustering ?? 0),
      diameter: Number(bng3Metrics.diameter ?? 0),
      avgPathLength: Number(bng3Metrics.averageShortestPathLength ?? 0),
      communityCount: Number(bng3Metrics.numCommunities ?? 1),
      modularity: Number(bng3Metrics.modularity ?? 0),
      components: numConnected,
      isConnected: numConnected <= 1,
    };
    const response: WorkerResponse = {
      id,
      type: 'analyse_network_success',
      payload: result,
    };
    ctx.safePostMessage(response);
  } catch (error) {
    console.error(`[Worker] Analyse network error for job ${id}:`, error);
    const response: WorkerResponse = {
      id,
      type: 'analyse_network_error',
      payload: ctx.serializeError(error),
    };
    ctx.safePostMessage(response);
  } finally {
    ctx.markJobComplete(id);
  }
}
