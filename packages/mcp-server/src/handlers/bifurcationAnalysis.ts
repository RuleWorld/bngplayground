import type { RunBifurcationAnalysisResult } from '../../../../types/engine.ts';
import type { ToolArgs, ToolResult, MCPErrorResult } from '../types/index.js';
import { bifurcationAnalysisArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeAnalyze, bng3NodeParameterScan } from '../bng3NodeClient.js';

export async function handleBifurcationAnalysis(args: ToolArgs): Promise<ToolResult<RunBifurcationAnalysisResult | MCPErrorResult>> {
  try {
    const parsedArgs = parseArgs('bifurcation_analysis', bifurcationAnalysisArgsSchema, args);

    if (!parsedArgs.code || parsedArgs.code.trim().length === 0) {
      throw new Error('Model code must be a non-empty string.');
    }

    const model = parseModelOrThrow(parsedArgs.code);
    if (!model.species || model.species.length === 0) {
      throw new Error('BNGL parse failed: Model must define at least one species.');
    }

    const paramName = parsedArgs.parameter.trim();
    if (paramName.length === 0) {
      throw new Error('Parameter name must be a non-empty string.');
    }

    if (!model.parameters || !(paramName in model.parameters)) {
      throw new Error(`Unknown parameter for bifurcation_analysis: ${paramName}`);
    }

    if (
      parsedArgs.start_value !== undefined &&
      parsedArgs.end_value !== undefined &&
      parsedArgs.start_value === parsedArgs.end_value
    ) {
      throw new Error('start_value and end_value must be distinct.');
    }

    const startVal = parsedArgs.start_value ?? 0;
    const endVal = parsedArgs.end_value ?? 1;
    const steps = Math.max(2, parsedArgs.max_steps ?? 30);

    const [bif, scanRes] = await Promise.all([
      bng3NodeAnalyze<{
        parameterName: string;
        hasBistability: boolean;
        hasHopf: boolean;
        hasSaddleNode: boolean;
        forwardCount: number;
        backwardCount: number;
        bifurcations: Array<{ type: string; branch?: string; paramValue: number; frequency?: number }>;
      }>('bifurcation_stability', parsedArgs.code, {
        parameter_name: paramName,
        param_min: startVal,
        param_max: endVal,
        num_steps: steps,
        bidirectional: true,
      }),
      bng3NodeParameterScan(parsedArgs.code, {
        parameter: paramName,
        start: startVal,
        end: endVal,
        steps,
        method: 'ode',
        t_end: 500,
        n_steps: 20,
        steadyState: true,
      }),
    ]);

    const obsNames = Object.keys(scanRes.observables);
    const path = scanRes.xValues.map((pv, i) => ({
      parameterValue: pv,
      y: obsNames.map((o) => Number((scanRes.observables[o] as number[])?.[i] ?? 0)),
      stable: true,
    }));

    const bifurcations = (bif.bifurcations ?? []).map((b) => ({
      parameterValue: Number(b.paramValue ?? 0),
      type: (b.type === 'hopf' ? 'hopf' : 'saddle-node') as 'hopf' | 'saddle-node' | 'transcritical',
      ...(b.frequency !== undefined ? { frequency: b.frequency } : {}),
    }));
    const stablePoints = path.filter((p) => p.stable).length;
    const unstablePoints = path.length - stablePoints;

    const result: RunBifurcationAnalysisResult = {
      parameter: paramName,
      path,
      bifurcations,
      totalPoints: path.length,
      stablePoints,
      unstablePoints,
      summary: {
        hasBistability: Boolean(bif.hasBistability),
        hasHopf: Boolean(bif.hasHopf),
        hasSaddleNode: Boolean(bif.hasSaddleNode),
        nPoints: path.length,
        nBifurcations: bifurcations.length,
      },
      technical: `Bifurcation continuation for parameter '${paramName}' over [${startVal}, ${endVal}] (${path.length} points, ${bifurcations.length} bifurcation(s) detected).`,
      biological: bif.hasBistability
        ? `System exhibits bistability across '${paramName}', indicating switch-like or hysteretic cellular decision behavior.`
        : bif.hasHopf
          ? `System exhibits oscillatory Hopf bifurcation across '${paramName}'.`
          : `System transitions smoothly across '${paramName}' within [${startVal}, ${endVal}] without detected bistability.`,
      strategic: 'Refine parameter bounds around detected saddle-node or Hopf points to map switching thresholds.',
    } as unknown as RunBifurcationAnalysisResult;

    return createToolResult(result);
  } catch (error: unknown) {
    const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
    return createToolResult(structured);
  }
}
