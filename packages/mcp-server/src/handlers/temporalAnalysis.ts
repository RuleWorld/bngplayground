import { ToolArgs, ToolResult, MCPErrorResult } from '../types/index.js';
import { createToolResult, parseArgs } from '../services/engine.js';
import { temporalAnalysisArgsSchema } from '../schemas/index.js';
import { structureError } from '../services/errors.js';
import {
  analyzeReactionInformation,
  summarizeTemporalAnalysis,
  type TemporalAnalysisSummary,
} from '../../../../services/analysis/ReactionInformationTheory.ts';
import { bng3NodeSimulate } from '../bng3NodeClient.js';

export async function handleTemporalAnalysis(args: ToolArgs): Promise<ToolResult<TemporalAnalysisSummary | MCPErrorResult>> {
  try {
    const parsedArgs = parseArgs('temporal_analysis', temporalAnalysisArgsSchema, args);

    if (!parsedArgs.code || parsedArgs.code.trim() === '') {
      return createToolResult(structureError(
        new Error('Model code must be a non-empty string.'),
      ));
    }

    // Run SSA with binary firing_log via BNG3
    const results = await bng3NodeSimulate(parsedArgs.code, {
      method: 'ssa',
      t_end: parsedArgs.t_end ?? 100,
      n_steps: parsedArgs.n_steps ?? 200,
      recordFirings: true,
      maxFiringEvents: 100000,
    });

    if (!results.firingLog || results.firingLog.length === 0) {
      const errRes: MCPErrorResult = {
        code: 'NO_FIRING_EVENTS',
        error: 'No firing events recorded. The model may not have stochastic reactions or the simulation may be too short.',
        diagnosis: 'SSA simulation completed but no reactions were fired.',
        recovery: 'Increase t_end, check that the model has valid reaction rules with non-zero rate constants, and verify that seed species concentrations are positive.',
        severity: 'recoverable',
        relatedTools: ['simulate', 'validate_model'],
      };
      return createToolResult(errRes);
    }

    const firingLog = results.firingLog.map((e) => ({
      time: e.time,
      reactionIndex: e.reactionIndex,
      propensity: 1,
    }));
    const nReactions = Math.max(...firingLog.map((e) => e.reactionIndex), -1) + 1;
    const itResult = analyzeReactionInformation({
      firingLog,
      nReactions,
      binWidth: parsedArgs.bin_width,
    });

    const summary = summarizeTemporalAnalysis(itResult, firingLog.length, new Set(firingLog.map((e) => e.reactionIndex)).size);
    return createToolResult({
      ...summary,
      provenance: results.provenance,
    });
  } catch (error) {
    const errObj = error instanceof Error ? error : new Error(String(error), { cause: error });
    return createToolResult(structureError(errObj));
  }
}
