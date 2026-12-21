import React, { useState, useMemo, useRef, useEffect } from 'react';
import { UMAP } from 'umap-js';
import {
    ScatterChart,
    Scatter,
    XAxis,
    YAxis,
    Tooltip,
    ResponsiveContainer,
    CartesianGrid
} from 'recharts';
import { BNGLModel, SimulationResults, SimulationOptions } from '../../types';
import { resolveSimulationControlDefaults } from '../SimulationControls';
import { resolveAutoMethod } from '../../services/bngl/simulationOptions';
import {
    bnglWorkerPool,
    isSharedEnsembleResultsHandle,
    materializeSharedSimulationResult,
    type SharedEnsembleResultsHandle,
} from '../../services/BnglWorkerPool';
import {
    buildTrajectoryFeatureMatrix,
    type TrajectoryNormalization,
    type TrajectoryRun,
} from '../../services/trajectoryEmbedding';
import { CHART_COLORS } from '../../src/utils/chartColors';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { TimeSeriesChart, TimeSeriesSeries } from '../charts/TimeSeriesChart';
import { toggleSetMember } from '../../services/collections';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createTrajectoryResultsExportDescriptor } from '../../services/resultsExport';

interface TrajectoryExplorerTabProps {
    model: BNGLModel | null;
    bnglText?: string;
    simulationOptions?: SimulationOptions | null;
    simulationMethod?: 'ode' | 'ssa' | 'pla' | 'psa' | 'nf' | 'nfsim';
}

type EnsembleMethod = 'ssa' | 'pla' | 'psa' | 'nf';

function resolveEnsembleMethodDefault(
    model: BNGLModel | null,
    simulationMethod?: 'ode' | 'ssa' | 'pla' | 'psa' | 'nf' | 'nfsim',
): EnsembleMethod {
    const candidate =
        simulationMethod === 'nf' || simulationMethod === 'nfsim'
            ? 'nf'
            : simulationMethod === 'ssa' || simulationMethod === 'pla' || simulationMethod === 'psa'
                ? simulationMethod
                : model
                    ? resolveAutoMethod(model, 'default')
                    : 'ssa';

    if (candidate === 'nf' || candidate === 'nfsim') return 'nf';
    if (candidate === 'ssa' || candidate === 'pla' || candidate === 'psa') return candidate;
    return 'ssa';
}

function resolveEnsembleHorizonDefaults(
    model: BNGLModel | null,
    method: EnsembleMethod,
    simulationOptions?: SimulationOptions | null,
): { tEnd: string; nSteps: string } {
    const modelDefaults = resolveSimulationControlDefaults(model, method);
    const hasMainTEnd =
        typeof simulationOptions?.t_end === 'number' &&
        Number.isFinite(simulationOptions.t_end) &&
        simulationOptions.t_end > 0;
    const hasMainNSteps =
        typeof simulationOptions?.n_steps === 'number' &&
        Number.isFinite(simulationOptions.n_steps) &&
        simulationOptions.n_steps >= 1;

    return {
        tEnd: hasMainTEnd ? String(simulationOptions!.t_end) : modelDefaults.tEnd,
        nSteps: hasMainNSteps ? String(Math.floor(simulationOptions!.n_steps!)) : modelDefaults.nSteps,
    };
}

interface RunData {
    id: number;
}

type EmbeddingSelectionMode = 'custom' | 'chart';

const UMAP_RANDOM_SEED = 0x4d595df4;

const createSeededRandom = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
        state = (1664525 * state + 1013904223) >>> 0;
        return state / 0x100000000;
    };
};

const getTrajectoryRuns = (
    results: SimulationResults[] | SharedEnsembleResultsHandle | null,
    observableNames: readonly string[]
): TrajectoryRun[] => {
    if (!results) return [];

    if (isSharedEnsembleResultsHandle(results)) {
        const columnIndices = new Map(results.headers.map((header, index) => [header, index]));
        const runStride = results.rowCount * results.columnCount;

        return Array.from({ length: results.runCount }, (_, runIndex) => {
            const values: Record<string, number[]> = {};
            const runOffset = runIndex * runStride;

            for (const name of observableNames) {
                const columnIndex = columnIndices.get(name);
                values[name] = Array.from({ length: results.rowCount }, (_, rowIndex) => {
                    if (columnIndex === undefined) return Number.NaN;
                    return results.values[runOffset + rowIndex * results.columnCount + columnIndex];
                });
            }

            return { observables: values };
        });
    }

    return results.map(result => ({
        observables: Object.fromEntries(observableNames.map(name => [
            name,
            result.data.map(row => typeof row[name] === 'number' ? row[name] : Number.NaN),
        ])),
    }));
};

export interface TrajectoryExplorerValidation {
    ensembleSize?: string;
    tEnd?: string;
    nSteps?: string;
    seed?: string;
    utl?: string;
    poplevel?: string;
}

