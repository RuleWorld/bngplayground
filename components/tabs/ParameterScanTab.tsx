import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BNGLModel } from '../../types';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { Input } from '../ui/Input';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { Card } from '../ui/Card';
import { DataTable } from '../ui/DataTable';
import { bnglService } from '../../services/bnglService';
import { assertSupportedSolver } from '../../services/legacySolverGuard';
import { CHART_COLORS } from '../../src/utils/chartColors';
import HeatmapChart from '../HeatmapChart';


// reusable helpers for parameter scanning logic and formatting
import { findSeedSpeciesForParameter } from '../../services/bngl/preparedModel';
import {
  roundForInput,
  computeDefaultBounds,
  generateRange,
  formatNumber,
} from '../../services/analysis/ParameterScan';
import { TimeSeriesChart, TimeSeriesSeries } from '../charts/TimeSeriesChart';
import { toggleSetMember } from '../../services/collections';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor } from '../../services/resultsExport';

interface ParameterScanTabProps {
  model: BNGLModel | null;
  bnglText?: string;
}

type ScanMode = '1d' | '2d';

interface ParameterScanValidationInput {
  scanType: ScanMode;
  selectedObservable: string;
  observableNames: string[];
  parameter1: string;
  start1: string;
  end1: string;
  steps1: string;
  parameter2: string;
  start2: string;
  end2: string;
  steps2: string;
  isLogScale: boolean;
  tEnd: string;
  nSteps: string;
}

interface ParameterScanValidationResult {
  isValid: boolean;
  errors: string[];
  fieldErrors: {
    start1?: string;
    end1?: string;
    steps1?: string;
    start2?: string;
    end2?: string;
    steps2?: string;
    tEnd?: string;
    nSteps?: string;
  };
}

export function validateParameterScanConfig(
  input: ParameterScanValidationInput,
): ParameterScanValidationResult {
  const errors: string[] = [];
  const fieldErrors: ParameterScanValidationResult['fieldErrors'] = {};

  if (input.observableNames.length === 0) {
    errors.push('This model has no observables to plot. Add at least one observable before running a scan.');
  } else if (!input.selectedObservable || !input.observableNames.includes(input.selectedObservable)) {
    errors.push('Select an observable to plot before running the scan.');
  }

  if (!input.parameter1) {
    errors.push('Choose a parameter or species amount for Parameter 1.');
  }

  const s1Trim = input.start1.trim();
  const e1Trim = input.end1.trim();
  const st1Trim = input.steps1.trim();
  const s1 = s1Trim === '' ? NaN : Number(s1Trim);
  const e1 = e1Trim === '' ? NaN : Number(e1Trim);
  const st1 = st1Trim === '' ? NaN : Number(st1Trim);

  if (!Number.isFinite(s1)) {
    fieldErrors.start1 = 'Parameter 1 start value must be a valid number.';
    errors.push(fieldErrors.start1);
  } else if (input.isLogScale && s1 <= 0) {
    fieldErrors.start1 = 'Log scale requires a positive start value (> 0) for Parameter 1.';
    errors.push(fieldErrors.start1);
  }

  if (!Number.isFinite(e1)) {
    fieldErrors.end1 = 'Parameter 1 end value must be a valid number.';
    errors.push(fieldErrors.end1);
  } else if (input.isLogScale && e1 <= 0) {
    fieldErrors.end1 = 'Log scale requires a positive end value (> 0) for Parameter 1.';
    errors.push(fieldErrors.end1);
  }

  if (!Number.isSafeInteger(st1) || st1 < 1 || st1 > 400) {
    fieldErrors.steps1 = 'Parameter 1 scan points must be a whole number between 1 and 400.';
    errors.push(fieldErrors.steps1);
  }

  if (input.scanType === '2d') {
    if (!input.parameter2) {
      errors.push('Choose a second parameter or species amount for a 2D scan.');
    } else if (input.parameter2 === input.parameter1) {
      errors.push('Select two different parameters for a 2D scan.');
    }

    const s2Trim = input.start2.trim();
    const e2Trim = input.end2.trim();
    const st2Trim = input.steps2.trim();
    const s2 = s2Trim === '' ? NaN : Number(s2Trim);
    const e2 = e2Trim === '' ? NaN : Number(e2Trim);
    const st2 = st2Trim === '' ? NaN : Number(st2Trim);

    if (!Number.isFinite(s2)) {
      fieldErrors.start2 = 'Parameter 2 start value must be a valid number.';
      errors.push(fieldErrors.start2);
    } else if (input.isLogScale && s2 <= 0) {
      fieldErrors.start2 = 'Log scale requires a positive start value (> 0) for Parameter 2.';
      errors.push(fieldErrors.start2);
    }

    if (!Number.isFinite(e2)) {
      fieldErrors.end2 = 'Parameter 2 end value must be a valid number.';
      errors.push(fieldErrors.end2);
    } else if (input.isLogScale && e2 <= 0) {
      fieldErrors.end2 = 'Log scale requires a positive end value (> 0) for Parameter 2.';
      errors.push(fieldErrors.end2);
    }

    if (!Number.isSafeInteger(st2) || st2 < 1 || st2 > 400) {
      fieldErrors.steps2 = 'Parameter 2 scan points must be a whole number between 1 and 400.';
      errors.push(fieldErrors.steps2);
    } else if (Number.isSafeInteger(st1) && st1 >= 1 && st1 * st2 > 400) {
      const msg = `Total 2D scan combinations (${st1 * st2}) exceed the 400-run limit. Reduce scan points.`;
      fieldErrors.steps2 = msg;
      errors.push(msg);
    }
  }

  const tEndTrim = input.tEnd.trim();
  const nStepsTrim = input.nSteps.trim();
  const tEndVal = tEndTrim === '' ? NaN : Number(tEndTrim);
  const nStepsVal = nStepsTrim === '' ? NaN : Number(nStepsTrim);

  if (!Number.isFinite(tEndVal) || tEndVal <= 0) {
    fieldErrors.tEnd = 't_end must be a positive number (> 0).';
    errors.push(fieldErrors.tEnd);
  }
  if (!Number.isSafeInteger(nStepsVal) || nStepsVal < 1) {
    fieldErrors.nSteps = 'Steps must be a whole number of at least 1.';
    errors.push(fieldErrors.nSteps);
  }

  return {
    isValid: errors.length === 0,
    errors,
    fieldErrors,
  };
}

