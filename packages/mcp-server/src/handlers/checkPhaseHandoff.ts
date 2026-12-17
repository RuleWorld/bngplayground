import { ToolArgs, ToolResult } from '../types/index.js';
import { z } from 'zod';
import { checkPhaseHandoffArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow } from '../services/engine.js';
import { bng3NodeAnalyze, bng3NodeSimulate } from '../bng3NodeClient.js';
import { structureError } from '../services/errors.js';

type CheckPhaseHandoffArgs = z.infer<typeof checkPhaseHandoffArgsSchema>;

interface ConservationLawEntry {
    expression?: string;
    conservedTotal?: number;
    weights?: number[];
    terms?: Array<{ species: string; coefficient: number }>;
    coefficients?: number[];
    speciesNames?: string[];
    description?: string;
}

interface ConservationLawsAnalysisResult extends Record<string, unknown> {
    speciesNames?: string[];
    laws?: ConservationLawEntry[];
}

export async function handleCheckPhaseHandoff(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('check_phase_handoff', checkPhaseHandoffArgsSchema, args) as CheckPhaseHandoffArgs;
        const model = parseModelOrThrow(parsedArgs.code);

        if (!(parsedArgs.parameter in model.parameters)) {
            throw new Error(`Unknown parameter '${parsedArgs.parameter}'. Available parameters: ${Object.keys(model.parameters).join(', ') || '(none)'}`);
        }
        if (parsedArgs.observable && !model.observables.some((o) => o.name === parsedArgs.observable)) {
            throw new Error(`Unknown observable '${parsedArgs.observable}'. Available observables: ${model.observables.map((o) => o.name).join(', ') || '(none)'}`);
        }

        const method = parsedArgs.method ?? 'ode';
        const actualTEnd = parsedArgs.t_end ?? parsedArgs.transition_time;
        const obsName = parsedArgs.observable ?? model.observables[0]?.name ?? '';

        const phase1Result = await bng3NodeSimulate(parsedArgs.code, {
            method,
            t_end: parsedArgs.transition_time,
            n_steps: 100,
            parameterOverrides: { [parsedArgs.parameter]: parsedArgs.initial_value },
            includeSpeciesData: true,
            includeExpandedNetwork: false,
        });

        const speciesNames = phase1Result.terminalState?.species_names
            ?? phase1Result.speciesHeaders
            ?? model.species.map((s) => s.name);
        const phase1Concs = phase1Result.terminalState?.species_concentrations;
        const lastPhase1Species = phase1Result.speciesData?.at(-1) ?? {};
        const phase1SpeciesState: Record<string, number> = {};
        speciesNames.forEach((name, idx) => {
            phase1SpeciesState[name] = phase1Concs
                ? Number(phase1Concs[idx] ?? 0)
                : Number(lastPhase1Species[name] ?? 0);
        });

        let conservationAnalysis: ConservationLawsAnalysisResult | null = null;
        try {
            conservationAnalysis = await bng3NodeAnalyze<ConservationLawsAnalysisResult>(
                'conservation_laws',
                parsedArgs.code,
            );
        } catch {
            // Conservation analysis may fail or be unsupported for some models
        }

        const phase2Result = await bng3NodeSimulate(parsedArgs.code, {
            method,
            t_end: actualTEnd,
            n_steps: 100,
            parameterOverrides: { [parsedArgs.parameter]: parsedArgs.final_value },
            speciesOverrides: phase1SpeciesState,
            includeSpeciesData: true,
            includeExpandedNetwork: false,
        });

        const phase2Concs = phase2Result.terminalState?.species_concentrations;
        const lastPhase2Species = phase2Result.speciesData?.at(-1) ?? {};
        const phase2SpeciesState: Record<string, number> = {};
        speciesNames.forEach((name, idx) => {
            phase2SpeciesState[name] = phase2Concs
                ? Number(phase2Concs[idx] ?? 0)
                : Number(lastPhase2Species[name] ?? 0);
        });

        const conservationViolations: Array<{
            law: string;
            phase1Total: number;
            phase2Total: number;
            discontinuity: number;
            severity: 'low' | 'medium' | 'high';
        }> = [];

        if (conservationAnalysis?.laws && conservationAnalysis.laws.length > 0) {
            const globalLawSpecies = conservationAnalysis.speciesNames ?? speciesNames;
            for (const law of conservationAnalysis.laws) {
                let phase1Total = 0;
                let phase2Total = 0;
                let nonzeroCount = 0;

                if (Array.isArray(law.terms) && law.terms.length > 0) {
                    for (const term of law.terms) {
                        if (Math.abs(term.coefficient) > 1e-12) {
                            nonzeroCount += 1;
                            phase1Total += term.coefficient * (phase1SpeciesState[term.species] ?? 0);
                            phase2Total += term.coefficient * (phase2SpeciesState[term.species] ?? 0);
                        }
                    }
                } else {
                    const coeffs = law.weights ?? law.coefficients ?? [];
                    const lawSpecies = law.speciesNames ?? globalLawSpecies;
                    for (let i = 0; i < coeffs.length; i++) {
                        if (Math.abs(coeffs[i]) > 1e-12) {
                            nonzeroCount += 1;
                            const spName = lawSpecies[i];
                            phase1Total += coeffs[i] * (phase1SpeciesState[spName] ?? 0);
                            phase2Total += coeffs[i] * (phase2SpeciesState[spName] ?? 0);
                        }
                    }
                }

                const discontinuity = Math.abs(phase1Total - phase2Total);
                const scale = Math.max(1e-9, Math.abs(phase1Total), Math.abs(phase2Total));
                const normalizedDiscontinuity = discontinuity / scale;
                if (normalizedDiscontinuity > 0.01) {
                    const severity: 'low' | 'medium' | 'high' =
                        normalizedDiscontinuity > 0.5 ? 'high' :
                        normalizedDiscontinuity > 0.1 ? 'medium' : 'low';
                    conservationViolations.push({
                        law: law.expression ?? law.description ?? `Conservation law involving ${nonzeroCount} species`,
                        phase1Total,
                        phase2Total,
                        discontinuity,
                        severity,
                    });
                }
            }
        }

        const phase1Values = phase1Result.data.map((d) => Number(d[obsName] ?? 0));
        const phase2Values = phase2Result.data.map((d) => Number(d[obsName] ?? 0));
        const phase1Final = phase1Values[phase1Values.length - 1] ?? 0;
        const phase2Final = phase2Values[phase2Values.length - 1] ?? 0;

        const maxPhase2 = Math.max(...phase2Values);
        const overshoot = phase2Final !== phase1Final
            ? Math.max(0, (maxPhase2 - phase2Final) / Math.abs(phase2Final - phase1Final))
            : 0;

        const settlingWindow = phase2Values.slice(-20);
        const avgSettling = settlingWindow.reduce((a, b) => a + b, 0) / Math.max(1, settlingWindow.length);
        const isSettled = settlingWindow.every((v) => Math.abs(v - avgSettling) / (Math.abs(avgSettling) || 1) < 0.02);

        const hasViolations = conservationViolations.length > 0;
        const hasOvershoot = overshoot > 0.1;
        const severityResult: 'low' | 'medium' | 'high' | 'none' = hasViolations
            ? 'high'
            : hasOvershoot
            ? 'medium'
            : 'none';

        return createToolResult({
            phases: {
                phase1: {
                    parameter_value: parsedArgs.initial_value,
                    duration: parsedArgs.transition_time,
                    endpoint_value: phase1Final,
                },
                phase2: {
                    parameter_value: parsedArgs.final_value,
                    duration: actualTEnd,
                    endpoint_value: phase2Final,
                },
            },
            conservation_analysis: {
                laws_found: conservationAnalysis?.laws?.length ?? 0,
                violations: conservationViolations,
                has_violations: hasViolations,
            },
            dynamic_response: {
                overshoot,
                is_settled: isSettled,
                change_magnitude: Math.abs(phase2Final - phase1Final),
            },
            interpretation: hasViolations
                ? `CRITICAL: Conservation law violations detected at phase boundary. ${conservationViolations.filter((v) => v.severity === 'high').length} severe discontinuities. This indicates mass is not conserved when parameter changes.`
                : hasOvershoot
                ? `No conservation violations, but Phase 2 shows overshoot (${(overshoot * 100).toFixed(1)}%). Consider adjusting rate constants.`
                : 'Phase handoff appears smooth - conservation laws maintained and dynamics stable.',
            severity: severityResult,
            provenance: phase2Result.provenance,
        });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
