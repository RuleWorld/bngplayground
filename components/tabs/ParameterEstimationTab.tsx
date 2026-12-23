import { secureRandom } from "../../src/utils/secureRandom";
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BNGLModel } from '../../types';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { Card } from '../ui/Card';
import { DataTable } from '../ui/DataTable';
import { EmptyState } from '../ui/EmptyState';
import { StatusMessage } from '../ui/StatusMessage';
import { CHART_COLORS } from '../../src/utils/chartColors';
import { TimeSeriesChart, TimeSeriesSeries } from '../charts/TimeSeriesChart';
import { checkBounds, fitDiagnostics, parameterRange, validateFit } from '../../services/analysis/fitDiagnostics';
import { observationMatrix, parseExperimentalData, ExperimentalDataPoint } from '../../src/services/data/experimentalData';
import type { FitAlgorithm } from '../../services/optimization/paramFitter';
import { bnglService } from '../../services/bnglService';
import { getRegisteredModelSource } from '../../services/modelSourceRegistry';
import { formatValue } from '../../src/utils/formatValue';
import { parsePEtab, parsePEtabCombined } from '../../services/bngl/petabImport';
import { toggleSetMember } from '../../services/collections';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor, createTextArtifact } from '../../services/resultsExport';
import { toCsvTable } from '../../src/utils/download';

type PetabFileKey = 'parameters' | 'measurements' | 'conditions' | 'observables' | 'problem';

interface ParameterEstimationTabProps {
  model: BNGLModel | null;
  bnglText?: string;
}

interface ParameterPrior {
  name: string;
  mean: number;
  min: number;
  max: number;
}

interface ParameterPriorDraft {
  name: string;
  mean: string;
  min: string;
  max: string;
}

interface ParameterEstimationValidationInput {
  importMode: 'csv' | 'petab';
  nIterations: string;
  priorDrafts: ParameterPriorDraft[];
  petabError?: string | null;
}

interface ParameterEstimationValidationResult {
  isValid: boolean;
  errors: string[];
  budgetError?: string;
  priorErrors: Record<string, { mean?: string; min?: string; max?: string }>;
}

export function validateParameterEstimationConfig(
  input: ParameterEstimationValidationInput,
): ParameterEstimationValidationResult {
  const errors: string[] = [];
  const priorErrors: Record<string, { mean?: string; min?: string; max?: string }> = {};
  let budgetError: string | undefined;

  const budgetTrim = input.nIterations.trim();
  const maxEval = budgetTrim === '' ? NaN : Number(budgetTrim);
  if (!Number.isInteger(maxEval) || maxEval < 50 || maxEval > 5000) {
    budgetError = 'Evaluation budget must be a whole number between 50 and 5000.';
    errors.push(budgetError);
  }

  if (input.importMode === 'csv') {
    for (const draft of input.priorDrafts) {
      const meanTrim = draft.mean.trim();
      const minTrim = draft.min.trim();
      const maxTrim = draft.max.trim();
      const meanVal = meanTrim === '' ? NaN : Number(meanTrim);
      const minVal = minTrim === '' ? NaN : Number(minTrim);
      const maxVal = maxTrim === '' ? NaN : Number(maxTrim);
      const entry: { mean?: string; min?: string; max?: string } = {};

      if (!Number.isFinite(meanVal)) {
        entry.mean = `Enter a valid nominal value for ${draft.name}.`;
        errors.push(entry.mean);
      }
      if (!Number.isFinite(minVal)) {
        entry.min = `Enter a valid min bound for ${draft.name}.`;
        errors.push(entry.min);
      }
      if (!Number.isFinite(maxVal)) {
        entry.max = `Enter a valid max bound for ${draft.name}.`;
        errors.push(entry.max);
      }
      if (Number.isFinite(minVal) && Number.isFinite(maxVal) && minVal >= maxVal) {
        const msg = `Min bound must be strictly less than max bound for ${draft.name}.`;
        entry.min = entry.min ?? msg;
        entry.max = entry.max ?? msg;
        errors.push(msg);
      } else if (
        Number.isFinite(meanVal) &&
        Number.isFinite(minVal) &&
        Number.isFinite(maxVal) &&
        (meanVal < minVal || meanVal > maxVal)
      ) {
        entry.mean = `Nominal value for ${draft.name} must fall between Min (${minVal}) and Max (${maxVal}).`;
        errors.push(entry.mean);
      }

      if (entry.mean || entry.min || entry.max) {
        priorErrors[draft.name] = entry;
      }
    }
  } else if (input.petabError) {
    errors.push(`PEtab input error: ${input.petabError}`);
  }

  return {
    isValid: errors.length === 0,
    errors,
    budgetError,
    priorErrors,
  };
}

interface EstimationResult {
  parameters: string[];
  estimates: number[];
  convergence: boolean;
  evaluations: number;
  rmse: number;
  sse: number;
  rSquared: number | null;
  bestPredictions: Map<string, number[]>;
  nominalValues: number[];
  algorithm: FitAlgorithm;
  settings: Record<string, unknown>;
}

// Default data for testing - uses typical BNGL observable names
const DEFAULT_TEST_DATA = `# Paste CSV or tab-delimited Playground GDAT here
# Columns: time, observable1, observable2, ...
# Or click "Auto-Generate" to auto-populate
# from the current model's time course with ±2.5% noise.
time`;