interface OneDPoint {
  parameterValue: number;
  observables: Record<string, number>;
}

interface OneDResult {
  parameterName: string;
  values: OneDPoint[];
}

interface TwoDResult {
  parameterNames: [string, string];
  xValues: number[];
  yValues: number[];
  grid: Record<string, number[][]>;
}


export const ParameterScanTab: React.FC<ParameterScanTabProps> = ({ model, bnglText }) => {
  const [scanType, setScanType] = useState<ScanMode>('1d');
  const [parameter1, setParameter1] = useState('');
  const [parameter2, setParameter2] = useState('');
  const [param1Start, setParam1Start] = useState('');
  const [param1End, setParam1End] = useState('');
  const [param1Steps, setParam1Steps] = useState('5');
  const [param2Start, setParam2Start] = useState('');
  const [param2End, setParam2End] = useState('');
  const [param2Steps, setParam2Steps] = useState('5');
  const [method, setMethod] = useState<'ode' | 'ssa'>('ode');
  const [solver, setSolver] = useState<'auto' | 'cvode' | 'cvode_sparse' | 'rk4'>('auto');
  const [tEnd, setTEnd] = useState('100');
  const [nSteps, setNSteps] = useState('100');
  const [selectedObservable, setSelectedObservable] = useState(() => model?.observables[0]?.name ?? '');
  const [completedScan, setCompletedScan] = useState<{
    oneD?: OneDResult;
    twoD?: TwoDResult;
    settings: typeof scanSettings;
    source: string | null;
    provenance?: { bng3_commit?: string; abi_version?: number };
  } | null>(null);
  const { oneD: oneDResult, twoD: twoDResult, provenance: scanProvenance } = completedScan ?? {};
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);
  const [isLogScale, setIsLogScale] = useState(false);
  // Direct initial-amount scans for species whose initial amount is driven by a
 // parameter are hidden until the user opts in: both scans are offered, and the
  // direct one pins the amount, so listing it next to its parameter by default
  // only duplicates the same scientific question.
  const [showAllSpeciesScans, setShowAllSpeciesScans] = useState(false);


  // Series visibility for 1D chart
  const [visibleObservables, setVisibleObservables] = useState<Set<string>>(new Set());
  // Use refs for lifecycle-bound cancellers and mounts to avoid setState-after-unmount races
  const scanAbortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);
  const cachedModelIdRef = useRef<number | null>(null);


  // Each explicit seed species is a potential initial-amount scan, even when
  // its BNGL initial expression is a numeric literal or zero.
  const parameterTypeMap = useMemo(() => {
    const map: Record<string, 'parameter' | 'species'> = Object.create(null);
    if (!model) return map;
    for (const name of Object.keys(model.parameters)) map[name] = 'parameter';
    for (const species of model.species) {
      // When a species and parameter have the same name, prefer the parameter:
      // the worker's numeric override API cannot disambiguate those keys.
      if (!Object.hasOwn(model.parameters, species.name)) map[species.name] = 'species';
    }
    return map;
  }, [model]);

  // Use the engine's dependency rules, including derived parameters and
  // zero-argument BNGL functions, instead of guessing from a name suffix.
  const paramToSpecies = useMemo<Record<string, string[]>>(() => {
    const map: Record<string, string[]> = Object.create(null);
    if (!model) return map;
    for (const name of Object.keys(model.parameters)) {
      const species = findSeedSpeciesForParameter(model, name);
      if (species.length) map[name] = species;
    }
    return map;
  }, [model]);

  // Reverse dependency view: which parameters feed a species' initial expression.
  const speciesToParameters = useMemo(() => {
    const map: Record<string, string[]> = Object.create(null);
    for (const [parameter, speciesNames] of Object.entries(paramToSpecies)) {
      for (const speciesName of speciesNames) (map[speciesName] ??= []).push(parameter);
    }
    return map;
  }, [paramToSpecies]);

  // Put all automatically detected initial-condition controls before rate
  // parameters, with direct initial-amount scans for constant seeds between
  // them. Parameter-driven species only join the direct list on request.
  const parameterNames = useMemo(() => {
    if (!model) return [];
    const parameters = Object.keys(model.parameters);
    const seedParameters = parameters.filter(name => paramToSpecies[name]?.length);
    const otherParameters = parameters.filter(name => !paramToSpecies[name]?.length);
    const directSeeds = [...new Set(model.species.map(species => species.name))]
      .filter(name => parameterTypeMap[name] === 'species')
      .filter(name => showAllSpeciesScans || !Object.hasOwn(speciesToParameters, name));
    return [...seedParameters, ...directSeeds, ...otherParameters];
  }, [model, parameterTypeMap, paramToSpecies, speciesToParameters, showAllSpeciesScans]);

  const observableNames = useMemo(() => (model ? model.observables.map((obs) => obs.name) : []), [model]);
  const observableKey = observableNames.join('\0');
  const [prevObservableKey, setPrevObservableKey] = useState(observableKey);
  if (observableKey !== prevObservableKey) {
    setPrevObservableKey(observableKey);
    if (!observableNames.includes(selectedObservable)) {
      setSelectedObservable(observableNames[0] ?? '');
    }
  }

  const speciesMap = useMemo(() => {
    const map = new Map<string, NonNullable<BNGLModel['species']>[number]>();
    if (model) {
      model.species.forEach(s => map.set(s.name, s));
    }
    return map;
  }, [model]);



  const effectiveParameter1 = (parameter1 && parameterNames.includes(parameter1))
    ? parameter1
    : (parameterNames[0] ?? '');

  const effectiveParameter2 = (parameter2 && parameterNames.includes(parameter2) && parameter2 !== effectiveParameter1)
    ? parameter2
    : (parameterNames.find((name) => name !== effectiveParameter1) ?? parameterNames[0] ?? '');

  // Reset state when model changes
  const [prevModel, setPrevModel] = useState<BNGLModel | null>(model);
  if (model !== prevModel) {
    setPrevModel(model);
    setParam1Start('');
    setParam1End('');
    setParam2Start('');
    setParam2End('');
    setParameter1('');
    setParameter2('');
    setSelectedObservable(observableNames[0] ?? '');
    setCompletedScan(null);
  }

  // Both 2D axes can target the same seed: one through the parameter that
  // defines it, the other through a direct amount. The direct amount wins, so
  // the combination is legal but the parameter axis would have no effect.
  const initialAmountConflict = (() => {
    if (scanType !== '2d' || !effectiveParameter1 || !effectiveParameter2 || effectiveParameter1 === effectiveParameter2) return null;
    const isDirectScan = (name: string) => parameterTypeMap[name] === 'species';
    for (const species of [effectiveParameter1, effectiveParameter2].filter(isDirectScan)) {
      const driver = [effectiveParameter1, effectiveParameter2]
        .filter(name => !isDirectScan(name))
        .find(parameter => paramToSpecies[parameter]?.includes(species));
      if (driver) return { species, parameter: driver };
    }
    return null;
  })();

  const cancelActiveScan = useCallback((reason?: string) => {
    const controller = scanAbortControllerRef.current;
    if (controller) {
      controller.abort(reason ?? 'Parameter scan cancelled.');
      scanAbortControllerRef.current = null;
    }
  }, []);

  const oneDChartData = useMemo(() => {
    if (!oneDResult) return [];
    return oneDResult.values.map((entry) => ({
      [oneDResult.parameterName]: entry.parameterValue,
      ...entry.observables,
    }));
  }, [oneDResult]);

  const oneDChartSeries = useMemo<TimeSeriesSeries[]>(() => {
    return observableNames.map((obs, i) => ({
      name: obs,
      color: CHART_COLORS[i % CHART_COLORS.length]
    }));
  }, [observableNames]);


  const heatmapData = useMemo(() => {
    if (!twoDResult || !selectedObservable) return null;
    const matrix = twoDResult.grid[selectedObservable];
    if (!matrix) return null;
    let min = Infinity;
    let max = -Infinity;
    matrix.forEach((row) => {
      row.forEach((value) => {
        if (value < min) min = value;
        if (value > max) max = value;
      });
    });
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0;
      max = 0;
    }
    return { matrix, min, max };
  }, [twoDResult, selectedObservable]);

  const heatmapPoints = useMemo(() => {
    if (!twoDResult || !selectedObservable) return [] as { x: number; y: number; value: number }[];
    const grid = twoDResult.grid[selectedObservable];
    const points: { x: number; y: number; value: number }[] = [];
    for (let yi = 0; yi < twoDResult.yValues.length; yi += 1) {
      for (let xi = 0; xi < twoDResult.xValues.length; xi += 1) {
        points.push({ x: twoDResult.xValues[xi], y: twoDResult.yValues[yi], value: grid[yi][xi] });
      }
    }
    return points;
  }, [twoDResult, selectedObservable]);

  // Do not early-return here; use `guardMessage` in the JSX so hook order stays stable across renders.

  // Bounds must use the quantity being scanned. For a seed amount of 2*L0,
  // scanning L0=10 must center around 10, not the seed concentration 20.
  const baseParam1 = useMemo(() => {
    if (!effectiveParameter1 || !model) return undefined;
    return parameterTypeMap[effectiveParameter1] === 'parameter'
      ? model.parameters[effectiveParameter1]
      : speciesMap.get(effectiveParameter1)?.initialConcentration;
  }, [effectiveParameter1, model, parameterTypeMap, speciesMap]);

  const baseParam2 = useMemo(() => {
    if (!effectiveParameter2 || !model) return undefined;
    return parameterTypeMap[effectiveParameter2] === 'parameter'
      ? model.parameters[effectiveParameter2]
      : speciesMap.get(effectiveParameter2)?.initialConcentration;
  }, [effectiveParameter2, model, parameterTypeMap, speciesMap]);

  const [defaultParam1Lower, defaultParam1Upper] = useMemo(() => {
    if (baseParam1 === undefined) return [0, 0];
    return computeDefaultBounds(baseParam1);
  }, [baseParam1]);

  const [defaultParam2Lower, defaultParam2Upper] = useMemo(() => {
    if (baseParam2 === undefined) return [0, 0];
    return computeDefaultBounds(baseParam2);
  }, [baseParam2]);

  const defaultParam1Start = baseParam1 !== undefined ? roundForInput(defaultParam1Lower) : '';
  const defaultParam1End = baseParam1 !== undefined ? roundForInput(defaultParam1Upper) : '';
  const defaultParam2Start = baseParam2 !== undefined ? roundForInput(defaultParam2Lower) : '';
  const defaultParam2End = baseParam2 !== undefined ? roundForInput(defaultParam2Upper) : '';

  const effectiveParam1Start = param1Start !== '' ? param1Start : defaultParam1Start;
  const effectiveParam1End = param1End !== '' ? param1End : defaultParam1End;
  const effectiveParam2Start = param2Start !== '' ? param2Start : defaultParam2Start;
  const effectiveParam2End = param2End !== '' ? param2End : defaultParam2End;

  // Both scan axes share one layout, so their dropdowns and hints cannot drift
  // apart. Each entry states which scan it performs: a parameter scan
  // recalculates every dependent seed, a direct scan pins one species' amount.
  const scanAxes = [
    {
      axis: 1 as const,
      selected: effectiveParameter1,
      onSelect: (val: string) => {
        setParameter1(val);
        setParam1Start('');
        setParam1End('');
      },
      start: param1Start,
      onStart: setParam1Start,
      end: param1End,
      onEnd: setParam1End,
      steps: param1Steps,
      onSteps: setParam1Steps,
      defaultStart: defaultParam1Start,
      defaultEnd: defaultParam1End,
    },
    {
      axis: 2 as const,
      selected: effectiveParameter2,
      onSelect: (val: string) => {
        setParameter2(val);
        setParam2Start('');
        setParam2End('');
      },
      start: param2Start,
      onStart: setParam2Start,
      end: param2End,
      onEnd: setParam2End,
      steps: param2Steps,
      onSteps: setParam2Steps,
      defaultStart: defaultParam2Start,
      defaultEnd: defaultParam2End,
    },
  ];


  const scanValidation = useMemo(
    () =>
      validateParameterScanConfig({
        scanType,
        selectedObservable,
        observableNames,
        parameter1: effectiveParameter1,
        start1: effectiveParam1Start,
        end1: effectiveParam1End,
        steps1: param1Steps,
        parameter2: effectiveParameter2,
        start2: effectiveParam2Start,
        end2: effectiveParam2End,
        steps2: param2Steps,
        isLogScale,
        tEnd,
        nSteps,
      }),
    [
      scanType,
      selectedObservable,
      observableNames,
      effectiveParameter1,
      effectiveParam1Start,
      effectiveParam1End,
      param1Steps,
      effectiveParameter2,
      effectiveParam2Start,
      effectiveParam2End,
      param2Steps,
      isLogScale,
      tEnd,
      nSteps,
    ],
  );

  const canRunScan = () => scanValidation.isValid;

  const scanSettings = {
    scanType,
    parameter1: effectiveParameter1,
    parameter2: scanType === '2d' ? effectiveParameter2 : undefined,
    parameter1Range: { start: effectiveParam1Start, end: effectiveParam1End, steps: param1Steps },
    parameter2Range: scanType === '2d' ? { start: effectiveParam2Start, end: effectiveParam2End, steps: param2Steps } : undefined,
    method,
    solver: method === 'ode' ? solver : undefined,
    tEnd,
    nSteps,
    logarithmicScale: isLogScale,
  };

  const handleRunScan = async () => {
    if (!canRunScan()) return;
    if (!model) {
      setError('No model is loaded to run the scan.');
      return;
    }

    cancelActiveScan('Parameter scan replaced by a new request.');

    const start1 = Number(effectiveParam1Start);
    const end1 = Number(effectiveParam1End);
    const steps1 = Number(param1Steps);
    if (!Number.isFinite(start1) || !Number.isFinite(end1) || !Number.isSafeInteger(steps1) || steps1 < 1) {
      setError('Please provide valid numeric settings for the primary parameter.');
      return;
    }

    const tEndValue = Number(tEnd);
    const nStepsValue = Number(nSteps);
    if (!Number.isFinite(tEndValue) || tEndValue <= 0 || !Number.isSafeInteger(nStepsValue) || nStepsValue < 1) {
      setError('Simulation settings must have positive numeric values for t_end and steps.');
      return;
    }

    if (steps1 > 400 || (scanType === '2d' && steps1 * Number(param2Steps) > 400)) {
      setError('Please reduce the number of combinations (limit 400) to keep the scan responsive.');
      return;
    }
    const range1 = generateRange(start1, end1, steps1, isLogScale);
    let totalRuns = range1.length;
    let range2: number[] = [];

    if (scanType === '2d') {
      const start2 = Number(effectiveParam2Start);
      const end2 = Number(effectiveParam2End);
      const steps2 = Number(param2Steps);
      if (!Number.isFinite(start2) || !Number.isFinite(end2) || !Number.isSafeInteger(steps2) || steps2 < 1) {
        setError('Please provide valid numeric settings for the second parameter.');
        return;
      }
      if (effectiveParameter2 === effectiveParameter1) {
        setError('Select two different parameters for a 2D scan.');
        return;
      }
      range2 = generateRange(start2, end2, steps2, isLogScale);
      totalRuns = range1.length * range2.length;
    }

    if (method === 'ode') {
      try {
        assertSupportedSolver(solver);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }

    setError(null);
    setIsRunning(true);
    setVisibleObservables(new Set([selectedObservable]));
    setProgress({ current: 0, total: totalRuns });
    setCompletedScan(null);

    const simulationOptions = {
      method,
      t_end: tEndValue,
      n_steps: nStepsValue,
      includeSpeciesData: false,
      includeExpandedNetwork: false,
      ...(method === 'ode' ? { solver } : {}),
    } as const;

    const controller = new AbortController();
    scanAbortControllerRef.current = controller;

    // Ensure modelId is visible in finally for best-effort release
    let modelId: number | null = null;

    try {
      const scanSource = bnglText || (typeof bnglService.getModelSource === 'function' ? bnglService.getModelSource(model) : undefined);
      const isDirectSpeciesScan =
        parameterTypeMap[effectiveParameter1] === 'species' ||
        (scanType === '2d' && parameterTypeMap[effectiveParameter2] === 'species');

      // Prefer BNG3 native C++ session_parameter_scan when scanning BNGL parameters with source available.
      if (
        scanSource &&
        !isDirectSpeciesScan &&
        typeof bnglService.parameterScan === 'function'
      ) {
        const axes =
          scanType === '1d'
            ? [{ name: effectiveParameter1, values: range1 }]
            : [
                { name: effectiveParameter1, values: range1 },
                { name: effectiveParameter2, values: range2 },
              ];
        const scanResult = await bnglService.parameterScan(
          {
            bnglSource: scanSource,
            sourceName: model.name ?? 'inline.bngl',
            parameters: axes,
            mode: 'one_phase',
            phaseOptions: {
              method,
              ...(method === 'ode' ? { solver } : {}),
              t_end: tEndValue,
              n_steps: nStepsValue,
            },
            resetState: true,
            observableNames,
          },
          { signal: controller.signal, description: `BNG3 ${scanType.toUpperCase()} parameter scan` },
        );

        if (scanResult.statusCodes.some(code => code !== 0) ||
            scanResult.points.some(point => observableNames.some(name => !Number.isFinite(point.observables[name])))) {
          throw new Error('At least one scan point failed or was truncated. No complete scan is available.');
        }
        const result = scanType === '1d' ? scanResult.oneD : scanResult.twoD;
        if (result) {
          if (isMountedRef.current && !controller.signal.aborted) {
            setCompletedScan({
              ...('grid' in result ? { twoD: result } : { oneD: result }),
              settings: scanSettings,
              source: scanSource,
              provenance: scanResult.provenance,
            });
          }
          return;
        }
      }

      // Direct initial-amount species scans or mock fallback: cache base model in worker and sweep.
      modelId = await bnglService.prepareModel(model, { signal: controller.signal });
      cachedModelIdRef.current = modelId;

      const endpoint = (simulation: Awaited<ReturnType<typeof bnglService.simulateCached>>) => {
        const last = simulation.data.at(-1);
        if (simulation.truncated || !last || observableNames.some(name => !Number.isFinite(last[name]))) {
          throw new Error('Incomplete or non-finite scan endpoint.');
        }
        return Object.fromEntries(observableNames.map(name => [name, last[name]]));
      };

      if (scanType === '1d') {
        const result: OneDResult = { parameterName: effectiveParameter1, values: [] };
        let completed = 0;
        for (const value of range1) {
          // The engine refreshes all dependent species using their complete
          // initial expressions; copying `value` to seeds breaks 2*L0, etc.
          const overrides: Record<string, number> = { [effectiveParameter1]: value };

          const simResults = await bnglService.simulateCached(modelId, overrides, simulationOptions, {
            signal: controller.signal,
            description: `Parameter scan (${effectiveParameter1}=${value})`,
          });
          const observables = endpoint(simResults);
          result.values.push({ parameterValue: value, observables });
          completed += 1;
          if (isMountedRef.current) setProgress({ current: completed, total: totalRuns });
        }
        if (isMountedRef.current && !controller.signal.aborted) {
          setCompletedScan({ oneD: result, settings: scanSettings, source: scanSource || null });
        }
      } else {
        const grid: Record<string, number[][]> = {};
        observableNames.forEach((name) => {
          grid[name] = range2.map(() => new Array(range1.length).fill(0));
        });
        let completed = 0;
        for (let yi = 0; yi < range2.length; yi += 1) {
          for (let xi = 0; xi < range1.length; xi += 1) {
            const overrides: Record<string, number> = {
              [effectiveParameter1]: range1[xi],
              [effectiveParameter2]: range2[yi],
            };
            const simResults = await bnglService.simulateCached(modelId, overrides, simulationOptions, {
              signal: controller.signal,
              description: `2D parameter scan (${effectiveParameter1}, ${effectiveParameter2})`,
            });
            const last = endpoint(simResults);
            observableNames.forEach(name => { grid[name][yi][xi] = last[name]; });
            completed += 1;
            if (isMountedRef.current) setProgress({ current: completed, total: totalRuns });
          }
        }
        if (isMountedRef.current && !controller.signal.aborted) {
          setCompletedScan({
            twoD: {
              parameterNames: [effectiveParameter1, effectiveParameter2],
              xValues: range1,
              yValues: range2,
              grid,
            },
            settings: scanSettings,
            source: scanSource || null,
          });
        }
      }
    } catch (scanError) {
      if (scanError instanceof DOMException && scanError.name === 'AbortError') {
        const cancelledByUser = scanError.message?.includes('cancelled by user');
        if (isMountedRef.current) setError(cancelledByUser ? 'Parameter scan was cancelled.' : null);
      } else {
        const message = scanError instanceof Error ? scanError.message : String(scanError);
        if (isMountedRef.current) setError(`Parameter scan failed: ${message}`);
        if (isMountedRef.current) setCompletedScan(null);
      }
    } finally {
      if (isMountedRef.current) setIsRunning(false);
      const wasAborted = controller.signal.aborted;
      if (scanAbortControllerRef.current === controller) scanAbortControllerRef.current = null;

      // Best-effort release of the prepared model to avoid leaking cached worker state.
      if (typeof modelId === 'number') {
        bnglService.releaseModel(modelId).catch((err) => {

          console.warn('Failed to release cached model after parameter scan', modelId, err);
        });
        if (cachedModelIdRef.current === modelId) cachedModelIdRef.current = null;
      }

      if (!wasAborted) {
        if (isMountedRef.current) setProgress((current) => ({ ...current, current: current.total }));
      }
    }
  };

  // Release any cached model when this component unmounts or when the model changes.
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      // Abort any running scan promptly
      const controller = scanAbortControllerRef.current;
      if (controller) {
        try {
          controller.abort('Component unmounted: aborting parameter scan.');
        } catch (e) {
          // ignore
        }
        scanAbortControllerRef.current = null;
      }

      const id = cachedModelIdRef.current;
      if (typeof id === 'number') {
        bnglService.releaseModel(id).catch((err) => {

          console.warn('Failed to release cached model on ParameterScanTab unmount', id, err);
        });
        cachedModelIdRef.current = null;
      }
    };
  }, [model]);

  const scanExportDescriptor = useMemo(() => {
    const result = oneDResult ?? twoDResult;
    if (!completedScan || !result) return null;

    const fullRows = oneDResult
      ? oneDResult.values.flatMap((entry) => Object.entries(entry.observables).map(([observable, value]) => ({
        parameter_name: oneDResult.parameterName,
        parameter_value: entry.parameterValue,
        observable,
        value,
      })))
      : twoDResult!.yValues.flatMap((yValue, yIndex) => twoDResult!.xValues.flatMap((xValue, xIndex) =>
        Object.keys(twoDResult!.grid).map((observable) => ({
          parameter1_name: twoDResult!.parameterNames[0],
          parameter1_value: xValue,
          parameter2_name: twoDResult!.parameterNames[1],
          parameter2_value: yValue,
          observable,
          value: twoDResult!.grid[observable][yIndex][xIndex],
        }))
      ));

    const currentRows = oneDResult
      ? oneDResult.values.flatMap((entry) => Object.entries(entry.observables)
        .filter(([observable]) => visibleObservables.has(observable))
        .map(([observable, value]) => ({
          parameter_name: oneDResult.parameterName,
          parameter_value: entry.parameterValue,
          observable,
          value,
        })))
      : selectedObservable && twoDResult
        ? twoDResult.yValues.flatMap((yValue, yIndex) => twoDResult.xValues.map((xValue, xIndex) => ({
          parameter1_name: twoDResult.parameterNames[0],
          parameter1_value: xValue,
          parameter2_name: twoDResult.parameterNames[1],
          parameter2_value: yValue,
          observable: selectedObservable,
          value: twoDResult.grid[selectedObservable]?.[yIndex]?.[xIndex] ?? 0,
        })))
        : [];

    const fullHeaders = oneDResult
      ? ['parameter_name', 'parameter_value', 'observable', 'value']
      : ['parameter1_name', 'parameter1_value', 'parameter2_name', 'parameter2_value', 'observable', 'value'];

    return createStructuredAnalysisResultsExportDescriptor({
      analysisType: 'Parameter scan',
      filenamePrefix: 'parameter-scan',
      result,
      resultFileName: 'scan-result',
      resultLabel: 'Complete scan result',
      resultDescription: 'All computed parameter-scan values and the selected observable surface or curve.',
      modelSource: completedScan.source,
      settings: { ...completedScan.settings, selectedObservable },
      fullTable: {
        path: 'data/scan-values.csv',
        label: 'Complete scan table',
        description: 'Long-form table containing every computed parameter combination, observable, and value.',
        rows: fullRows,
        headers: fullHeaders,
      },
      currentTable: currentRows.length > 0 ? {
        path: 'data/current-view.csv',
        label: 'Current scan view',
        description: 'The currently selected observable or visible-observable subset.',
        rows: currentRows,
        headers: fullHeaders,
      } : undefined,
    });
  }, [completedScan, oneDResult, twoDResult, selectedObservable, visibleObservables]);

  const settingsChanged = completedScan &&
    JSON.stringify(completedScan.settings) !== JSON.stringify(scanSettings);

  const guardMessage = !model
    ? 'Parse a model to set up a parameter scan.'
    : parameterNames.length === 0
      ? 'The current model does not declare any parameters to scan.'
      : null;

  return (
    <div className="space-y-6">
      <Card className="space-y-6">
        <div>
            <div className="flex flex-wrap gap-4 items-center" role="radiogroup" aria-label="Scan dimension">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200">
              <input type="radio" value="1d" checked={scanType === '1d'} onChange={() => setScanType('1d')} aria-checked={scanType === '1d'} />
              1D Scan
            </label>
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200">
              <input type="radio" value="2d" checked={scanType === '2d'} onChange={() => setScanType('2d')} aria-checked={scanType === '2d'} />
              2D Scan
            </label>
            <label className="flex items-center gap-2 ml-2 text-sm text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={isLogScale}
                onChange={(evt) => setIsLogScale(evt.target.checked)}
                className="rounded border-slate-300 dark:border-slate-600 text-primary focus:ring-primary"
              />
              Log scale
            </label>
            <label
              className="flex items-center gap-2 ml-2 text-sm text-slate-600 dark:text-slate-300"
              title="Show species initial amounts as scan choices. Choosing one sets that species amount directly and overrides its defining expression."
            >
              <input
                type="checkbox"
                checked={showAllSpeciesScans}
                onChange={(evt) => setShowAllSpeciesScans(evt.target.checked)}
                className="rounded border-slate-300 dark:border-slate-600 text-primary focus:ring-primary"
              />
              Show species initial amounts
            </label>
            {isLogScale && (Number(effectiveParam1Start) <= 0 || Number(effectiveParam1End) <= 0) && (
              <div className="text-xs text-red-600 dark:text-red-400 ml-3">Log scale requires positive start/end values for parameter 1.</div>
            )}
            {scanType === '2d' && isLogScale && (Number(effectiveParam2Start) <= 0 || Number(effectiveParam2End) <= 0) && (
              <div className="text-xs text-red-600 dark:text-red-400 ml-3">Log scale requires positive start/end values for parameter 2.</div>
            )}
          </div>
        </div>

        <div className="grid gap-6 md:grid-cols-2">
          {scanAxes.filter(({ axis }) => axis === 1 || scanType === '2d').map(({
            axis, selected, onSelect, start, onStart, end, onEnd, steps, onSteps, defaultStart, defaultEnd,
          }) => {
            const isDirectScan = parameterTypeMap[selected] === 'species';
            const drivers = speciesToParameters[selected];
            const initializes = paramToSpecies[selected];
            return (
              <div className="space-y-3" key={axis}>
                <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Parameter {axis}</h3>
                <label htmlFor={`ps-param${axis}`} className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  {axis === 1 ? 'Parameter or species amount' : 'Second parameter or species amount'}
                </label>
                <Select id={`ps-param${axis}`} value={selected} onChange={(event) => onSelect(event.target.value)} className="w-full min-w-0">
                  {parameterNames.map((name) => {
                    const nameDrivers = speciesToParameters[name];
                    const initializesSpecies = paramToSpecies[name];
                    const label = parameterTypeMap[name] === 'species'
                      ? (nameDrivers?.length
                        ? `${name} — direct initial amount (ignores ${nameDrivers.join(', ')})`
                        : `${name} — direct initial amount`)
                      : (initializesSpecies?.length
                        ? `${name} — parameter (initializes ${initializesSpecies.join(', ')})`
                        : `${name} — parameter`);
                    return (
                      <option key={name} value={name}>
                        {label}
                      </option>
                    );
                  })}
                </Select>
                <div className="text-xs text-slate-500 dark:text-slate-300">
                  {isDirectScan
                    ? (drivers?.length
                      ? `Numbers set the initial amount of ${selected} directly, overriding its defining expression (${drivers.join(', ')}).`
                      : `Numbers set the initial amount of ${selected} directly.`)
                    : 'Scan the parameter itself; all dependent initial species are recalculated automatically.'}
                </div>
                {!isDirectScan && initializes?.length ? (
                  <div className="text-xs text-amber-800 dark:text-amber-300">
                    Scanning this parameter will also update the initial amount of species: {initializes.join(', ')}.
                  </div>
                ) : null}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label htmlFor={`ps-start${axis}`} className="block text-xs font-medium text-slate-600 dark:text-slate-400">Start value</label>
                    <Input
                      id={`ps-start${axis}`}
                      type="number"
                      value={start}
                      aria-invalid={Boolean(axis === 1 ? scanValidation.fieldErrors.start1 : scanValidation.fieldErrors.start2)}
                      onChange={(event) => onStart(event.target.value)}
                      placeholder={defaultStart || 'Enter start'}
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={`ps-end${axis}`} className="block text-xs font-medium text-slate-600 dark:text-slate-400">End value</label>
                    <Input
                      id={`ps-end${axis}`}
                      type="number"
                      value={end}
                      aria-invalid={Boolean(axis === 1 ? scanValidation.fieldErrors.end1 : scanValidation.fieldErrors.end2)}
                      onChange={(event) => onEnd(event.target.value)}
                      placeholder={defaultEnd || 'Enter end'}
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={`ps-scan-steps${axis}`} className="block text-xs font-medium text-slate-600 dark:text-slate-400">Scan points</label>
                    <Input
                      id={`ps-scan-steps${axis}`}
                      type="number"
                      value={steps}
                      min={1}
                      max={400}
                      step={1}
                      aria-invalid={Boolean(axis === 1 ? scanValidation.fieldErrors.steps1 : scanValidation.fieldErrors.steps2)}
                      onChange={(event) => onSteps(event.target.value)}
                      placeholder="e.g. 20"
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {initialAmountConflict && (
          <div role="note" className="text-xs text-amber-700 dark:text-amber-400">
            {initialAmountConflict.parameter} initializes {initialAmountConflict.species}, but this scan also sets{' '}
            {initialAmountConflict.species}'s initial amount directly. The direct amount wins, so varying{' '}
            {initialAmountConflict.parameter} will not change {initialAmountConflict.species}.
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-4">
          <div className="space-y-1">
            <label htmlFor="ps-method" className="block text-sm font-medium text-slate-700 dark:text-slate-300">Method</label>
            <Select id="ps-method" value={method} onChange={(event) => setMethod(event.target.value as 'ode' | 'ssa')}>
              <option value="ode">ODE</option>
              <option value="ssa">SSA (Stochastic)</option>
            </Select>
          </div>
          {method === 'ode' && (
            <div className="space-y-1">
              <label htmlFor="ps-solver" className="block text-sm font-medium text-slate-700 dark:text-slate-300">Solver</label>
              <Select id="ps-solver" value={solver} onChange={(event) => setSolver(event.target.value as typeof solver)}>
                <option value="cvode">CVODE (Recommended)</option>
                <option value="cvode_sparse">CVODE Sparse</option>
                <option value="rk4">RK4 (Fixed-step)</option>
                <option value="auto">Auto</option>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <label htmlFor="ps-t-end" className="block text-sm font-medium text-slate-700 dark:text-slate-300">t_end</label>
            <Input
              id="ps-t-end"
              type="number"
              value={tEnd}
              min={0}
              step="any"
              aria-invalid={Boolean(scanValidation.fieldErrors.tEnd)}
              onChange={(event) => setTEnd(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="ps-steps" className="block text-sm font-medium text-slate-700 dark:text-slate-300">Steps</label>
            <Input
              id="ps-steps"
              type="number"
              value={nSteps}
              min={1}
              step={1}
              aria-invalid={Boolean(scanValidation.fieldErrors.nSteps)}
              onChange={(event) => setNSteps(event.target.value)}
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-3 items-center justify-between">
          <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <label htmlFor="ps-observable" className="text-sm font-medium text-slate-600 dark:text-slate-300">Select an observable:</label>
            <Select
              id="ps-observable"
              value={selectedObservable}
              onChange={(event) => {
                const name = event.target.value;
                setSelectedObservable(name);
                setVisibleObservables(new Set(name ? [name] : []));
              }}
              className="w-48"
            >
              <option value="">Choose an observable</option>
              {observableNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex gap-2">
            <Button variant="subtle" onClick={() => {
              cancelActiveScan('Parameter scan cancelled by user.');
              setCompletedScan(null);
              setError(null);
              setProgress({ current: 0, total: 0 });
            }}>
              Clear Results
            </Button>
            {isRunning && (
              <Button variant="danger" onClick={() => cancelActiveScan('Parameter scan cancelled by user.')}>Cancel Scan</Button>
            )}
            <Button onClick={handleRunScan} disabled={isRunning || !canRunScan()}>
              {isRunning ? 'Running…' : 'Run Scan'}
            </Button>
          </div>
        </div>
        {!isRunning && !scanValidation.isValid && (
          <div
            role="alert"
            className="rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 space-y-0.5"
          >
            {scanValidation.errors.map((msg) => (
              <p key={msg}>{msg}</p>
            ))}
          </div>
        )}
      </Card>

      {error && (
        <div className="border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-900/30 text-red-700 dark:text-red-200 px-4 py-3 rounded-md" role="alert">
          {error}
        </div>
      )}



      {isRunning && (
        <div className="w-full">
          <div className="flex items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
            <LoadingSpinner className="w-5 h-5" />
            <span>
              Running simulations… {progress.current} / {progress.total}
            </span>
          </div>
          <div className="w-full bg-slate-200 rounded-full h-2.5 dark:bg-slate-700 mt-3">
            <div
              className="bg-primary h-2.5 rounded-full transition-all duration-300"
              style={{ width: `${(progress.current / Math.max(1, progress.total)) * 100}%` }}
            />
          </div>
        </div>
      )}

      {settingsChanged && (
        <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
          Results and export still show the previous scan. Run Scan again to apply your changes.
        </p>
      )}
      {guardMessage ? (
        <div className="text-slate-500 dark:text-slate-300">{guardMessage}</div>
      ) : oneDResult && oneDResult.values.length > 0 && (
        <Card className="space-y-6">
          <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-100">1D Scan Results</h3>
          {selectedObservable && oneDChartData.length > 0 ? (
            <div className="h-[450px]">
              <TimeSeriesChart
                data={oneDChartData}
                series={oneDChartSeries}
                xAxisKey={oneDResult.parameterName}
                xAxisLabel={oneDResult.parameterName}
                yAxisLabel="Observable Value"
                visibleSeries={visibleObservables}
                onSeriesToggle={(name) => setVisibleObservables(toggleSetMember(visibleObservables, name))}
                onSeriesIsolate={(name) => {
                  if (visibleObservables.size === 1 && visibleObservables.has(name)) {
                    setVisibleObservables(new Set(observableNames));
                  } else {
                    setVisibleObservables(new Set([name]));
                  }
                }}
                allowZoom={true}
                allowScale={true}
              />
            </div>
          ) : (
            <p className="text-sm text-slate-500 dark:text-slate-300">Select an observable to visualize the scan.</p>
          )}

          <div className="text-center text-xs text-slate-500 dark:text-slate-300">
            Drag on the chart to zoom. Double-click to reset view.
          </div>

          <DataTable
            headers={[oneDResult.parameterName, ...observableNames]}
            rows={oneDResult.values.map((entry) => [
              formatNumber(entry.parameterValue),
              ...observableNames.map((name) => formatNumber(entry.observables[name] ?? 0)),
            ])}
          />
          <div className="flex gap-2 justify-end items-center">
            {scanProvenance?.bng3_commit && (
              <span
                className="text-[10px] font-mono text-slate-400 dark:text-slate-500 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800/60"
                title={`BNG3 commit ${scanProvenance.bng3_commit} (ABI v${scanProvenance.abi_version ?? '?'})`}
                data-testid="bng3-scan-provenance-badge"
              >
                BNG3 {scanProvenance.bng3_commit.slice(0, 8)}
              </span>
            )}
            {visibleObservables.size === 0 && (
              <span role="status" className="text-xs text-slate-600 dark:text-slate-300">
                Show a series to export the current view, or choose Full result.
              </span>
            )}
            {scanExportDescriptor && <ResultsExportControl descriptor={scanExportDescriptor} className="px-3 py-1.5 text-xs" />}
            <Button
              variant="subtle"
              onClick={() => {
                setVisibleObservables(new Set([selectedObservable]));
              }}
            >
              Reset view
            </Button>
          </div>
        </Card>
      )}

      {twoDResult && heatmapData && (
        <Card className="space-y-6">
          <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-100">2D Scan Heatmap</h3>
          <div>
            <div className="mb-3 text-sm text-slate-500 dark:text-slate-300">Heatmap of {selectedObservable} across {twoDResult.parameterNames[0]} and {twoDResult.parameterNames[1]}</div>
            <div className="w-full h-[520px]">
              <HeatmapChart
                data={heatmapPoints}
                xAxisLabel={twoDResult.parameterNames[0]}
                yAxisLabel={twoDResult.parameterNames[1]}
                zAxisLabel={selectedObservable}
              />
            </div>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-300">
            Range: {formatNumber(heatmapData.min)} – {formatNumber(heatmapData.max)} ({selectedObservable})
          </div>
          <div className="flex gap-2 justify-end items-center">
            {scanProvenance?.bng3_commit && (
              <span
                className="text-[10px] font-mono text-slate-400 dark:text-slate-500 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800/60"
                title={`BNG3 commit ${scanProvenance.bng3_commit} (ABI v${scanProvenance.abi_version ?? '?'})`}
                data-testid="bng3-scan-provenance-badge"
              >
                BNG3 {scanProvenance.bng3_commit.slice(0, 8)}
              </span>
            )}
            {scanExportDescriptor && <ResultsExportControl descriptor={scanExportDescriptor} className="px-3 py-1.5 text-xs" />}
          </div>
        </Card>
      )}
    </div>
  );
};