export function validateTrajectoryExplorerConfig(input: {
    ensembleSize: string;
    tEnd: string;
    nSteps: string;
    method: EnsembleMethod;
    seed: string;
    utl: string;
    poplevel: string;
}): TrajectoryExplorerValidation {
    const errors: TrajectoryExplorerValidation = {};

    const trimmedSize = input.ensembleSize.trim();
    const parsedSize = Number(trimmedSize);
    if (!trimmedSize || !Number.isFinite(parsedSize) || !Number.isInteger(parsedSize) || parsedSize < 1 || parsedSize > 1000) {
        errors.ensembleSize = 'Enter a whole number of trajectories between 1 and 1000 (e.g., 50).';
    }

    const trimmedTEnd = input.tEnd.trim();
    const parsedTEnd = Number(trimmedTEnd);
    if (!trimmedTEnd || !Number.isFinite(parsedTEnd) || parsedTEnd <= 0) {
        errors.tEnd = 'Enter an end time greater than 0 (e.g., 10).';
    }

    const trimmedSteps = input.nSteps.trim();
    const parsedSteps = Number(trimmedSteps);
    if (!trimmedSteps || !Number.isFinite(parsedSteps) || !Number.isInteger(parsedSteps) || parsedSteps < 1 || parsedSteps > 100000) {
        errors.nSteps = 'Enter a whole number of output steps between 1 and 100000 (e.g., 200).';
    }

    const trimmedSeed = input.seed.trim();
    if (trimmedSeed) {
        const parsedSeed = Number(trimmedSeed);
        if (!Number.isFinite(parsedSeed) || !Number.isInteger(parsedSeed) || parsedSeed < 0) {
            errors.seed = 'Random seed must be a non-negative whole number (or leave blank for random).';
        }
    }

    if (input.method === 'nf' && input.utl.trim()) {
        const parsedUtl = Number(input.utl.trim());
        if (!Number.isFinite(parsedUtl) || !Number.isInteger(parsedUtl) || parsedUtl < 1) {
            errors.utl = 'UTL must be a whole number of at least 1 (or leave blank for auto).';
        }
    }

    if (input.method === 'psa' && input.poplevel.trim()) {
        const parsedPop = Number(input.poplevel.trim());
        if (!Number.isFinite(parsedPop) || parsedPop <= 0) {
            errors.poplevel = 'Pop Level must be a positive number (e.g., 100).';
        }
    }

    return errors;
}