export const ParameterEstimationTab: React.FC<ParameterEstimationTabProps> = ({ model, bnglText }) => {

  // Parameter selection
  const [selectedParams, setSelectedParams] = useState<string[]>(() => {
    if (!model) return [];
    const names = Object.keys(model.parameters);
    return names.slice(0, Math.min(3, names.length));
  });
  const [priors, setPriors] = useState<ParameterPrior[]>(() => {
    if (!model) return [];
    const names = Object.keys(model.parameters);
    const defaultSelected = names.slice(0, Math.min(3, names.length));
    return defaultSelected.map(name => {
      const value = model.parameters[name] ?? 1;
      return {
        name,
        mean: value,
        ...parameterRange(value),
      };
    });
  });
  const [priorDrafts, setPriorDrafts] = useState<Record<string, { mean: string; min: string; max: string }>>(() => {
    if (!model) return {};
    const names = Object.keys(model.parameters);
    const defaultSelected = names.slice(0, Math.min(3, names.length));
    const drafts: Record<string, { mean: string; min: string; max: string }> = {};
    for (const name of defaultSelected) {
      const value = model.parameters[name] ?? 1;
      const range = parameterRange(value);
      drafts[name] = { mean: String(value), min: String(range.min), max: String(range.max) };
    }
    return drafts;
  });
  const [prevModel, setPrevModel] = useState<BNGLModel | null>(model);

  // Experimental data - initialize with default test data
  const [dataInput, setDataInput] = useState<string>(DEFAULT_TEST_DATA);
  const [generatedCsv, setGeneratedCsv] = useState(false);
  const [generatedPetab, setGeneratedPetab] = useState(false);
  const [importMode, setImportMode] = useState<'csv' | 'petab'>('csv');
  const [petabText, setPetabText] = useState('');
  const [petabFiles, setPetabFiles] = useState<Partial<Record<PetabFileKey, { name: string; content: string }>>>({});
  const [fitInputData, setFitInputData] = useState<ExperimentalDataPoint[]>([]);

  // Estimation settings
  const [nIterations, setNIterations] = useState('500');
  const [algorithm, setAlgorithm] = useState<FitAlgorithm>('nelder-mead');

  // Results
  const [result, setResult] = useState<EstimationResult | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visibleFitSeries, setVisibleFitSeries] = useState<Set<string>>(new Set());
  const [completedModelSource, setCompletedModelSource] = useState<string | null>(null);

  // Refs
  const isMountedRef = useRef(true);
  const abortControllerRef = useRef<AbortController | null>(null);

  const generationRef = useRef<AbortController | null>(null);

  useEffect(() => () => generationRef.current?.abort(), [model, importMode]);

  const parameterNames = useMemo(() => (model ? Object.keys(model.parameters) : []), [model]);
  const observableNames = useMemo(() => (model ? model.observables.map(o => o.name) : []), [model]);

  useEffect(() => () => abortControllerRef.current?.abort(), [model]);

  // Reset selected parameters and priors synchronously when model prop changes
  if (model !== prevModel) {
    setPrevModel(model);
    if (generatedCsv) {
      setDataInput(DEFAULT_TEST_DATA);
      setGeneratedCsv(false);
    }
    if (generatedPetab) {
      setPetabText('');
      setGeneratedPetab(false);
    }
    setResult(null);
    setCompletedModelSource(null);
    setError(null);
    if (!model) {
      setSelectedParams([]);
      setPriors([]);
      setPriorDrafts({});
    } else {
      const defaultSelected = parameterNames.slice(0, Math.min(3, parameterNames.length));
      setSelectedParams(defaultSelected);
      const nextPriors = defaultSelected.map(name => {
        const value = model.parameters[name] ?? 1;
        return {
          name,
          mean: value,
          ...parameterRange(value),
        };
      });
      setPriors(nextPriors);
      const nextDrafts: Record<string, { mean: string; min: string; max: string }> = {};
      for (const p of nextPriors) {
        nextDrafts[p.name] = { mean: String(p.mean), min: String(p.min), max: String(p.max) };
      }
      setPriorDrafts(nextDrafts);
    }
  }

  // Derive parsed experimental data from input without cascading effect renders
  const { parsedData, dataError } = useMemo<{ parsedData: ExperimentalDataPoint[]; dataError: string | null }>(() => {
    try {
      return { parsedData: parseExperimentalData(dataInput), dataError: null };
    } catch (err) {
      return {
        parsedData: [],
        dataError: err instanceof Error ? err.message : 'Failed to parse data',
      };
    }
  }, [dataInput]);

  const syncPriorsForParams = useCallback((nextSelected: string[]) => {
    if (!model) return;
    setPriors(prev => {
      const prevMap = new Map(prev.map(p => [p.name, p]));
      return nextSelected.map(name => {
        const existing = prevMap.get(name);
        if (existing) return existing;
        const value = model.parameters[name] ?? 1;
        return {
          name,
          mean: value,
          ...parameterRange(value),
        };
      });
    });
    setPriorDrafts(prev => {
      const next: Record<string, { mean: string; min: string; max: string }> = {};
      for (const name of nextSelected) {
        if (prev[name]) {
          next[name] = prev[name];
        } else {
          const value = model.parameters[name] ?? 1;
          const range = parameterRange(value);
          next[name] = { mean: String(value), min: String(range.min), max: String(range.max) };
        }
      }
      return next;
    });
  }, [model]);

  const handleParamToggle = (paramName: string) => {
    const nextSelected = selectedParams.includes(paramName)
      ? selectedParams.filter(p => p !== paramName)
      : [...selectedParams, paramName];
    setSelectedParams(nextSelected);
    syncPriorsForParams(nextSelected);
  };

  const updatePriorDraft = (name: string, field: 'mean' | 'min' | 'max', rawValue: string) => {
    setPriorDrafts(prev => {
      const existing = prev[name];
      const basePrior = priors.find(p => p.name === name);
      const current = existing ?? {
        mean: String(basePrior?.mean ?? ''),
        min: String(basePrior?.min ?? ''),
        max: String(basePrior?.max ?? ''),
      };
      return { ...prev, [name]: { ...current, [field]: rawValue } };
    });
    const parsed = rawValue.trim() === '' ? NaN : Number(rawValue);
    if (Number.isFinite(parsed)) {
      setPriors(prev => prev.map(p =>
        p.name === name ? { ...p, [field]: parsed } : p
      ));
    }
  };



  const dataObsNames = useMemo(() => {
    if (parsedData.length === 0) return [];
    return Object.keys(parsedData[0].values);
  }, [parsedData]);

  const sharedObsNames = useMemo(() => {
    return dataObsNames.filter(name => observableNames.includes(name));
  }, [dataObsNames, observableNames]);

  const hasRequiredPetabFiles = Boolean(petabFiles.parameters?.content && petabFiles.measurements?.content);
  const buildPetabFileMap = useCallback(() => new Map<string, string>([
    ['parameters.tsv', petabFiles.parameters?.content ?? ''],
    ['measurements.tsv', petabFiles.measurements?.content ?? ''],
    ...(petabFiles.conditions?.content ? [['conditions.tsv', petabFiles.conditions.content] as [string, string]] : []),
    ...(petabFiles.observables?.content ? [['observables.tsv', petabFiles.observables.content] as [string, string]] : []),
    ...(petabFiles.problem?.content ? [['problem.yaml', petabFiles.problem.content] as [string, string]] : []),
  ]), [petabFiles]);

  const petabPreview = useMemo(() => {
    if (importMode !== 'petab') return null;
    if (!hasRequiredPetabFiles && petabText.trim().length === 0) return null;

    try {
      const parsed = hasRequiredPetabFiles
        ? parsePEtab(buildPetabFileMap())
        : parsePEtabCombined(petabText);
      const observableCount = Object.keys(parsed.measurements[0]?.values ?? {}).length;
      return {
        timePoints: parsed.measurements.length,
        observableCount,
        error: null as string | null,
      };
    } catch (err) {
      return {
        timePoints: 0,
        observableCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [importMode, hasRequiredPetabFiles, petabText, buildPetabFileMap]);

  const activePriorDrafts = useMemo<ParameterPriorDraft[]>(
    () =>
      priors.map((p) => {
        const draft = priorDrafts[p.name];
        return {
          name: p.name,
          mean: draft?.mean ?? String(p.mean),
          min: draft?.min ?? String(p.min),
          max: draft?.max ?? String(p.max),
        };
      }),
    [priors, priorDrafts],
  );

  const estimationValidation = useMemo(
    () =>
      validateParameterEstimationConfig({
        importMode,
        nIterations,
        priorDrafts: activePriorDrafts,
        petabError: petabPreview?.error ?? null,
      }),
    [importMode, nIterations, activePriorDrafts, petabPreview?.error],
  );

  const hasDataInput = importMode === 'csv' ? parsedData.length > 0 : (hasRequiredPetabFiles || petabText.trim().length > 0);
  const hasObservableOverlap = importMode === 'csv' ? sharedObsNames.length > 0 : true;
  const canRun = (importMode === 'petab' || selectedParams.length > 0) && hasDataInput && hasObservableOverlap && estimationValidation.isValid && !isRunning;

  const handlePetabFileUpload = async (
    key: PetabFileKey,
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    generationRef.current?.abort();

    try {
      const content = await file.text();
      setPetabFiles(prev => ({
        ...prev,
        [key]: { name: file.name, content },
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(`Failed to read ${file.name}: ${message}`);
    }
  };

  const editCsv = (text: string) => {
    generationRef.current?.abort();
    setGeneratedCsv(false);
    setDataInput(text);
  };

  const editPetab = (text: string) => {
    generationRef.current?.abort();
    setGeneratedPetab(false);
    setPetabText(text);
  };

  const clearCurrentInput = () => {
    if (importMode === 'csv') {
      editCsv('');
      return;
    }
    editPetab('');
    setPetabFiles({});
  };

  // Full reset so the user can start over with a brand-new dataset / PEtab file.
  // Clears the finished result and all data inputs, bringing the data editor back.
  const handleStartOver = () => {
    setResult(null);
    setError(null);
    setVisibleFitSeries(new Set());
    setFitInputData([]);
    editCsv(DEFAULT_TEST_DATA);
    editPetab('');
    setPetabFiles({});
  };

  const handleAutoGenerateInput = async () => {
    if (!model) return;
    generationRef.current?.abort();
    const controller = new AbortController();
    generationRef.current = controller;
    setError(null);
    const simulationOptions = model.simulationOptions ?? {};

    try {
      const res = await bnglService.simulate(model, {
        method: 'ode',
        t_end: simulationOptions.t_end || 10,
        n_steps: simulationOptions.n_steps || 100,
      }, { signal: controller.signal });
      if (controller.signal.aborted) return;

      const obsNames = model.observables.map(o => o.name);
      const totalPoints = res.data.length;
      const step = Math.max(1, Math.floor((totalPoints - 1) / 9));

      const selectedIndices: number[] = [];
      for (let i = 0; i < totalPoints; i += step) selectedIndices.push(i);
      if (selectedIndices[selectedIndices.length - 1] !== totalPoints - 1) {
        if (selectedIndices.length >= 10) selectedIndices[selectedIndices.length - 1] = totalPoints - 1;
        else selectedIndices.push(totalPoints - 1);
      }

      if (importMode === 'csv') {
        let csv = `time, ${obsNames.join(', ')}\n`;
        for (const idx of selectedIndices) {
          const row = res.data[idx];
          const rowVals = [String(row.time)];
          for (const name of obsNames) {
            const exact = row[name];
            if (!Number.isFinite(exact)) throw new Error(`Missing simulated value for ${name}.`);
            const noisy = exact * (1 + (secureRandom() - 0.5) * 0.05);
            rowVals.push(String(noisy));
          }
          csv += rowVals.join(', ') + '\n';
        }
        setGeneratedCsv(true);
        setDataInput(csv);
        return;
      }

      const paramRows = [
        'parameterId\tparameterScale\tlowerBound\tupperBound\tnominalValue\testimate',
        ...priors.map((p) => `${p.name}\tlin\t${p.min}\t${p.max}\t${p.mean}\t1`),
      ];

      const measRows = ['observableId\tsimulationConditionId\ttime\tmeasurement'];
      for (const idx of selectedIndices) {
        const row = res.data[idx];
        for (const name of obsNames) {
          const exact = row[name];
          if (!Number.isFinite(exact)) throw new Error(`Missing simulated value for ${name}.`);
          const noisy = exact * (1 + (secureRandom() - 0.5) * 0.05);
          measRows.push(`${name}\tdefault\t${String(row.time)}\t${String(noisy)}`);
        }
      }

      const condRows = ['conditionId\tconditionName', 'default\tDefault'];
      const parametersTsv = paramRows.join('\n');
      const measurementsTsv = measRows.join('\n');
      const conditionsTsv = condRows.join('\n');

      // Uploaded files take precedence over combined text in preview and fitting.
      // Keep generated data in the editable text only.
      setPetabFiles({});
      setGeneratedPetab(true);
      setPetabText(
        `[parameters]\n${parametersTsv}\n\n[measurements]\n${measurementsTsv}\n\n[conditions]\n${conditionsTsv}`,
      );
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(`Auto-generation failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (generationRef.current === controller) generationRef.current = null;
    }
  };

  const handleRunEstimation = async () => {
    if (!canRun || !model) return;
    generationRef.current?.abort();

    setError(null);
    setResult(null);
    setCompletedModelSource(null);
    setIsRunning(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const maxEval = Number(nIterations);
      if (!Number.isInteger(maxEval) || maxEval < 50 || maxEval > 5000) {
        throw new Error('Choose an evaluation budget between 50 and 5000.');
      }

      let effectiveData = parsedData;
      let effectiveParamBounds = priors.map(p => ({
        name:    p.name,
        initial: p.mean,
        min:     p.min,
        max:     p.max,
      }));

      if (importMode === 'petab') {
        try {
          const petab = hasRequiredPetabFiles
            ? parsePEtab(buildPetabFileMap())
            : parsePEtabCombined(petabText);

          if (petab.warnings.length > 0) {
            console.warn('[PEtab]', petab.warnings.join('; '));
          }

          if (petab.measurements.length === 0) {
            setError('PEtab parse error: no measurements were parsed.');
            return;
          }
          if (petab.paramBounds.length === 0) {
            setError('PEtab parse error: no estimated parameters found (estimate=1).');
            return;
          }

          if (petab.parameters.some(p => !p.estimate && model.parameters[p.parameterId] !== p.nominalValue)) {
            throw new Error('Fixed PEtab parameters must match the loaded model.');
          }
          effectiveData = petab.measurements;
          effectiveParamBounds = petab.paramBounds;
          const petabParamNames = petab.paramBounds.map((p) => p.name);
          setSelectedParams(petabParamNames);
          syncPriorsForParams(petabParamNames);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          setError(`PEtab parse error: ${message}`);
          return;
        }
      }

      checkBounds(effectiveParamBounds);
      if (effectiveParamBounds.some(p => !Object.hasOwn(model.parameters, p.name) ||
          !Number.isFinite(p.initial) || p.initial < p.min || p.initial > p.max)) {
        throw new Error('Choose model parameters with initial values inside their bounds.');
      }
      const nominalValues = effectiveParamBounds.map((p) => p.initial);

      const source = bnglText || getRegisteredModelSource(model);
      const bng3ObsNames = Array.from(new Set(effectiveData.flatMap((d) => Object.keys(d.values)))).filter((o) =>
        model.observables.some((mo) => mo.name === o),
      );
      if (
        !source ||
        bng3ObsNames.length === 0 ||
        typeof Worker === 'undefined' ||
        typeof bnglService?.analyze !== 'function'
      ) {
        throw new Error('Parameter estimation requires the loaded BNGL source, matching model observables, and BNG3 WASM worker.');
      }

      const paramNames = effectiveParamBounds.map((p) => p.name);
      const lb = effectiveParamBounds.map((p) => p.min);
      const ub = effectiveParamBounds.map((p) => p.max);
      const timePoints = effectiveData.map((d) => d.time);
      const obsMatrix = observationMatrix(effectiveData, bng3ObsNames);
      const optimizer = algorithm === 'de'
        ? { method: 'differential_evolution', population_size: 20, max_generations: Math.floor(maxEval / 20) - 1 }
        : { method: 'nelder_mead', initial_guess: nominalValues, max_evaluations: maxEval };
      const parameterOverrides = bnglService.getParameterOverridesForSource(source) ?? {};
      const { result: bng3Fit } = await bnglService.analyze<{
        bestCost: number;
        evaluations: number;
        converged: boolean;
        bestParams: number[];
      }>('fit_parameters', {
        bnglSource: source,
        parameterOverrides,
        analysisOptions: {
          parameter_names: paramNames,
          observable_names: bng3ObsNames,
          time_points: timePoints,
          lower_bounds: lb,
          upper_bounds: ub,
          observed_values: obsMatrix,
          ...optimizer,
        },
      }, { signal: controller.signal });

      validateFit(bng3Fit, lb, ub);
      const fittedMap = Object.fromEntries(paramNames.map((n, i) => [n, bng3Fit.bestParams[i]]));
      // Match the objective's time origin and sample grid. BNG3 requires at
      // least three sample_times and gives n_steps precedence when both exist.
      const bestSim = await bnglService.runActions(source, {
        mode: 'one_phase',
        parameterOverrides: { ...parameterOverrides, ...fittedMap },
        phaseOptions: {
          method: 'ode',
          t_start: timePoints[0],
          t_end: timePoints[timePoints.length - 1],
          ...(timePoints.length === 2 ? { n_steps: 1 } : { sample_times: timePoints }),
        },
      }, { signal: controller.signal });
      if (bestSim.truncated || bestSim.data.length !== timePoints.length ||
          bestSim.data.some((row, i) => Math.abs(row.time - timePoints[i]) > 1e-12 * Math.max(1, Math.abs(timePoints[i])) ||
            !Number.isFinite(row.time) || bng3ObsNames.some(name => !Number.isFinite(row[name])))) {
        throw new Error('Incomplete fitted trajectory or inconsistent measurement times.');
      }
      const bestPredictions = new Map(bng3ObsNames.map(name => [name, bestSim.data.map(row => row[name])]));
      const sse = bng3Fit.bestCost;
      if (isMountedRef.current && !controller.signal.aborted) {
        setFitInputData(effectiveData);
        setCompletedModelSource(source);
        setResult({
          parameters: paramNames,
          estimates: bng3Fit.bestParams,
          convergence: bng3Fit.converged,
          evaluations: bng3Fit.evaluations,
          sse,
          ...fitDiagnostics(obsMatrix, sse),
          bestPredictions,
          nominalValues,
          algorithm,
          settings: { inputFormat: importMode, bounds: effectiveParamBounds, parameterOverrides, optimizer, observableNames: bng3ObsNames },
        });
        const initialVisible = new Set<string>();
        bng3ObsNames.forEach((obs) => {
          initialVisible.add(`${obs} (Exp)`);
          initialVisible.add(`${obs} (Fit)`);
        });
        setVisibleFitSeries(initialVisible);
      }


    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (isMountedRef.current) setError('Estimation cancelled');
      } else {
        const message = err instanceof Error ? err.message : String(err);
        if (isMountedRef.current) setError(`Estimation failed: ${message}`);
      }
    } finally {
      if (isMountedRef.current) setIsRunning(false);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  };

  const handleCancel = () => {
    abortControllerRef.current?.abort();
  };

  // Cleanup on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  const fitComparisonData = useMemo(() => {
    if (!result?.bestPredictions) return [];

    const sourceData = fitInputData.length > 0 ? fitInputData : parsedData;
    if (sourceData.length === 0) return [];

    return sourceData.map((d, i) => {
      const entry: Record<string, number> = { time: d.time };
      for (const [obsName, expVal] of Object.entries(d.values)) {
        entry[`${obsName} (Exp)`] = expVal;
      }
      for (const [obsName, predData] of result.bestPredictions) {
        entry[`${obsName} (Fit)`] = predData[i];
      }
      return entry;
    });
  }, [result, fitInputData, parsedData]);

  const fitComparisonSeries = useMemo<TimeSeriesSeries[]>(() => {
    if (!result?.bestPredictions) return [];
    
    const obsNames = Array.from(result.bestPredictions.keys());
    return obsNames.flatMap((obs, idx) => {
      const color = CHART_COLORS[idx % CHART_COLORS.length];
      return [
        {
          name: `${obs} (Exp)`,
          color,
          type: 'scatter'
        },
        {
          name: `${obs} (Fit)`,
          color,
          type: 'line',
          strokeWidth: 2,
          dot: false
        }
      ];
    });
  }, [result]);

  const exportDescriptor = useMemo(() => {
    if (!result) return null;

    const currentHeaders = [
      'time',
      ...fitComparisonSeries
        .map((series) => series.name)
        .filter((name) => visibleFitSeries.size === 0 || visibleFitSeries.has(name)),
    ];
    const currentRows = fitComparisonData.map((row) => Object.fromEntries(
      currentHeaders.map((header) => [header, row[header]]),
    ));

    const fitHeaders = ['time', ...Array.from(new Set(fitInputData.flatMap((point) => Object.keys(point.values))))];
    const fitRows = fitInputData.map((point) => ({ time: point.time, ...point.values }));
    const fullAdditionalArtifacts = fitInputData.length > 0
      ? [createTextArtifact({
        id: 'experimental-data',
        label: 'Experimental data used for fitting',
        kind: 'data' as const,
        description: 'The parsed measurement table used by the completed optimizer run.',
        format: { value: 'csv', label: 'CSV' },
        path: 'data/experimental-data.csv',
        mimeType: 'text/csv',
        selectedByDefault: true,
        estimatedBytes: fitRows.length * Math.max(1, fitHeaders.length) * 18,
        build: () => toCsvTable(fitRows, fitHeaders),
      })]
      : [];

    return createStructuredAnalysisResultsExportDescriptor({
      analysisType: 'Parameter estimation',
      filenamePrefix: 'parameter-estimation',
      result,
      resultFileName: 'fit-result',
      resultLabel: 'Fitted parameters and diagnostics',
      resultDescription: 'Best-fit parameters, SSE, pooled within-observable R² and optimizer status.',
      modelSource: completedModelSource,
      settings: result.settings,
      fullAdditionalArtifacts,
      currentTable: {
        path: 'data/current-fit-view.csv',
        label: 'Current fit view',
        description: 'The currently visible experimental and fitted series.',
        rows: currentRows,
        headers: currentHeaders,
      },
    });
  }, [completedModelSource, fitComparisonData, fitComparisonSeries, fitInputData, result, visibleFitSeries]);

  if (!model) {
    return <EmptyState title="No Model Loaded" description="Parse a model to perform parameter estimation." />;
  }

  return (
    <div className="flex flex-col lg:flex-row gap-6 h-full min-h-0">
      {/* Sidebar - Configuration */}
      <div className="lg:w-80 flex-shrink-0 space-y-4 overflow-y-auto pr-2">
        <Card className="p-4 space-y-4">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
            1. Select Parameters
          </h3>
          <div className="space-y-1 max-h-48 overflow-y-auto">
            {parameterNames.map(name => (
              <label key={name} className="flex items-center gap-2 text-sm cursor-pointer hover:bg-slate-50 dark:bg-slate-900/50 dark:hover:bg-slate-800 p-1 rounded transition-colors text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={selectedParams.includes(name)}
                  onChange={() => handleParamToggle(name)}
                  className="rounded border-slate-300 dark:border-slate-600 text-teal-600 focus:ring-teal-500"
                />
                <span className="truncate flex-1 font-mono text-xs" title={name}>{name}</span>
                <span className="text-[10px] bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-700 px-1 rounded">
                  {formatValue(model.parameters[name])}
                </span>
              </label>
            ))}
          </div>
          {selectedParams.length === 0 && (
            <p className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
              ⚠️ At least one parameter must be selected.
            </p>
          )}
        </Card>

        {selectedParams.length > 0 && (
          <Card className="p-4 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
              2. Parameter Bounds
            </h3>
            <div className="space-y-4 max-h-64 overflow-y-auto pr-2">
              {priors.map(prior => {
                const draft = priorDrafts[prior.name] ?? {
                  mean: String(prior.mean),
                  min: String(prior.min),
                  max: String(prior.max),
                };
                const pErr = estimationValidation.priorErrors[prior.name];
                return (
                <div key={prior.name} className="space-y-2 p-2 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800 rounded-md border border-slate-100 dark:border-slate-700">
                  <div className="text-xs font-bold font-mono text-teal-700 dark:text-teal-400 truncate" title={prior.name}>
                    {prior.name}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label htmlFor={`pe-mean-${prior.name}`} className="text-[10px] text-slate-500 dark:text-slate-400 font-bold uppercase">Nominal</label>
                      <Input
                        id={`pe-mean-${prior.name}`}
                        type="number"
                        step="any"
                        value={draft.mean}
                        aria-invalid={Boolean(pErr?.mean)}
                        onChange={e => updatePriorDraft(prior.name, 'mean', e.target.value)}
                        className="h-7 text-xs px-1.5"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label htmlFor={`pe-min-${prior.name}`} className="text-[10px] text-slate-500 dark:text-slate-400 font-bold uppercase">Min</label>
                      <Input
                        id={`pe-min-${prior.name}`}
                        type="number"
                        step="any"
                        value={draft.min}
                        aria-invalid={Boolean(pErr?.min)}
                        onChange={e => updatePriorDraft(prior.name, 'min', e.target.value)}
                        className="h-7 text-xs px-1.5"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor={`pe-max-${prior.name}`} className="text-[10px] text-slate-500 dark:text-slate-400 font-bold uppercase">Max</label>
                      <Input
                        id={`pe-max-${prior.name}`}
                        type="number"
                        step="any"
                        value={draft.max}
                        aria-invalid={Boolean(pErr?.max)}
                        onChange={e => updatePriorDraft(prior.name, 'max', e.target.value)}
                        className="h-7 text-xs px-1.5"
                      />
                    </div>
                  </div>
                </div>
                );
              })}
            </div>
          </Card>
        )}

        <Card className="p-4 space-y-4">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
            3. Estimation Settings
          </h3>
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="pe-algorithm" className="text-xs font-medium text-slate-700 dark:text-slate-300">Algorithm</label>
              <select 
                id="pe-algorithm"
                value={algorithm} 
                onChange={e => setAlgorithm(e.target.value as FitAlgorithm)}
                className="w-full h-8 text-xs bg-white dark:bg-slate-900 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 dark:border-slate-700 rounded-md px-2 focus:ring-2 focus:ring-teal-500 outline-none"
              >
                <option value="nelder-mead">Nelder-Mead (Local)</option>
                <option value="de">Differential Evolution (Global)</option>
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="pe-max-iterations" className="text-xs font-medium text-slate-700 dark:text-slate-300">Evaluation budget</label>
              <Input
                id="pe-max-iterations"
                type="number"
                min={50}
                max={5000}
                step={1}
                value={nIterations}
                aria-invalid={Boolean(estimationValidation.budgetError)}
                onChange={e => setNIterations(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Unweighted least squares starts at the first measurement time. Nelder-Mead starts at the nominal values.
              Differential evolution uses full generations of 20 candidates. PEtab files supply their own bounds.
            </p>
          </div>

          {!isRunning && !estimationValidation.isValid && (
            <div
              role="alert"
              className="rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200 space-y-0.5"
            >
              {estimationValidation.errors.map((msg) => (
                <p key={msg}>{msg}</p>
              ))}
            </div>
          )}

          <Button 
            className="w-full mt-4" 
            variant="primary"
            onClick={handleRunEstimation}
            disabled={!canRun}
          >
            {isRunning ? 'Running Estimation...' : 'Run Estimation'}
          </Button>
          {!isRunning && !hasDataInput && (
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-2" role="status">
              {importMode === 'csv'
                ? 'Click Auto-Generate or paste CSV measurements above to enable estimation.'
                : 'Paste or upload PEtab parameter and measurement files above to enable estimation.'}
            </p>
          )}
          {!isRunning && importMode === 'csv' && parsedData.length > 0 && sharedObsNames.length === 0 && (
            <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-2 font-medium" role="alert">
              ⚠️ Cannot run: The experimental data has no observables that match the current model. Check the column names!
            </p>
          )}

          {isRunning && (
            <Button variant="danger" onClick={handleCancel} className="w-full border-red-200 text-red-700 bg-red-50 hover:bg-red-100 h-8 text-xs">
              Cancel
            </Button>
          )}
        </Card>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 space-y-6 overflow-y-auto">
        {/* Experimental Data Editor - show when not results or as collapsible */}
        {(!result || isRunning) && (
          <Card className="p-4 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
                Experimental Data Editor
              </h3>
              <div className="flex gap-2">
                <Button 
                  variant="subtle" 
                  className="h-6 px-2 text-[10px]" 
                  onClick={handleAutoGenerateInput}
                >
                  Auto-Generate
                </Button>
                <Button variant="subtle" className="h-6 px-2 text-[10px]" onClick={clearCurrentInput}>Clear</Button>
              </div>
            </div>
            <div className="flex gap-2 mb-2">
              <button
                type="button"
                aria-label="Set import mode to CSV or GDAT"
                className={`text-xs px-2 py-1 rounded ${importMode === 'csv' ? 'bg-indigo-600 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'}`}
                onClick={() => setImportMode('csv')}
              >
                CSV / GDAT
              </button>
              <button
                type="button"
                aria-label="Set import mode to PEtab"
                className={`text-xs px-2 py-1 rounded ${importMode === 'petab' ? 'bg-indigo-600 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'}`}
                onClick={() => setImportMode('petab')}
              >
                PEtab
              </button>
            </div>

            {importMode === 'csv' ? (
              <textarea
                value={dataInput}
                onChange={e => editCsv(e.target.value)}
                className="w-full h-32 p-3 font-mono text-xs bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700 rounded-md focus:ring-2 focus:ring-teal-500 outline-none resize-none"
                spellCheck={false}
                placeholder="# time, Obs1, Obs2..."
                aria-label="Experimental data CSV"
              />
            ) : (
              <div className="space-y-2">
                <textarea
                  className="w-full h-32 text-xs font-mono rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 p-2"
                  placeholder={`[parameters]\nparameterId\tlowerBound\tupperBound\tnominalValue\testimate\tparameterScale\nkf\t1e-5\t1e3\t0.1\t1\tlin\nkr\t1e-5\t1e3\t0.01\t1\tlin\n\n[measurements]\nobservableId\ttime\tmeasurement\nA\t0\t100\nA\t10\t67\nB\t0\t0\nB\t10\t33`}
                  value={petabText}
                  onChange={e => editPetab(e.target.value)}
                  spellCheck={false}
                  aria-label="PEtab combined input"
                />
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[10px]">
                  <div className="space-y-1">
                    <div className="text-slate-600 dark:text-slate-400">Parameters TSV</div>
                    <div className="flex items-center gap-2">
                      <input id="petab-parameters-upload" type="file" accept=".tsv,.txt" className="sr-only" onChange={(e) => handlePetabFileUpload('parameters', e)} />
                      <label htmlFor="petab-parameters-upload" className="inline-flex h-7 items-center rounded-md border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-700 px-2 text-[10px] font-semibold text-slate-700 dark:text-slate-100 cursor-pointer hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors">
                        Choose File
                      </label>
                      <span className="truncate text-slate-500 dark:text-slate-400">{petabFiles.parameters?.name ?? 'No file selected'}</span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-slate-600 dark:text-slate-400">Measurements TSV</div>
                    <div className="flex items-center gap-2">
                      <input id="petab-measurements-upload" type="file" accept=".tsv,.txt" className="sr-only" onChange={(e) => handlePetabFileUpload('measurements', e)} />
                      <label htmlFor="petab-measurements-upload" className="inline-flex h-7 items-center rounded-md border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-700 px-2 text-[10px] font-semibold text-slate-700 dark:text-slate-100 cursor-pointer hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors">
                        Choose File
                      </label>
                      <span className="truncate text-slate-500 dark:text-slate-400">{petabFiles.measurements?.name ?? 'No file selected'}</span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-slate-600 dark:text-slate-400">Conditions TSV (optional)</div>
                    <div className="flex items-center gap-2">
                      <input id="petab-conditions-upload" type="file" accept=".tsv,.txt" className="sr-only" onChange={(e) => handlePetabFileUpload('conditions', e)} />
                      <label htmlFor="petab-conditions-upload" className="inline-flex h-7 items-center rounded-md border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-700 px-2 text-[10px] font-semibold text-slate-700 dark:text-slate-100 cursor-pointer hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors">
                        Choose File
                      </label>
                      <span className="truncate text-slate-500 dark:text-slate-400">{petabFiles.conditions?.name ?? 'No file selected'}</span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-slate-600 dark:text-slate-400">Observables TSV (optional)</div>
                    <div className="flex items-center gap-2">
                      <input id="petab-observables-upload" type="file" accept=".tsv,.txt" className="sr-only" onChange={(e) => handlePetabFileUpload('observables', e)} />
                      <label htmlFor="petab-observables-upload" className="inline-flex h-7 items-center rounded-md border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-700 px-2 text-[10px] font-semibold text-slate-700 dark:text-slate-100 cursor-pointer hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors">
                        Choose File
                      </label>
                      <span className="truncate text-slate-500 dark:text-slate-400">{petabFiles.observables?.name ?? 'No file selected'}</span>
                    </div>
                  </div>

                  <div className="space-y-1 md:col-span-2">
                    <div className="text-slate-600 dark:text-slate-400">problem.yaml (optional)</div>
                    <div className="flex items-center gap-2">
                      <input id="petab-problem-upload" type="file" accept=".yaml,.yml,.txt" className="sr-only" onChange={(e) => handlePetabFileUpload('problem', e)} />
                      <label htmlFor="petab-problem-upload" className="inline-flex h-7 items-center rounded-md border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-700 px-2 text-[10px] font-semibold text-slate-700 dark:text-slate-100 cursor-pointer hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors">
                        Choose File
                      </label>
                      <span className="truncate text-slate-500 dark:text-slate-400">{petabFiles.problem?.name ?? 'No file selected'}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
            <div className="flex items-center justify-between text-[10px]">
              {importMode === 'csv' ? (
                <>
                  <span className="text-slate-500 dark:text-slate-400">Observables: {observableNames.join(', ')}</span>
                  {dataError ? (
                    <span className="text-red-500 font-bold">{dataError}</span>
                  ) : parsedData.length > 0 ? (
                    <span className={`font-bold ${sharedObsNames.length > 0 ? 'text-emerald-600' : 'text-amber-500'}`}>
                      {sharedObsNames.length > 0 ? `✓ ${parsedData.length} TP | ${sharedObsNames.length} Matching Obs` : `⚠️ No matching observables!`}
                    </span>
                  ) : <span className="text-slate-600 dark:text-slate-400">No data parsed</span>}
                </>
              ) : (
                <>
                  <span className="text-slate-500 dark:text-slate-400">
                    PEtab mode ({hasRequiredPetabFiles ? 'using uploaded files' : 'using combined text'})
                  </span>
                  <span className="text-slate-400">
                    {petabPreview?.error
                      ? `Parse error: ${petabPreview.error}`
                      : petabPreview
                        ? `${petabPreview.timePoints} TP | ${petabPreview.observableCount} Obs`
                        : Object.values(petabFiles).filter(Boolean).length > 0
                          ? `${Object.values(petabFiles).filter(Boolean).length} file(s) loaded`
                          : 'Parsed at run time'}
                  </span>
                </>
              )}
            </div>
          </Card>
        )}

        {!result && !isRunning && !error && (
          <EmptyState 
            title="Ready to Estimate" 
            description="Choose bounds and upload measurements to fit the model."
          />
        )}

        {/* Progress & Error */}
        {isRunning && (
          <Card className="p-6">
            <div className="space-y-4 text-center">
              <LoadingSpinner className="mx-auto w-12 h-12 text-teal-600" />
              <div className="space-y-2">
                <h4 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  Fitting parameters
                </h4>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Fitting model {model.name || 'current'} to experimental data using {algorithm}...
                </p>
              </div>
            </div>
          </Card>
        )}

        {error && <StatusMessage status={{ type: 'error', message: error }} onClose={() => setError(null)} />}

        {result && (
          <div className="space-y-6">
            {/* Results header with reset */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
                Estimation Results
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                {exportDescriptor && <ResultsExportControl descriptor={exportDescriptor} className="h-7 px-3 text-xs" />}
                <Button
                  variant="subtle"
                  className="h-7 px-3 text-xs"
                  onClick={handleStartOver}
                >
                  ↻ Start Over / Load New Data
                </Button>
              </div>
            </div>
            {/* Summary Metrics */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card className="p-4 border-l-4 border-teal-500 relative overflow-hidden">
                <div className="absolute top-0 right-0 p-2 opacity-10">
                  <div className="w-12 h-12 rounded-full border-4 border-teal-500" />
                </div>
                <h4 className="text-[10px] text-slate-500 dark:text-slate-400 font-bold uppercase tracking-widest">Root Mean Square Error</h4>
                <div className="text-2xl font-mono font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {formatValue(result.rmse)}
                </div>
                <div className="text-[10px] text-teal-600 font-medium mt-1">SSE = {formatValue(result.sse)}</div>
              </Card>
              <Card className="p-4 border-l-4 border-sky-500">
                <h4 className="text-[10px] text-slate-500 dark:text-slate-400 font-bold uppercase tracking-widest">Within-observable R²</h4>
                <div className="text-2xl font-mono font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {result.rSquared === null ? 'Undefined' : result.rSquared.toFixed(4)}
                </div>
                <div className="text-[10px] text-sky-600 font-medium mt-1">Pooled across measured series</div>
              </Card>
              <Card className="p-4 border-l-4 border-indigo-500">
                <h4 className="text-[10px] text-slate-500 dark:text-slate-400 font-bold uppercase tracking-widest">Objective evaluations</h4>
                <div className="text-2xl font-mono font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {result.evaluations}
                </div>
                <div className="text-[10px] text-indigo-600 font-medium mt-1">{result.algorithm} · {result.convergence ? 'Converged' : 'Did not converge'}</div>
              </Card>
            </div>

            {/* Results Table */}
            <Card className="p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
                  Optimizer State / Parameter Statistics
                </h3>
              </div>
              <DataTable
                headers={['Parameter', 'Best Estimate', 'Nominal']}
                rows={result.parameters.map((p, i) => [
                  <span className="font-mono text-xs font-bold text-teal-700 dark:text-teal-400" key={p}>{p}</span>,
                  <span className="font-mono text-xs" key={p}>{formatValue(result.estimates[i])}</span>,
                  <span className="font-mono text-xs text-slate-400" key={p}>{formatValue(result.nominalValues[i])}</span>,
                ])}
              />
            </Card>

              <Card className="p-4 space-y-4">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
                  Time-Course Fit Comparison
                </h3>
                <div className="h-[480px] w-full mb-2">
                  <TimeSeriesChart
                    data={fitComparisonData}
                    series={fitComparisonSeries}
                    visibleSeries={visibleFitSeries}
                    onSeriesToggle={(name) => setVisibleFitSeries(toggleSetMember(visibleFitSeries, name))}
                    onSeriesIsolate={(name) => {
                      if (visibleFitSeries.size === 1 && visibleFitSeries.has(name)) {
                        const allNames = new Set<string>(fitComparisonSeries.map(s => s.name));
                        setVisibleFitSeries(allNames);
                      } else {
                        setVisibleFitSeries(new Set([name]));
                      }
                    }}
                    yAxisLabel="Amount"
                    animationDuration={1500}
                  />
                </div>
              </Card>

          </div>
        )}
      </div>
    </div>
  );
};
