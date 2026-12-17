import { beforeEach, describe, expect, it, vi } from 'vitest';

const bng3Mocks = vi.hoisted(() => ({
    bng3NodeSimulate: vi.fn(),
    bng3NodeAnalyze: vi.fn(),
    bng3NodeGenerateNetwork: vi.fn(),
    bng3NodeValidate: vi.fn(),
    getBng3NodeProvenance: vi.fn(),
}));

const localMocks = vi.hoisted(() => ({
    abcSMC: vi.fn(),
    fitParameters: vi.fn(),
    parsePEtab: vi.fn(),
    profileLikelihood: vi.fn(),
    sobolSensitivity: vi.fn(),
    parseModelOrThrow: vi.fn(),
    validateModel: vi.fn(),
}));

vi.mock('../src/bng3NodeClient.js', async (importOriginal) => ({
    ...await importOriginal<typeof import('../src/bng3NodeClient.js')>(),
    ...bng3Mocks,
}));

vi.mock('../../../services/analysis/inference/ABCSMC.ts', () => ({ abcSMC: localMocks.abcSMC }));
vi.mock('../../../services/analysis/paramFitter.ts', () => ({ fitParameters: localMocks.fitParameters }));
vi.mock('../../../services/bngl/petabImport.ts', () => ({ parsePEtab: localMocks.parsePEtab }));
vi.mock('../../../services/analysis/ProfileLikelihood.ts', () => ({ profileLikelihood: localMocks.profileLikelihood }));
vi.mock('../../../services/analysis/SobolSensitivity.ts', () => ({ sobolSensitivity: localMocks.sobolSensitivity }));

vi.mock('../src/services/engine.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/services/engine.js')>();
    return {
        ...actual,
        parseModelOrThrow: localMocks.parseModelOrThrow,
        validateModel: localMocks.validateModel,
    };
});

vi.mock('../src/services/pathwayCommons/pathwayCommonsService.js', () => ({
    queryPathwayCommons: vi.fn(async () => ({
        summary: '',
        confirmedInteractions: [],
        missingInteractions: [],
    })),
}));

import { handleBayesianInference } from '../src/handlers/bayesianInference.js';
import { handleComputeFim } from '../src/handlers/computeFim.js';
import { handleFitParameters } from '../src/handlers/fitParameters.js';
import { handleIdentifiability } from '../src/handlers/identifiability.js';
import { handleImportPetab } from '../src/handlers/importPetab.js';
import { handleSobolSensitivity } from '../src/handlers/sobolSensitivity.js';
import { withDataOnlySimulationOutput } from '../src/services/engine.js';
import { diagnoseModelDeep } from '../src/services/intelligence/diagnose.js';

const MODEL = {
    parameters: { k: 1 },
    moleculeTypes: [{ name: 'A', components: [] }],
    species: [{ name: 'A()', initialConcentration: 10 }],
    observables: [{ name: 'Obs', type: 'molecules', pattern: 'A()' }],
    reactions: [{ reactants: ['A()'], products: [], rate: 'k', rateConstant: 1 }],
    reactionRules: [{
        name: 'decay',
        reactants: ['A()'],
        products: [],
        rate: 'k',
        isBidirectional: false,
    }],
};

const DATA = [
    { time: 0, observables: { Obs: 10 } },
    { time: 1, observables: { Obs: 4 } },
];

const SIMULATION_RESULT = {
    headers: ['time', 'Obs'],
    data: [{ time: 0, Obs: 10 }, { time: 1, Obs: 4 }],
};

function expectEverySimulationToBeDataOnly(): void {
    const bng3Calls = bng3Mocks.bng3NodeSimulate.mock.calls;
    const analyzeCalls = bng3Mocks.bng3NodeAnalyze.mock.calls;
    expect(bng3Calls.length + analyzeCalls.length).toBeGreaterThan(0);
    for (const [, options] of bng3Calls) {
        expect(options).toEqual(expect.objectContaining({
            includeSpeciesData: false,
            includeExpandedNetwork: false,
        }));
    }
}

