import { BNGLModel, generateSedML, SedMLExportOptions } from '@bngplayground/engine';
import { bnglService } from './bnglService';

export const exportToSedMLWithBng3 = async (
  bnglSource: string,
  options?: {
    modelName?: string;
    method?: string;
    t_start?: number;
    t_end?: number;
    n_steps?: number;
    observables?: string[];
    atol?: number;
    rtol?: number;
  },
  parameterOverrides?: Record<string, number>,
): Promise<string> => {
  const res = await bnglService.interchangeExport('sedml', {
    bnglSource,
    parameterOverrides,
    exportOptions: {
      model_name: options?.modelName || 'model',
      method: options?.method || 'ode',
      t_start: options?.t_start ?? 0,
      t_end: options?.t_end ?? 100,
      n_steps: options?.n_steps ?? 100,
      ...(options?.observables ? { observables: options.observables } : {}),
      ...(options?.atol !== undefined ? { atol: options.atol } : {}),
      ...(options?.rtol !== undefined ? { rtol: options.rtol } : {}),
    },
  });
  return res.text;
};

/**
 * Service to export BNGL models to SED-ML
 */
export const exportToSedML = (model: BNGLModel, options?: Partial<SedMLExportOptions>): string => {
  const defaultOptions: SedMLExportOptions = {
    method: 'ode',
    t_end: 100,
    n_steps: 100,
    ...options
  };

  return generateSedML(model, defaultOptions);
};

export default exportToSedML;
