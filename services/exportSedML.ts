import type { BNGLModel } from '../types';
import { bnglService } from './bnglService';
import { getRegisteredModelSource } from './modelSourceRegistry';
import { resolveAutoMethod } from './bngl/simulationOptions';

type SedMLMethod = 'ode' | 'ssa' | 'nf';

/**
 * Resolves a playground simulation method (including 'default'/Auto and 'nfsim')
 * to the concrete method keyword accepted by BNG3's SED-ML / COMBINE exporter.
 */
export function normalizeSedMLMethod(method?: string, model?: BNGLModel): SedMLMethod {
  const raw = (method ?? '').trim().toLowerCase();
  const resolved =
    !raw || raw === 'default'
      ? model
        ? resolveAutoMethod(model, 'default')
        : 'ode'
      : raw;

  if (resolved === 'ode') return 'ode';
  if (resolved === 'ssa') return 'ssa';
  if (resolved === 'nf' || resolved === 'nfsim') return 'nf';

  throw new Error(
    `SED-ML / COMBINE export supports ODE, SSA, and NFsim methods (currently selected: ${resolved.toUpperCase()}). Switch Simulation Options to ODE, SSA, or NFsim and try again.`,
  );
}

export interface SedMLExportOptions {
  modelName?: string;
  method?: string;
  t_start?: number;
  t_end?: number;
  n_steps?: number;
  observables?: string[];
  atol?: number;
  rtol?: number;
}

export const exportToSedMLWithBng3 = async (
  bnglSource: string,
  options?: SedMLExportOptions,
  parameterOverrides?: Record<string, number>,
): Promise<string> => {
  const normalizedMethod = normalizeSedMLMethod(options?.method);
  const res = await bnglService.interchangeExport('sedml', {
    bnglSource,
    parameterOverrides,
    exportOptions: {
      model_name: options?.modelName || 'model',
      method: normalizedMethod,
      t_start: options?.t_start ?? 0,
      t_end: options?.t_end ?? 100,
      n_steps: options?.n_steps ?? 100,
      ...(options?.observables ? { observables: options.observables } : {}),
      ...(options?.atol !== undefined ? { atol: options.atol } : {}),
      ...(options?.rtol !== undefined ? { rtol: options.rtol } : {}),
    },
  });
  if (res.provenance?.bng3_commit && !res.text.includes('BNG3 commit:')) {
    const comment = `<!-- BNG3 commit: ${res.provenance.bng3_commit} (abi_version=${res.provenance.abi_version}) -->\n`;
    return res.text.startsWith('<?xml')
      ? res.text.replace(/(<\?xml[^>]*>\s*)/i, `$1${comment}`)
      : `${comment}${res.text}`;
  }
  return res.text;
};

export const exportToSedML = async (
  model: BNGLModel,
  options?: Partial<SedMLExportOptions>,
  bnglSource?: string,
): Promise<string> => {
  const source = bnglSource ?? getRegisteredModelSource(model);
  if (!source?.trim()) {
    throw new Error('SED-ML export requires original BNGL source for BNG3 interchange.');
  }
  const normalizedMethod = normalizeSedMLMethod(options?.method, model);
  return await exportToSedMLWithBng3(source, { ...options, method: normalizedMethod });
};

export default exportToSedML;
