import type {
  BNGLAction,
  BNGLModel,
  ConcentrationChange,
  ParameterChange,
  SimulationPhase,
} from '../../types';
import { BNGLParser } from './core/BNGLParser';

const MODEL_BLOCKS_TO_STRIP = [
  'parameters',
  'molecule types',
  'molecules',
  'seed species',
  'species',
  'compartments',
  'observables',
  'functions',
  'reaction rules',
  'reactions',
  'energy patterns',
  'population maps',
  'population types',
];

const ACTION_NAME_SET = new Set([
  'generate_network',
  'simulate',
  'simulate_ode',
  'simulate_ssa',
  'simulate_pla',
  'simulate_psa',
  'simulate_nf',
  'simulate_nfsim',
  'setconcentration',
  'addconcentration',
  'saveconcentrations',
  'resetconcentrations',
  'setparameter',
  'saveparameters',
  'resetparameters',
]);

function isSafeKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function stripCommentOutsideQuotes(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && i + 1 < line.length) {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Strip model definition blocks, remove `#` comments outside quotes, and join
 * `\` line continuations so only executable action statements remain.
 */
function extractActionText(code: string): string {
  const beginPatterns = MODEL_BLOCKS_TO_STRIP.map(
    (b) => new RegExp(`^\\s*begin\\s+${b.replace(/\s+/g, '\\s+')}\\b`, 'i'),
  );
  const endPatterns = MODEL_BLOCKS_TO_STRIP.map(
    (b) => new RegExp(`^\\s*end\\s+${b.replace(/\s+/g, '\\s+')}\\b`, 'i'),
  );

  const lines = code.split(/\r?\n/);
  const actionLines: string[] = [];
  let activeBlockIdx = -1;

  for (const rawLine of lines) {
    const noComment = stripCommentOutsideQuotes(rawLine).trimEnd();
    const trimmed = noComment.trim();
    if (!trimmed) continue;

    if (activeBlockIdx >= 0) {
      if (endPatterns[activeBlockIdx].test(trimmed)) {
        activeBlockIdx = -1;
      }
      continue;
    }

    const startedIdx = beginPatterns.findIndex((re) => re.test(trimmed));
    if (startedIdx >= 0) {
      activeBlockIdx = startedIdx;
      continue;
    }

    if (/^\s*(?:begin|end)\s+(?:model|actions)\b/i.test(trimmed)) {
      continue;
    }

    actionLines.push(trimmed);
  }

  // Join backslash line continuations
  const joined: string[] = [];
  let current = '';
  for (const line of actionLines) {
    if (line.endsWith('\\')) {
      current += line.slice(0, -1).trimEnd() + ' ';
    } else {
      current += line;
      joined.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) joined.push(current.trim());

  return joined.join('\n');
}

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = '';
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < text.length) {
        current += text[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);

    if (
      ch === delimiter &&
      parenDepth === 0 &&
      braceDepth === 0 &&
      bracketDepth === 0
    ) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseHashArgs(argsStr: string): Map<string, string> {
  const map = new Map<string, string>();
  const trimmed = argsStr.trim();
  const inner =
    trimmed.startsWith('{') && trimmed.endsWith('}')
      ? trimmed.slice(1, -1)
      : trimmed;
  if (!inner.trim()) return map;

  for (const entry of splitTopLevel(inner, ',')) {
    const arrowIdx = entry.indexOf('=>');
    if (arrowIdx < 0) continue;
    const rawKey = unquote(entry.slice(0, arrowIdx));
    const rawVal = entry.slice(arrowIdx + 2).trim();
    if (rawKey && isSafeKey(rawKey)) {
      map.set(rawKey, rawVal);
    }
  }
  return map;
}

function evalNumericArg(
  rawValue: string | undefined,
  parametersMap: Map<string, number>,
): number | undefined {
  if (rawValue === undefined) return undefined;
  const cleaned = unquote(rawValue);
  if (!cleaned) return undefined;
  const direct = Number(cleaned);
  if (Number.isFinite(direct)) return direct;
  const evaluated = BNGLParser.evaluateExpression(cleaned, parametersMap);
  return Number.isFinite(evaluated) ? evaluated : undefined;
}

function evalBoolArg(
  rawValue: string | undefined,
  parametersMap: Map<string, number>,
): boolean | undefined {
  if (rawValue === undefined) return undefined;
  const cleaned = unquote(rawValue).toLowerCase();
  if (cleaned === 'true') return true;
  if (cleaned === 'false') return false;
  const num = evalNumericArg(rawValue, parametersMap);
  return num !== undefined ? num !== 0 : undefined;
}

function parseSampleTimes(
  rawValue: string | undefined,
  parametersMap: Map<string, number>,
): number[] | undefined {
  if (!rawValue) return undefined;
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return undefined;
  const items = splitTopLevel(trimmed.slice(1, -1), ',');
  const values: number[] = [];
  for (const item of items) {
    const n = evalNumericArg(item, parametersMap);
    if (n !== undefined) values.push(n);
  }
  return values.length > 0 ? values : undefined;
}

function normalizeMethod(
  actionNameLower: string,
  methodArg?: string,
): SimulationPhase['method'] {
  if (actionNameLower === 'simulate_ode') return 'ode';
  if (actionNameLower === 'simulate_ssa') return 'ssa';
  if (actionNameLower === 'simulate_pla') return 'pla';
  if (actionNameLower === 'simulate_psa') return 'psa';
  if (actionNameLower === 'simulate_nf' || actionNameLower === 'simulate_nfsim') return 'nf';

  const normalized = unquote(methodArg ?? 'ode').toLowerCase();
  if (normalized === 'nfsim' || normalized === 'nf') return 'nf';
  if (normalized === 'ssa' || normalized === 'pla' || normalized === 'psa' || normalized === 'ode') {
    return normalized;
  }
  return 'ode';
}

interface ParsedActionCall {
  name: string;
  argsStr: string;
}

function scanActionCalls(actionText: string): ParsedActionCall[] {
  const calls: ParsedActionCall[] = [];
  const callRegex = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  let match: RegExpExecArray | null;

  while ((match = callRegex.exec(actionText)) !== null) {
    const name = match[1];
    if (!ACTION_NAME_SET.has(name.toLowerCase())) continue;

    const startIndex = match.index + match[0].length;
    let depth = 1;
    let quote: '"' | "'" | null = null;
    let endIndex = -1;

    for (let i = startIndex; i < actionText.length; i++) {
      const ch = actionText[i];
      if (quote) {
        if (ch === '\\' && i + 1 < actionText.length) {
          i++;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;
        if (depth === 0) {
          endIndex = i;
          break;
        }
      }
    }

    if (endIndex >= 0) {
      calls.push({ name, argsStr: actionText.slice(startIndex, endIndex) });
      callRegex.lastIndex = endIndex + 1;
    }
  }

  return calls;
}

function parseGenerateNetworkOptions(
  hash: Map<string, string>,
  parametersMap: Map<string, number>,
): NonNullable<BNGLModel['networkOptions']> {
  const options: NonNullable<BNGLModel['networkOptions']> = {};

  const maxStoichRaw = hash.get('max_stoich');
  if (maxStoichRaw) {
    const trimmed = maxStoichRaw.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      const stoichHash = parseHashArgs(trimmed);
      const stoichEntries = new Map<string, number>();
      for (const [mol, valStr] of stoichHash.entries()) {
        const val = evalNumericArg(valStr, parametersMap);
        if (val !== undefined) stoichEntries.set(mol, Math.floor(val));
      }
      if (stoichEntries.size > 0) {
        options.maxStoich = Object.fromEntries(stoichEntries);
      }
    } else {
      const scalar = evalNumericArg(trimmed, parametersMap);
      if (scalar !== undefined) options.maxStoich = Math.floor(scalar);
    }
  }

  const maxAgg = evalNumericArg(hash.get('max_agg'), parametersMap);
  if (maxAgg !== undefined) options.maxAgg = Math.floor(maxAgg);

  const maxIter = evalNumericArg(hash.get('max_iter'), parametersMap);
  if (maxIter !== undefined) options.maxIter = Math.floor(maxIter);

  const overwrite = evalBoolArg(hash.get('overwrite'), parametersMap);
  if (overwrite !== undefined) options.overwrite = overwrite;

  return options;
}

export interface ParsedActionsResult {
  actions: BNGLAction[];
  simulationPhases: SimulationPhase[];
  concentrationChanges: ConcentrationChange[];
  parameterChanges: ParameterChange[];
  networkOptions?: BNGLModel['networkOptions'];
  simulationOptions?: BNGLModel['simulationOptions'];
}

export function parseActionsFromBNGL(
  code: string,
  parameters: Record<string, number>,
  logDebug?: (...args: unknown[]) => void,
): ParsedActionsResult {
  const parametersMap = new Map(Object.entries(parameters));
  const actionText = extractActionText(code);
  const calls = scanActionCalls(actionText);

  const actions: BNGLAction[] = [];
  const simulationPhases: SimulationPhase[] = [];
  const concentrationChanges: ConcentrationChange[] = [];
  const parameterChanges: ParameterChange[] = [];
  let networkOptions: BNGLModel['networkOptions'];
  let simulationOptions: BNGLModel['simulationOptions'];

  for (const call of calls) {
    const lower = call.name.toLowerCase();

    if (lower === 'generate_network') {
      const hash = parseHashArgs(call.argsStr);
      networkOptions = parseGenerateNetworkOptions(hash, parametersMap);
      actions.push({ type: 'generate_network', args: { ...networkOptions } });
      logDebug?.('[parseBNGL] Parsed network options:', networkOptions);
      continue;
    }

    if (
      lower === 'simulate' ||
      lower === 'simulate_ode' ||
      lower === 'simulate_ssa' ||
      lower === 'simulate_pla' ||
      lower === 'simulate_psa' ||
      lower === 'simulate_nf' ||
      lower === 'simulate_nfsim'
    ) {
      const hash = parseHashArgs(call.argsStr);
      const method = normalizeMethod(lower, hash.get('method'));
      const t_start = evalNumericArg(hash.get('t_start'), parametersMap);
      const t_end = evalNumericArg(hash.get('t_end'), parametersMap);
      const n_steps = evalNumericArg(hash.get('n_steps'), parametersMap);
      const atol =
        evalNumericArg(hash.get('atol'), parametersMap) ??
        evalNumericArg(hash.get('atoll'), parametersMap);
      const rtol = evalNumericArg(hash.get('rtol'), parametersMap);
      const sparse = evalBoolArg(hash.get('sparse'), parametersMap);
      const cont = evalBoolArg(hash.get('continue'), parametersMap);
      const steady_state = evalBoolArg(hash.get('steady_state'), parametersMap);
      const print_functions = evalBoolArg(hash.get('print_functions'), parametersMap);
      const print_CDAT = evalBoolArg(hash.get('print_CDAT') ?? hash.get('print_cdat'), parametersMap);
      const seed = evalNumericArg(hash.get('seed'), parametersMap);
      const utl = evalNumericArg(hash.get('utl'), parametersMap);
      const gml = evalNumericArg(hash.get('gml'), parametersMap);
      const equilibrate =
        evalNumericArg(hash.get('equilibrate'), parametersMap) ??
        evalNumericArg(hash.get('equil'), parametersMap) ??
        evalNumericArg(hash.get('eq'), parametersMap);
      const poplevel = evalNumericArg(hash.get('poplevel'), parametersMap);
      const suffixRaw = hash.get('suffix');
      const suffix = suffixRaw !== undefined ? unquote(suffixRaw) : undefined;
      const stopIfRaw = hash.get('stop_if');
      const stop_if = stopIfRaw !== undefined ? unquote(stopIfRaw) : undefined;
      const sample_times = parseSampleTimes(hash.get('sample_times'), parametersMap);

      const phase: SimulationPhase = {
        method,
        t_end: t_end ?? 100,
        n_steps: n_steps !== undefined ? Math.max(1, Math.round(n_steps)) : 100,
        ...(t_start !== undefined ? { t_start } : {}),
        ...(cont !== undefined ? { continue: cont } : {}),
        ...(atol !== undefined ? { atol } : {}),
        ...(rtol !== undefined ? { rtol } : {}),
        ...(suffix ? { suffix } : {}),
        ...(sparse !== undefined ? { sparse } : {}),
        ...(steady_state !== undefined ? { steady_state } : {}),
        ...(stop_if ? { stop_if } : {}),
        ...(print_functions !== undefined ? { print_functions } : {}),
        ...(print_CDAT !== undefined ? { print_CDAT } : {}),
        ...(utl !== undefined ? { utl: Math.round(utl) } : {}),
        ...(gml !== undefined ? { gml: Math.round(gml) } : {}),
        ...(equilibrate !== undefined ? { equilibrate } : {}),
        ...(poplevel !== undefined ? { poplevel: Math.round(poplevel) } : {}),
        ...(seed !== undefined ? { seed: Math.round(seed) } : {}),
        ...(sample_times ? { sample_times } : {}),
      };

      simulationPhases.push(phase);
      actions.push({
        type: lower === 'simulate_nfsim' ? 'simulate_nf' : lower,
        args: { ...phase },
      });

      if (!simulationOptions) simulationOptions = {};
      if (t_end !== undefined) simulationOptions.t_end = t_end;
      if (n_steps !== undefined) simulationOptions.n_steps = Math.max(1, Math.round(n_steps));
      if (atol !== undefined) simulationOptions.atol = atol;
      if (rtol !== undefined) simulationOptions.rtol = rtol;
      if (sparse !== undefined) simulationOptions.sparse = sparse;
      logDebug?.('[parseBNGL] Parsed simulation phase:', phase);
      continue;
    }

    if (lower === 'setconcentration' || lower === 'addconcentration') {
      const positional = splitTopLevel(call.argsStr, ',');
      if (positional.length >= 2) {
        const species = unquote(positional[0]);
        const rawVal = unquote(positional[1]);
        const evaluated = evalNumericArg(rawVal, parametersMap);
        const mode = lower === 'addconcentration' ? 'add' : 'set';
        concentrationChanges.push({
          species,
          value: evaluated !== undefined ? evaluated : rawVal,
          mode,
          afterPhaseIndex: simulationPhases.length - 1,
        });
        actions.push({ type: call.name, args: { species, value: rawVal } });
      }
      continue;
    }

    if (lower === 'saveconcentrations' || lower === 'resetconcentrations') {
      const positional = splitTopLevel(call.argsStr, ',');
      const label = positional[0] ? unquote(positional[0]) : undefined;
      const mode = lower === 'saveconcentrations' ? 'save' : 'reset';
      concentrationChanges.push({
        species: '',
        value: 0,
        mode,
        afterPhaseIndex: simulationPhases.length - 1,
        ...(label ? { label } : {}),
      });
      actions.push({ type: call.name, args: label ? { label } : {} });
      continue;
    }

    if (lower === 'setparameter') {
      const positional = splitTopLevel(call.argsStr, ',');
      if (positional.length >= 2) {
        const parameter = unquote(positional[0]);
        const rawVal = unquote(positional[1]);
        const evaluated = evalNumericArg(rawVal, parametersMap);
        parameterChanges.push({
          parameter,
          value: evaluated !== undefined ? evaluated : rawVal,
          mode: 'set',
          afterPhaseIndex: simulationPhases.length - 1,
        });
        actions.push({ type: 'setParameter', args: { parameter, value: rawVal } });
      }
      continue;
    }

    if (lower === 'saveparameters' || lower === 'resetparameters') {
      const positional = splitTopLevel(call.argsStr, ',');
      const label = positional[0] ? unquote(positional[0]) : undefined;
      const mode = lower === 'saveparameters' ? 'save' : 'reset';
      parameterChanges.push({
        parameter: '',
        value: 0,
        mode,
        afterPhaseIndex: simulationPhases.length - 1,
        ...(label ? { label } : {}),
      });
      actions.push({ type: call.name, args: label ? { label } : {} });
    }
  }

  return {
    actions,
    simulationPhases,
    concentrationChanges,
    parameterChanges,
    ...(networkOptions ? { networkOptions } : {}),
    ...(simulationOptions ? { simulationOptions } : {}),
  };
}
