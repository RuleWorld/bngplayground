import {
  exprToString,
  substitute,
  symVar,
  type SymExpr,
} from './bngl/symbolic/SymbolicExpr';
import type { SymbolicODESystem } from './bngl/symbolic/SymbolicODE';
import type { BNGLModel } from '../types';
import { getRegisteredModelSource } from './modelSourceRegistry';

function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return '0';
  return String(v);
}

const speciesVarName = (i: number) => `S${i + 1}`;

/** Renders a pre-built SymbolicODESystem to XPPAUT `.ode` text. */
export function symbolicODEToXPP(system: SymbolicODESystem, modelName: string, warnings: string[] = []): string {
  const { speciesNames, parameterNames, parameterValues, rhs, initialConcentrations } = system;

  const renderedRhs = rhs.map((expr: SymExpr) => {
    let e = expr;
    speciesNames.forEach((sp, i) => {
      e = substitute(e, sp, symVar(speciesVarName(i)));
    });
    return exprToString(e);
  });

  const lines: string[] = [];
  lines.push(`# ${modelName}.ode`);
  lines.push('# ODE system exported by BNG Playground (mass-action).');
  lines.push('#');
  if (warnings.length > 0) {
    lines.push('# !! WARNING - this export may not match the simulator for this model:');
    warnings.forEach((w) => lines.push(`#   - ${w}`));
    lines.push('#');
  }
  lines.push('# ---- Species legend ----');
  speciesNames.forEach((sp, i) => lines.push(`#   ${speciesVarName(i)} = ${sp}`));
  lines.push('');
  lines.push('# ---- Parameters ----');
  if (parameterNames.length === 0) lines.push('# (no named parameters)');
  else parameterNames.forEach((name, i) => lines.push(`par ${name}=${fmtNum(parameterValues?.[i] ?? 0)}`));
  lines.push('');
  lines.push('# ---- Initial conditions ----');
  speciesNames.forEach((_, i) => lines.push(`init ${speciesVarName(i)}=${fmtNum(initialConcentrations[i] ?? 0)}`));
  lines.push('');
  lines.push('# ---- ODEs ----');
  renderedRhs.forEach((r, i) => lines.push(`d${speciesVarName(i)}/dt=${r}`));
  lines.push('');
  lines.push('done');
  lines.push('');
  return lines.join('\n');
}

export async function exportModelToODE(
  model: BNGLModel,
  modelName = 'model',
  bnglSource?: string,
): Promise<string> {
  const source = bnglSource ?? getRegisteredModelSource(model);
  if (!source?.trim()) {
    throw new Error('ODE export requires original BNGL source for BNG3 interchange.');
  }
  return await exportModelToODEWithBng3(source, modelName);
}

export async function exportModelToODEWithBng3(
  bnglSource: string,
  modelName = 'model',
  parameterOverrides?: Record<string, number>,
): Promise<string> {
  const { bnglService } = await import('./bnglService');
  const res = await bnglService.interchangeExport('ode', {
    bnglSource,
    parameterOverrides,
    exportOptions: { model_name: modelName },
  });
  const provLine = res.provenance?.bng3_commit
    ? `# BNG3 commit: ${res.provenance.bng3_commit} (abi_version=${res.provenance.abi_version})\n`
    : '';
  return provLine && !res.text.includes('BNG3 commit:') ? `${provLine}${res.text}` : res.text;
}
