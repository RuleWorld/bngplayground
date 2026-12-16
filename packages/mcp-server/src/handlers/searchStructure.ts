import { ToolArgs, ToolResult } from '../types/index.js';
import { createToolResult, parseArgs, parseModelOrThrow } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { enumerateRules, structureSearch } from '@bngplayground/engine';
import type { CandidateRule } from '@bngplayground/engine';
import { searchStructureArgsSchema } from '../schemas/index.js';
import { bng3NodeSimulate } from '../bng3NodeClient.js';

interface SimulatorOptions {
  method?: 'ode' | 'ssa' | 'nf' | 'default';
  t_end?: number;
  n_steps?: number;
  [key: string]: unknown;
}

type StructureExperimentalDataPoint =
  | { time: number; observable: string; value: number; error?: number }
  | { time: number; observables: Record<string, number> };

export function normalizeStructureExperimentalData(
  points: StructureExperimentalDataPoint[],
): Array<{ time: number; observable: string; value: number; error?: number }> {
  return points.flatMap((point) => {
    if ('observables' in point) {
      return Object.entries(point.observables).map(([observable, value]) => ({
        time: point.time,
        observable,
        value,
      }));
    }
    return [point];
  });
}

export async function handleSearchStructure(args: ToolArgs): Promise<ToolResult<unknown>> {
  try {
    const parsedArgs = parseArgs('search_structure', searchStructureArgsSchema, args);
    const model = parseModelOrThrow(parsedArgs.code);

    // Enumerate candidate rules
    const candidates = enumerateRules(model.moleculeTypes || []);

    // Set up simulator function for structure search via BNG3
    const simulatorFn = async (code: string, options: SimulatorOptions) => {
      const sim = await bng3NodeSimulate(code, {
        method: (options?.method ?? 'ode') as any,
        t_end: options?.t_end ?? 100,
        n_steps: options?.n_steps ?? 200,
        includeSpeciesData: false,
        includeExpandedNetwork: false,
      });
      return { headers: sim.headers, data: sim.data };
    };

    // Run structure search
    const result = await structureSearch(
      {
        candidates,
        moleculeTypes: model.moleculeTypes || [],
        seedSpecies: model.species || [],
        observables: model.observables || [],
        experimentalData: normalizeStructureExperimentalData(parsedArgs.experimental_data),
        inclusionPrior: parsedArgs.inclusion_prior ?? 0.1,
        parameterBounds: Object.fromEntries(
          Object.keys(model.parameters || {}).map((k: string) => [k, [1e-4, 1e4] as [number, number]])
        ),
        nParticles: parsedArgs.n_particles ?? 100,
        nGenerations: parsedArgs.n_generations ?? 10,
      },
      simulatorFn,
    );

    return createToolResult({
      candidateRulesEnumerated: candidates.length,
      bestStructure: {
        rules: result.bestStructure.rules.map((r: CandidateRule) => r.rule),
        score: result.bestStructure.score,
        nRules: result.bestStructure.rules.length,
      },
      topStructures: result.topK?.slice(0, 5).map((s) => ({
        nRules: s.rules.length,
        posteriorProbability: s.posteriorProbability,
        bic: s.bic,
        rules: s.rules.map((r: CandidateRule) => r.humanDescription),
      })),
      ruleInclusionProbabilities: result.ruleInclusionProbabilities,
      convergence: result.convergenceDiagnostics,
      bnglCode: result.bestStructure.bnglCode,
      technical: `Searched ${candidates.length} candidate rules. Best structure has ${result.bestStructure.rules.length} rules with score ${result.bestStructure.score.toFixed(2)}.`,
      biological: `Top model hypothesis includes: ${result.bestStructure.rules.slice(0, 3).map((r: CandidateRule) => r.humanDescription).join('; ')}.`,
      strategic: 'Structure search identifies which rules best explain the experimental data — answering "which mechanisms are active?" rather than just "what are the rates?"',
    });
  } catch (error: unknown) {
    return createToolResult(structureError(error instanceof Error ? error : new Error(String(error), { cause: error })));
  }
}