export const TrajectoryExplorerTab: React.FC<TrajectoryExplorerTabProps> = ({
    model,
    bnglText,
    simulationOptions,
    simulationMethod,
}) => {
    const initialMethod = resolveEnsembleMethodDefault(model, simulationMethod);
    const initialHorizon = resolveEnsembleHorizonDefaults(model, initialMethod, simulationOptions);
    const [ensembleSizeInput, setEnsembleSizeInput] = useState('50');
    const [method, setMethod] = useState<EnsembleMethod>(initialMethod);
    const [tEnd, setTEnd] = useState(initialHorizon.tEnd);
    const [nSteps, setNSteps] = useState(initialHorizon.nSteps);
    const [prevSync, setPrevSync] = useState({ model, simulationOptions, simulationMethod });
    const [seed, setSeed] = useState('');
    const [utl, setUtl] = useState('');
    const [poplevel, setPoplevel] = useState('100');

    if (
        prevSync.model !== model ||
        prevSync.simulationOptions !== simulationOptions ||
        prevSync.simulationMethod !== simulationMethod
    ) {
        const nextMethod =
            prevSync.model !== model || prevSync.simulationMethod !== simulationMethod
                ? resolveEnsembleMethodDefault(model, simulationMethod)
                : method;
        const nextHorizon = resolveEnsembleHorizonDefaults(model, nextMethod, simulationOptions);
        setPrevSync({ model, simulationOptions, simulationMethod });
        setMethod(nextMethod);
        setTEnd(nextHorizon.tEnd);
        setNSteps(nextHorizon.nSteps);
    }
    const [ensembleResults, setEnsembleResults] = useState<SimulationResults[] | SharedEnsembleResultsHandle | null>(null);
    const [runs, setRuns] = useState<RunData[]>([]);
    const [isSimulating, setIsSimulating] = useState(false);
    const [progress, setProgress] = useState(0);
    const [selectedRunIdx, setSelectedRunIdx] = useState<number | null>(null);
    const [visibleObservables, setVisibleObservables] = useState<Set<string>>(new Set());
    const [embeddingObservables, setEmbeddingObservables] = useState<Set<string>>(new Set());
    const [embeddingSelectionMode, setEmbeddingSelectionMode] = useState<EmbeddingSelectionMode>('custom');
    const [observableWeights, setObservableWeights] = useState<Record<string, number>>({});
    const [embeddingNormalization, setEmbeddingNormalization] = useState<TrajectoryNormalization>('robust');
    const [error, setError] = useState<string | null>(null);
    const [ensembleModelSource, setEnsembleModelSource] = useState<string | null>(null);
    const [ensembleExportSettings, setEnsembleExportSettings] = useState<Record<string, unknown> | null>(null);

    const abortControllerRef = useRef<AbortController | null>(null);
    const [prevModel, setPrevModel] = useState<BNGLModel | null>(model);

    if (prevModel !== model) {
        setPrevModel(model);
        setEnsembleResults(null);
        setRuns([]);
        setSelectedRunIdx(null);
        setVisibleObservables(new Set());
        setEmbeddingObservables(new Set());
        setObservableWeights({});
        setError(null);
        setEnsembleModelSource(null);
        setEnsembleExportSettings(null);
        setProgress(0);
        setIsSimulating(false);
    }

    useEffect(() => {
        return () => {
            abortControllerRef.current?.abort();
            abortControllerRef.current = null;
        };
    }, [model]);

    const validationErrors = useMemo(
        () => validateTrajectoryExplorerConfig({
            ensembleSize: ensembleSizeInput,
            tEnd,
            nSteps,
            method,
            seed,
            utl,
            poplevel,
        }),
        [ensembleSizeInput, tEnd, nSteps, method, seed, utl, poplevel],
    );
    const validationMessages = Object.values(validationErrors).filter((msg): msg is string => Boolean(msg));
    const hasValidationError = validationMessages.length > 0;

    const runEnsemble = async () => {
        if (!model || hasValidationError) return;

        const ensembleSize = Number(ensembleSizeInput.trim());
        const parsedTEnd = Number(tEnd.trim());
        const parsedNSteps = Number(nSteps.trim());

        setIsSimulating(true);
        setProgress(0);
        setError(null);
        setSelectedRunIdx(null);
        setEnsembleResults(null);
        setRuns([]);
        setVisibleObservables(new Set());
        setEmbeddingObservables(new Set());
        setObservableWeights({});
        setEnsembleModelSource(null);
        setEnsembleExportSettings(null);

        const controller = new AbortController();
        abortControllerRef.current = controller;

        try {
            const options: SimulationOptions = {
                method,
                t_end: parsedTEnd,
                n_steps: parsedNSteps,
                includeInfluence: false, // Disable DIN for maximum speed in explorer
                includeSpeciesData: false,
                includeExpandedNetwork: false,
                // Stochastic seed (SSA, PLA, PSA, NFsim)
                ...(seed.trim() ? { seed: Number(seed.trim()) } : {}),
                // NFsim-specific
                ...(method === 'nf' && utl.trim() ? { utl: Number(utl.trim()) } : {}),
                // PSA-specific
                ...(method === 'psa' ? { poplevel: poplevel.trim() ? Number(poplevel.trim()) : 100 } : {}),
            };

            // Run parallel ensemble using worker pool with original BNGL source + AbortSignal
            const sourceAwareModel = bnglText
                ? { ...model, bnglSource: bnglText }
                : model;
            const ensembleResults = await bnglWorkerPool.runEnsemble(
                sourceAwareModel,
                options,
                ensembleSize,
                (completed) => setProgress(Math.round((completed / ensembleSize) * 100)),
                controller.signal,
            );

            if (controller.signal.aborted) {
                return;
            }

            const runCount = isSharedEnsembleResultsHandle(ensembleResults)
                ? ensembleResults.runCount
                : ensembleResults.length;

            const results: RunData[] = Array.from({ length: runCount }, (_, i) => ({
                id: i,
            }));
            const resultObservables = (isSharedEnsembleResultsHandle(ensembleResults)
                ? ensembleResults.headers
                : (ensembleResults[0]?.headers ?? [])
            ).filter(header => header !== 'time');

            setEnsembleResults(ensembleResults);
            setEnsembleModelSource(bnglText || null);
            setEnsembleExportSettings({
                method,
                ensembleSize,
                tEnd: options.t_end,
                nSteps: options.n_steps,
                ...(method === 'nf' && utl ? { utl: parseInt(utl) } : {}),
                ...(method === 'psa' ? { poplevel: poplevel ? parseInt(poplevel) : 100 } : {}),
            });
            setProgress(100);
            setVisibleObservables(new Set(resultObservables.slice(0, 10)));
            setEmbeddingObservables(new Set(resultObservables));
            setObservableWeights(Object.fromEntries(resultObservables.map(name => [name, 1])));
            setRuns(results);
        } catch (err: any) {
            if (!controller.signal.aborted && err?.name !== 'AbortError') {
                console.error('Ensemble failed:', err);
                setError(err?.message || String(err) || 'Simulation failed');
            }
        } finally {
            if (abortControllerRef.current === controller) {
                setIsSimulating(false);
                abortControllerRef.current = null;
            }
        }
    };

    const cancelEnsemble = () => {
        abortControllerRef.current?.abort();
        setIsSimulating(false);
    };

    // Prepare line chart data: current run + average if possible
    const chartData = useMemo(() => {
        if (selectedRunIdx === null || !runs[selectedRunIdx] || !ensembleResults) return [];
        const selectedResult = isSharedEnsembleResultsHandle(ensembleResults)
            ? materializeSharedSimulationResult(ensembleResults, selectedRunIdx)
            : ensembleResults[selectedRunIdx];
        const selectedData = selectedResult?.data ?? [];

        return selectedData.map((row, i) => {
            const entry: any = { time: row.time ?? i };
            Object.keys(row).forEach(key => {
                if (key !== 'time') entry[key] = row[key];
            });
            return entry;
        });
    }, [selectedRunIdx, runs, ensembleResults]);

    const chartTimeDomain = useMemo<[number, number] | undefined>(() => {
        if (chartData.length === 0) return undefined;
        const firstTime = Number(chartData[0]?.time ?? 0);
        const lastTime = Number(chartData[chartData.length - 1]?.time ?? firstTime);
        if (!Number.isFinite(firstTime) || !Number.isFinite(lastTime)) return undefined;
        return [firstTime, lastTime];
    }, [chartData]);

    const observables = useMemo(() => {
        if (!ensembleResults) return [];
        const headers = isSharedEnsembleResultsHandle(ensembleResults)
            ? ensembleResults.headers
            : (ensembleResults[0]?.headers ?? []);
        return headers.filter(h => h !== 'time');
    }, [ensembleResults]);

    // Metadata for the TimeSeriesChart series
    const chartSeries = useMemo<TimeSeriesSeries[]>(() => {
        return observables.map((obs, i) => ({
            name: obs,
            color: CHART_COLORS[i % CHART_COLORS.length]
        }));
    }, [observables]);

    const trajectoryRuns = useMemo(
        () => getTrajectoryRuns(ensembleResults, observables),
        [ensembleResults, observables]
    );

    const embeddingObservableNames = useMemo(() => {
        if (embeddingSelectionMode === 'chart') {
            return observables.filter(name => visibleObservables.has(name));
        }

        return observables.filter(name => (
            embeddingObservables.has(name) && (observableWeights[name] ?? 1) > 0
        ));
    }, [embeddingObservables, embeddingSelectionMode, observableWeights, observables, visibleObservables]);

    const embeddingWeights = embeddingSelectionMode === 'chart' ? undefined : observableWeights;

    const embeddingState = useMemo(() => {
        const runCount = ensembleResults
            ? (isSharedEnsembleResultsHandle(ensembleResults) ? ensembleResults.runCount : ensembleResults.length)
            : 0;

        if (runCount <= 3) return { coordinates: [] as Array<[number, number] | undefined>, error: null };

        const featureResult = buildTrajectoryFeatureMatrix(trajectoryRuns, {
            observableNames: embeddingObservableNames,
            observableWeights: embeddingWeights,
            normalization: embeddingNormalization,
        });

        if (featureResult.matrix.length === 0 || featureResult.matrix[0]?.length === 0) {
            return { coordinates: [] as Array<[number, number] | undefined>, error: null };
        }

        try {
            const umap = new UMAP({
                nComponents: 2,
                nNeighbors: Math.min(runCount - 1, 15),
                minDist: 0.1,
                random: createSeededRandom(UMAP_RANDOM_SEED),
            });
            const embedding = umap.fit(featureResult.matrix);
            const coordinates: Array<[number, number] | undefined> = embedding.map(point => (
                point ? [point[0], point[1]] : undefined
            ));
            return { coordinates, error: null };
        } catch (err) {
            return {
                coordinates: [],
                error: err instanceof Error ? err.message : String(err),
            };
        }
    }, [
        embeddingNormalization,
        embeddingObservableNames,
        embeddingWeights,
        ensembleResults,
        trajectoryRuns,
    ]);

    const toggleObservable = (name: string) => {
        setVisibleObservables(current => toggleSetMember(current, name));
    };

    const isolateObservable = (name: string) => {
        setVisibleObservables(current => (
            current.size === 1 && current.has(name)
                ? new Set(observables)
                : new Set([name])
        ));
    };

    const toggleEmbeddingObservable = (name: string) => {
        setEmbeddingObservables(current => toggleSetMember(current, name));
    };

    const setObservableWeight = (name: string, value: number) => {
        setObservableWeights(current => ({ ...current, [name]: value }));
    };

    const embeddingReady = runs.length > 3
        && embeddingState.coordinates.length === runs.length
        && embeddingState.coordinates.every(coordinate => coordinate !== undefined);

    const trajectoryExportDescriptor = useMemo(() => {
        if (!ensembleResults) return null;
        const runCount = isSharedEnsembleResultsHandle(ensembleResults)
            ? ensembleResults.runCount
            : ensembleResults.length;
        return createTrajectoryResultsExportDescriptor({
            runCount,
            getRun: (index) => isSharedEnsembleResultsHandle(ensembleResults)
                ? materializeSharedSimulationResult(ensembleResults, index)
                : ensembleResults[index],
            modelSource: ensembleModelSource,
            settings: {
                ...(ensembleExportSettings ?? {}),
                embeddingSelectionMode,
                embeddingObservables: embeddingObservableNames,
                embeddingWeights,
                embeddingNormalization,
            },
            selectedRunIndex: selectedRunIdx,
            embedding: {
                coordinates: embeddingState.coordinates,
                observableNames: embeddingObservableNames,
                observableWeights: embeddingWeights,
                normalization: embeddingNormalization,
                selectionMode: embeddingSelectionMode,
            },
        });
    }, [
        embeddingNormalization,
        embeddingObservableNames,
        embeddingSelectionMode,
        embeddingState.coordinates,
        embeddingWeights,
        ensembleExportSettings,
        ensembleModelSource,
        ensembleResults,
        selectedRunIdx,
    ]);

    return (
        <div className="h-full flex flex-col space-y-4">
            {/* Control Bar */}
            <Card className="p-4 bg-slate-50 dark:bg-slate-900/50 border-dashed border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-6">
                    <div className="flex items-center gap-3">
                        <label htmlFor="te-ensemble-size" className="text-sm font-semibold text-slate-700 dark:text-slate-300">Ensemble Size</label>
                        <input
                            id="te-ensemble-size"
                            type="number"
                            min={1}
                            max={1000}
                            step={1}
                            value={ensembleSizeInput}
                            onChange={(e) => setEnsembleSizeInput(e.target.value)}
                            disabled={isSimulating}
                            aria-invalid={Boolean(validationErrors.ensembleSize) || undefined}
                            className={`w-20 rounded-md border bg-white dark:bg-slate-800 px-2 py-1 text-sm text-center ${
                                validationErrors.ensembleSize
                                    ? 'border-red-400 dark:border-red-600'
                                    : 'border-slate-200 dark:border-slate-700'
                            }`}
                        />
                    </div>

                    <div className="flex items-center gap-3">
                        <label htmlFor="te-method" className="text-sm font-semibold text-slate-700 dark:text-slate-300">Method</label>
                        <select
                            id="te-method"
                            value={method}
                            onChange={(e) => setMethod(e.target.value as 'ssa' | 'pla' | 'psa' | 'nf')}
                            disabled={isSimulating}
                            aria-label="Simulation Method"
                            className="rounded-md border border-slate-200 dark:border-slate-700 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-indigo-500/20"
                        >
                            <option value="ssa">Gillespie (SSA)</option>
                            <option value="pla">Partitioned Leaping (PLA)</option>
                            <option value="psa">Partial Scaling (PSA)</option>
                            <option value="nf">Network-Free (NFsim)</option>
                        </select>
                    </div>

                    <div className="flex items-center gap-2">
                        <label
                            htmlFor="te-t-end"
                            className="text-sm font-semibold text-slate-700 dark:text-slate-300"
                            title="Simulation end time (defaults to the active experiment or model action horizon)"
                        >
                            T End
                        </label>
                        <input
                            id="te-t-end"
                            type="number"
                            inputMode="decimal"
                            min={0}
                            step="any"
                            value={tEnd}
                            onChange={(e) => setTEnd(e.target.value)}
                            disabled={isSimulating}
                            aria-invalid={Boolean(validationErrors.tEnd) || undefined}
                            className={`w-24 rounded-md border bg-white dark:bg-slate-900 px-2 py-1 text-sm text-center ${
                                validationErrors.tEnd
                                    ? 'border-red-400 dark:border-red-600'
                                    : 'border-slate-200 dark:border-slate-700'
                            }`}
                        />
                    </div>

                    <div className="flex items-center gap-2">
                        <label
                            htmlFor="te-n-steps"
                            className="text-sm font-semibold text-slate-700 dark:text-slate-300"
                            title="Number of output time intervals"
                        >
                            Steps
                        </label>
                        <input
                            id="te-n-steps"
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={100000}
                            step={1}
                            value={nSteps}
                            onChange={(e) => setNSteps(e.target.value)}
                            disabled={isSimulating}
                            aria-invalid={Boolean(validationErrors.nSteps) || undefined}
                            className={`w-20 rounded-md border bg-white dark:bg-slate-900 px-2 py-1 text-sm text-center ${
                                validationErrors.nSteps
                                    ? 'border-red-400 dark:border-red-600'
                                    : 'border-slate-200 dark:border-slate-700'
                            }`}
                        />
                    </div>

                    {/* Seed input for stochastic methods */}
                    {(method === 'ssa' || method === 'pla' || method === 'psa') && (
                        <div className="flex items-center gap-2">
                            <label
                                htmlFor="te-seed-stochastic"
                                className="text-sm text-slate-600 dark:text-slate-400 cursor-help"
                                title="Random seed for reproducible stochastic simulations. Leave empty for a random seed each run."
                            >
                                Seed
                            </label>
                            <input
                                id="te-seed-stochastic"
                                type="number"
                                value={seed}
                                onChange={(e) => setSeed(e.target.value)}
                                disabled={isSimulating}
                                placeholder="Random"
                                className="w-24 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center"
                            />
                        </div>
                    )}

                    {/* PSA-specific: poplevel */}
                    {method === 'psa' && (
                        <div className="flex items-center gap-2">
                            <label
                                htmlFor="te-pop-level"
                                className="text-sm text-slate-600 dark:text-slate-400 cursor-help"
                                title="Population threshold: species above this count use scaled propensities (ODE-like), below use exact SSA. Default: 100."
                            >
                                Pop Level
                            </label>
                            <input
                                id="te-pop-level"
                                type="number"
                                value={poplevel}
                                onChange={(e) => setPoplevel(e.target.value)}
                                disabled={isSimulating}
                                placeholder="100"
                                className="w-20 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center"
                            />
                        </div>
                    )}

                    {/* NFsim-specific: UTL and seed */}
                    {method === 'nf' && (
                        <>
                            <div className="flex items-center gap-2">
                                <label
                                    htmlFor="te-utl"
                                    className="text-sm text-slate-600 dark:text-slate-400 cursor-help"
                                    title="Universal Traversal Limit: controls pattern matching depth. Higher values allow more complex patterns but may slow simulation. Leave empty for auto."
                                >
                                    UTL
                                </label>
                                <input
                                    id="te-utl"
                                    type="number"
                                    value={utl}
                                    onChange={(e) => setUtl(e.target.value)}
                                    disabled={isSimulating}
                                    placeholder="Auto"
                                    className="w-20 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center"
                                />
                            </div>
                            <div className="flex items-center gap-2">
                                <label
                                    htmlFor="te-seed-nf"
                                    className="text-sm text-slate-600 dark:text-slate-400 cursor-help"
                                    title="Random seed for reproducible stochastic simulations. Leave empty for a random seed each run."
                                >
                                    Seed
                                </label>
                                <input
                                    id="te-seed-nf"
                                    type="number"
                                    value={seed}
                                    onChange={(e) => setSeed(e.target.value)}
                                    disabled={isSimulating}
                                    placeholder="Random"
                                    className="w-24 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:bg-slate-800 px-2 py-1 text-sm text-center"
                                />
                            </div>
                        </>
                    )}

                    <div className="flex items-center gap-2">
                        {!isSimulating ? (
                            <Button
                                onClick={runEnsemble}
                                disabled={!model || hasValidationError}
                                title={hasValidationError ? validationMessages[0] : undefined}
                                className="bg-indigo-600 hover:bg-indigo-500 text-white min-w-[140px]"
                            >
                                ☄️ Run Ensemble
                            </Button>
                        ) : (
                            <Button
                                onClick={cancelEnsemble}
                                variant="secondary"
                                className="text-red-500"
                            >
                                Stop ({progress}%)
                            </Button>
                        )}
                        {trajectoryExportDescriptor && (
                            <ResultsExportControl descriptor={trajectoryExportDescriptor} className="min-w-[110px] px-3 py-2" />
                        )}
                    </div>

                    {isSimulating && (
                        <div className="flex-1 flex items-center gap-3">
                            <div className="flex-1 bg-slate-200 dark:bg-slate-700 rounded-full h-1.5 overflow-hidden">
                                <div
                                    className="bg-indigo-500 h-full transition-all duration-300"
                                    style={{ width: `${progress}%` }}
                                />
                            </div>
                        </div>
                    )}

                    {error && <div className="text-sm text-red-500 font-medium" role="alert">⚠️ {error}</div>}
                </div>
                {hasValidationError && (
                    <div
                        role="alert"
                        className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300"
                    >
                        {validationMessages.join(' ')}
                    </div>
                )}
            </Card>

            {ensembleResults && observables.length > 0 && (
                <Card className="p-4 bg-white dark:bg-slate-900/60 border-slate-200 dark:border-slate-800">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                        <div>
                            <h4 className="text-sm font-bold text-slate-800 dark:text-slate-200">UMAP inputs</h4>
                            <p className="mt-1 max-w-2xl text-xs text-slate-500 dark:text-slate-400">
                                Choose which observables define similarity between runs. Time is used only to order each
                                trajectory, never as a feature.
                            </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                            <label htmlFor="te-embedding-source" className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                                Inputs
                            </label>
                            <select
                                id="te-embedding-source"
                                value={embeddingSelectionMode}
                                onChange={(event) => setEmbeddingSelectionMode(event.target.value as EmbeddingSelectionMode)}
                                className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                            >
                                <option value="custom">Custom selection (recommended)</option>
                                <option value="chart">Chart-visible observables (minimal correction)</option>
                            </select>
                            <label htmlFor="te-embedding-scaling" className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                                Scaling
                            </label>
                            <select
                                id="te-embedding-scaling"
                                value={embeddingNormalization}
                                onChange={(event) => setEmbeddingNormalization(event.target.value as TrajectoryNormalization)}
                                className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                            >
                                <option value="robust">Robust + balanced (recommended)</option>
                                <option value="zscore">Z-score + balanced</option>
                                <option value="raw">Raw values (legacy, scale-sensitive)</option>
                            </select>
                        </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Button
                            variant="ghost"
                            className="px-2 py-1 text-xs"
                            onClick={() => embeddingSelectionMode === 'chart'
                                ? setVisibleObservables(new Set(observables))
                                : setEmbeddingObservables(new Set(observables))}
                        >
                            Select all
                        </Button>
                        <Button
                            variant="ghost"
                            className="px-2 py-1 text-xs"
                            onClick={() => embeddingSelectionMode === 'chart'
                                ? setVisibleObservables(new Set())
                                : setEmbeddingObservables(new Set())}
                        >
                            Clear all
                        </Button>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                            {embeddingObservableNames.length} of {observables.length} observables active
                            {embeddingState.error ? ' · map unavailable' : ''}
                        </span>
                    </div>

                    <div className="mt-3 grid max-h-48 grid-cols-1 gap-1 overflow-y-auto rounded-md border border-slate-100 p-2 dark:border-slate-800 sm:grid-cols-2 lg:grid-cols-3">
                        {observables.map(name => {
                            const isSelected = embeddingSelectionMode === 'chart'
                                ? visibleObservables.has(name)
                                : embeddingObservables.has(name);
                            const weight = observableWeights[name] ?? 1;

                            return (
                                <div key={name} className="flex min-w-0 items-center gap-2 rounded px-2 py-1 hover:bg-slate-50 dark:hover:bg-slate-800/70">
                                    <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                                        <input
                                            type="checkbox"
                                            checked={isSelected}
                                            disabled={embeddingSelectionMode === 'chart'}
                                            onChange={() => toggleEmbeddingObservable(name)}
                                            aria-label={`Use ${name} in UMAP`}
                                            className="accent-indigo-600"
                                        />
                                        <span className="truncate" title={name}>{name}</span>
                                    </label>
                                    <label className="flex w-24 items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400" title="Relative contribution of this observable">
                                        <span aria-hidden="true">w</span>
                                        <input
                                            type="range"
                                            min="0"
                                            max="3"
                                            step="0.25"
                                            value={weight}
                                            disabled={embeddingSelectionMode === 'chart'}
                                            onChange={(event) => setObservableWeight(name, Number(event.target.value))}
                                            aria-label={`Relative UMAP weight for ${name}`}
                                            className="min-w-0 flex-1 accent-indigo-600"
                                        />
                                        <span className="w-6 text-right tabular-nums">{weight.toFixed(2)}</span>
                                    </label>
                                </div>
                            );
                        })}
                    </div>

                    <p className="mt-2 text-[10px] italic text-slate-500 dark:text-slate-400">
                        Robust scaling uses the ensemble median and IQR, then gives each selected observable equal total
                        contribution across sampled time points. In chart-visible mode, toggling the trajectory legend
                        changes the map inputs.
                    </p>
                </Card>
            )}

            {!runs.length && !isSimulating && (
                <div className="flex-1 flex items-center justify-center p-12 text-center bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-900/10 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                    <div className="max-w-md space-y-4">
                        <div className="text-5xl opacity-40">🌊</div>
                        <h3 className="text-xl font-bold text-slate-700 dark:text-slate-200">Trajectory Landscape</h3>
                        <p className="text-slate-500 dark:text-slate-400 text-sm">
                            Generate an ensemble of stochastic simulations to explore how different runs cluster.
                            Identify bi-modality or high-variance behaviors that are hidden in ODE simulations.
                        </p>
                    </div>
                </div>
            )}

            {runs.length > 0 && (
                <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-6 min-h-0 pb-6">
                    {/* UMAP Plot */}
                    <Card className="p-6 flex flex-col min-h-[500px]">
                        <h4 className="text-sm font-bold text-slate-800 dark:text-slate-200 mb-6 flex items-center gap-2">
                            🛰️ Trajectory Clusters (UMAP)
                            <span className="font-normal text-xs text-slate-500 dark:text-slate-400 ml-auto">
                                {embeddingObservableNames.length} input{embeddingObservableNames.length === 1 ? '' : 's'}
                            </span>
                        </h4>
                        <div className="flex-1 min-h-0">
                            {embeddingReady ? <ResponsiveContainer width="100%" height="100%">
                                <ScatterChart 
                                    margin={{ top: 20, right: 20, bottom: 20, left: 20 }}
                                    style={{ pointerEvents: 'auto' }}
                                >
                                    <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                                    <XAxis type="number" dataKey="x" hide domain={['auto', 'auto']} />
                                    <YAxis type="number" dataKey="y" hide domain={['auto', 'auto']} />
                                    <Tooltip
                                        cursor={false}
                                        wrapperStyle={{ pointerEvents: 'none', zIndex: 1000 }}
                                        content={({ active, payload }) => {
                                            if (active && payload && payload.length) {
                                                const data = payload[0].payload;
                                                return (
                                                    <div className="bg-white dark:bg-slate-900 p-2 border border-slate-200 dark:border-slate-800 rounded shadow-lg text-[10px] pointer-events-none">
                                                        <div className="font-bold text-indigo-500">Run #{data.id}</div>
                                                        <div className="text-slate-500 dark:text-slate-400">Click to view trajectory</div>
                                                    </div>
                                                );
                                            }
                                            return null;
                                        }}
                                    />
                                    <Scatter
                                        data={runs.map((run, i) => ({
                                            id: run.id,
                                            x: embeddingState.coordinates[i]?.[0] ?? 0,
                                            y: embeddingState.coordinates[i]?.[1] ?? 0,
                                            index: i,
                                        }))}
                                        shape={(props: any) => {
                                            const { cx, cy, payload } = props;
                                            const isSelected = selectedRunIdx === payload.index;
                                            return (
                                                <g
                                                    key={`p-${payload.index}`}
                                                    role="button"
                                                    tabIndex={0}
                                                    aria-label={`Run #${payload.id}: click to view trajectory`}
                                                    style={{ cursor: 'pointer', pointerEvents: 'all' }}
                                                    onPointerDown={(e) => {
                                                        e.stopPropagation();
                                                        setSelectedRunIdx(payload.index);
                                                    }}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter' || e.key === ' ') {
                                                            e.preventDefault();
                                                            setSelectedRunIdx(payload.index);
                                                        }
                                                    }}
                                                >
                                                    {/* Enhanced hit area */}
                                                    <circle cx={cx} cy={cy} r={15} fill="transparent" />
                                                    <circle
                                                        cx={cx}
                                                        cy={cy}
                                                        r={isSelected ? 7 : 5}
                                                        fill={isSelected ? '#4f46e5' : '#64748b'}
                                                        fillOpacity={isSelected ? 1 : 0.7}
                                                        stroke={isSelected ? '#c7d2fe' : 'white'}
                                                        strokeWidth={isSelected ? 3 : 1}
                                                        style={{ pointerEvents: 'none' }}
                                                    />
                                                </g>
                                            );
                                        }}
                                        isAnimationActive={false}
                                    />
                                </ScatterChart>
                            </ResponsiveContainer> : (
                                <div className="h-full flex flex-col items-center justify-center px-8 text-center text-sm text-slate-500 dark:text-slate-400">
                                    <div className="text-3xl mb-3">{embeddingState.error ? '⚠️' : '🧩'}</div>
                                    <p>
                                        {embeddingState.error
                                            ? `Unable to build the trajectory map: ${embeddingState.error}`
                                            : embeddingObservableNames.length === 0
                                                ? 'Select at least one observable to build the map.'
                                                : 'A trajectory map needs at least four completed runs.'}
                                    </p>
                                </div>
                            )}
                        </div>
                        <div className="mt-3 px-1">
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 italic">
                                Distance represents similarity in normalized time-series dynamics across the active inputs.
                            </p>
                        </div>
                    </Card>

                    {/* Line Chart */}
                    <Card className="p-6 flex flex-col min-h-[500px]">
                        <div className="mb-6 flex items-center justify-between">
                            <h4 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2">
                                📈 {selectedRunIdx !== null ? `Trajectory Overview: Run #${runs[selectedRunIdx].id}` : 'Select a run in the map'}
                            </h4>
                            {selectedRunIdx !== null && (
                            <button
                                onClick={() => setSelectedRunIdx(null)}
                                aria-label="Clear selected run"
                                className="text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 px-2 py-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
                            >
                                Clear Selection
                            </button>
                            )}
                        </div>
                        <div className="flex-1 min-h-0">
                            {selectedRunIdx !== null ? (
                                <TimeSeriesChart
                                    data={chartData}
                                    series={chartSeries}
                                    visibleSeries={visibleObservables}
                                    onSeriesToggle={toggleObservable}
                                    onSeriesIsolate={isolateObservable}
                                    xAxisDomain={chartTimeDomain}
                                />
                            ) : (
                                <div className="h-full flex flex-col items-center justify-center opacity-30 text-slate-400 italic text-sm text-center">
                                    <div className="text-4xl mb-4">🖱️</div>
                                    <p>Click a point in the cluster map to see its specific trajectory</p>
                                </div>
                            )}
                        </div>
                    </Card>
                </div>
            )}
        </div>
    );
};
