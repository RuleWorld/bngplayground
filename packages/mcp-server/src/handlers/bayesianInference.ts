import { abcSMC, type ABCSMCConfig } from '../../../../services/analysis/inference/ABCSMC.ts';
import type { ToolArgs, ToolResult } from '../types/index.js';
import { bayesianInferenceArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, buildSimulationOptions } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeSimulate } from '../bng3NodeClient.js';

export async function handleBayesianInference(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('bayesian_inference', bayesianInferenceArgsSchema, args);
        const simOptions = buildSimulationOptions(parsedArgs);

        const experimentalData = parsedArgs.data.map((d: any) => ({
            time: d.time,
            values: d.observables,
        }));

        const result = await abcSMC({
            simulate: async (overrides) => {
                const sim = await bng3NodeSimulate(parsedArgs.code, {
                    method: simOptions.method === 'nf' || simOptions.method === 'nfsim' ? 'ode' : simOptions.method,
                    solver: simOptions.solver,
                    t_end: simOptions.t_end,
                    n_steps: simOptions.n_steps,
                    parameterOverrides: overrides,
                    includeSpeciesData: false,
                    includeExpandedNetwork: false,
                });
                return { data: sim.data };
            },
            priors: parsedArgs.priors as ABCSMCConfig['priors'],
            experimentalData,
            observables: parsedArgs.observables,
            distance: parsedArgs.distance ?? 'sse',
            nParticles: parsedArgs.n_particles ?? 500,
            nPopulations: parsedArgs.n_populations ?? 10,
            maxSimulations: parsedArgs.max_simulations ?? 100000,
            seed: parsedArgs.seed ?? 42,
        });

        return createToolResult(result);
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
