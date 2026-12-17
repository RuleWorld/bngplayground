import {
    analyzeReactionInformation,
    compareCausalGraphs,
    buildStructuralEdges,
} from '../../../../services/analysis/ReactionInformationTheory.ts';
import type { ToolArgs, ToolResult } from '../types/index.js';
import { reactionInformationFlowArgsSchema } from '../schemas/index.js';
import {
    createToolResult,
    parseArgs,
    parseModelOrThrow,
    expandModel,
} from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeSimulate } from '../bng3NodeClient.js';

/**
 * reaction_information_flow
 *
 * Information-theoretic analysis of SSA reaction firing events:
 *   - per-reaction entropy
 *   - pairwise mutual information (with shuffle-based p-values)
 *   - transfer entropy (directed information flow)
 *   - phase locking via FFT
 *   - empirical causal graph derived from transfer entropy
 *   - optional: comparison of empirical vs structural edges
 *
 * Engine entry points: `analyzeReactionInformation(config)` and
 * `compareCausalGraphs(empirical, structural)` from
 * `packages/engine/src/services/analysis/ReactionInformationTheory.ts`
 * (types exported from the engine barrel at line 201).
 *
 * Requires recordFirings=true on the SSA run, which is gated by the
 * simulateArgsSchema extension in this PR.
 *
 * This compares an empirical information-flow graph (from firing events)
 * against the structural rule graph, surfacing which directed couplings the
 * dynamics actually exhibit and which are emergent rather than written into
 * any single rule. It reports information flow, not proven causation.
 */
export async function handleReactionInformationFlow(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('reaction_information_flow', reactionInformationFlowArgsSchema, args);

        if (!parsedArgs.code || parsedArgs.code.trim() === '') {
            return createToolResult(structureError(
                new Error('Model code must be a non-empty, non-blank string.'),
            ));
        }

        const model = parseModelOrThrow(parsedArgs.code);
        if (!model.reactionRules || model.reactionRules.length === 0) {
            return createToolResult(structureError(
                new Error('Model has no reactions. Cannot analyze reaction information flow.'),
            ));
        }
        const expanded = parsedArgs.compare_structural_graph
            ? await expandModel(model, parsedArgs.code)
            : model;
        const reactions = expanded.reactions ?? [];

        const simResult = await bng3NodeSimulate(parsedArgs.code, {
            method: 'ssa',
            t_end: parsedArgs.t_end,
            n_steps: parsedArgs.n_steps,
            seed: parsedArgs.seed,
            recordFirings: true,
            maxFiringEvents: parsedArgs.max_firing_events ?? 100000,
        });

        if (!simResult.firingLog || simResult.firingLog.length === 0) {
            return createToolResult(structureError(
                new Error(
                    'SSA produced no reaction firings. ' +
                    'Check that t_end is long enough and initial species counts are positive.',
                ),
            ));
        }

        const firingLog = simResult.firingLog.map((e) => ({
            time: e.time,
            reactionIndex: e.reactionIndex,
            propensity: 1,
        }));
        const nReactions = reactions.length > 0
            ? reactions.length
            : (Math.max(...firingLog.map((e) => e.reactionIndex), -1) + 1);

        if (firingLog.length < 50) {
            return createToolResult({
                warning: `Only ${firingLog.length} firing events recorded. ` +
                         `Information-theoretic estimates below ~50 events are unreliable; ` +
                         `increase t_end or initial species counts.`,
                nFiringEvents: firingLog.length,
                entropy: [],
                mutualInformation: [],
                transferEntropy: [],
                phaseLocking: [],
                empiricalCausalGraph: [],
                provenance: simResult.provenance,
            });
        }

        const analysis = analyzeReactionInformation({
            firingLog,
            nReactions,
            binWidth: parsedArgs.bin_width,
            nShuffles: parsedArgs.n_shuffles,
            historyLength: parsedArgs.history_length,
            minCoFirings: parsedArgs.min_co_firings,
        });

        let structuralComparison: ReturnType<typeof compareCausalGraphs> | undefined;
        if (parsedArgs.compare_structural_graph) {
            const structural = buildStructuralEdges(reactions);
            structuralComparison = compareCausalGraphs(analysis.empiricalCausalGraph, structural);
        }

        return createToolResult({
            summary: {
                nFiringEvents: firingLog.length,
                nReactions,
                nSignificantMI: analysis.mutualInformation.filter((m) => m.pValue < 0.05).length,
                nSignificantTE: analysis.transferEntropy.filter((t) => t.pValue < 0.05).length,
                nPhaseLocked: analysis.phaseLocking.filter((p) => p.isLocked).length,
            },
            entropy: analysis.entropy,
            mutualInformation: analysis.mutualInformation,
            transferEntropy: analysis.transferEntropy,
            phaseLocking: analysis.phaseLocking,
            empiricalCausalGraph: analysis.empiricalCausalGraph,
            provenance: simResult.provenance,
            ...(structuralComparison ? {
                structuralComparison: {
                    nConcordant: structuralComparison.concordant.length,
                    nStructuralOnly: structuralComparison.structuralOnly.length,
                    nEmergent: structuralComparison.emergent.length,
                    concordant: structuralComparison.concordant,
                    structuralOnly: structuralComparison.structuralOnly,
                    emergent: structuralComparison.emergent,
                },
            } : {}),
        });
    } catch (error) {
        return createToolResult(structureError(error instanceof Error ? error : new Error(String(error), { cause: error })));
    }
}