beforeEach(() => {
    vi.clearAllMocks();

    localMocks.parseModelOrThrow.mockReturnValue(MODEL as any);
    localMocks.validateModel.mockReturnValue({ valid: true, summary: { errors: 0, warnings: 0 } } as any);

    bng3Mocks.getBng3NodeProvenance.mockResolvedValue({ bng3_commit: 'test', abi_version: 65536 });
    bng3Mocks.bng3NodeGenerateNetwork.mockResolvedValue({ speciesCount: 1, reactionCount: 1 });
    bng3Mocks.bng3NodeSimulate.mockResolvedValue(SIMULATION_RESULT as any);
    bng3Mocks.bng3NodeAnalyze.mockImplementation(async (analysis: string, _code?: string, options?: any) => {
        if (analysis === 'sobol') {
            return { results: [{ observable: 'Obs', firstOrder: [], totalOrder: [] }] };
        }
        if (analysis === 'fim') {
            return {
                parameterNames: options?.parameter_names ?? ['k'],
                eigenvalues: [1],
                eigenvectors: [[1]],
                conditionNumber: 1,
                unidentifiableParameters: [],
                nullspaceDim: 0,
            };
        }
        if (analysis === 'stiffness') {
            return { category: 'mild', rateDynamicRange: 1, features: [] };
        }
        return {};
    });

    localMocks.fitParameters.mockImplementation(async (config: any) => {
        await config.simulate({ k: 1.1 }, config.simulationOptions);
        return {
            bestParams: { k: 1 },
            sse: 0,
            evaluations: 1,
            converged: true,
            bestPrediction: [],
        } as any;
    });

    localMocks.profileLikelihood.mockImplementation(async (config: any) => {
        await config.simulate({ k: 1.1 });
        return {
            profiles: {},
            baselineSSR: 0,
            threshold: 3.84,
            dof: 1,
            nEvaluations: 1,
        } as any;
    });

    localMocks.sobolSensitivity.mockImplementation(async (config: any) => {
        await config.simulate({ k: 1.1 });
        return [];
    });

    localMocks.abcSMC.mockImplementation(async (config: any) => {
        await config.simulate({ k: 1.1 });
        return {
            particles: [],
            weights: [],
            summary: {},
            populations: 1,
            totalSimulations: 1,
            converged: true,
        } as any;
    });

    localMocks.parsePEtab.mockReturnValue({
        paramBounds: [{ name: 'k', min: 0.1, max: 2, initial: 1 }],
        measurements: [{ time: 1, observable: 'Obs', value: 4 }],
        conditions: [],
        observables: [],
        warnings: [],
    } as any);
});

describe('data-only simulation options', () => {
    it('overrides conflicting metadata requests without mutating the input', () => {
        const input = { method: 'ode', includeSpeciesData: true, includeExpandedNetwork: true };

        expect(withDataOnlySimulationOutput(input)).toEqual({
            method: 'ode',
            includeSpeciesData: false,
            includeExpandedNetwork: false,
        });
        expect(input).toEqual({
            method: 'ode',
            includeSpeciesData: true,
            includeExpandedNetwork: true,
        });
    });

    const handlerCases: Array<[string, () => Promise<unknown>]> = [
        ['compute_fim', () => handleComputeFim({ code: 'model', parameters: ['k'] })],
        ['identifiability_analysis', () => handleIdentifiability({
            code: 'model',
            parameters: ['k'],
            data: DATA,
            n_grid: 2,
        })],
        ['sobol_sensitivity', () => handleSobolSensitivity({
            code: 'model',
            parameters: [{ name: 'k', min: 0.1, max: 2 }],
            n_samples: 2,
            n_bootstrap: 2,
        })],
        ['bayesian_inference', () => handleBayesianInference({
            code: 'model',
            priors: [{ name: 'k', distribution: 'uniform', min: 0.1, max: 2 }],
            data: DATA,
            n_particles: 2,
            n_populations: 1,
        })],
        ['fit_parameters', () => handleFitParameters({
            code: 'model',
            parameters: { k: { min: 0.1, max: 2, initial: 1 } },
            data: DATA,
            max_iterations: 1,
        })],
        ['import_petab', () => handleImportPetab({
            code: 'model',
            petab_parameters: 'parameterId\tlowerBound\tupperBound\n',
            petab_measurements: 'observableId\ttime\tmeasurement\n',
            max_iterations: 1,
        })],
    ];

    for (const [name, runHandler] of handlerCases) {
        it(`${name} propagates lean options to its repeated simulator`, async () => {
            await runHandler();
            expectEverySimulationToBeDataOnly();
        });
    }

    it('exposes the profile optimizer evaluation bound to the analyzer', async () => {
        await handleIdentifiability({
            code: 'model',
            parameters: ['k'],
            data: DATA,
            n_grid: 2,
            max_reopt_eval: 7,
        });

        expect(localMocks.profileLikelihood).toHaveBeenCalledWith(expect.objectContaining({
            maxReoptEval: 7,
        }));
    });

    it('deep diagnosis uses lean output and BNG3 analyzers', async () => {
        await diagnoseModelDeep({ code: 'model', max_parameters: 1 });

        expect(bng3Mocks.bng3NodeAnalyze).toHaveBeenCalledWith('stiffness', 'model');
        expect(bng3Mocks.bng3NodeAnalyze).toHaveBeenCalledWith('fim', 'model', expect.any(Object));
        for (const [, options] of bng3Mocks.bng3NodeSimulate.mock.calls) {
            expect(options).toEqual(expect.objectContaining({
                includeSpeciesData: false,
                includeExpandedNetwork: false,
            }));
        }
    });
});
