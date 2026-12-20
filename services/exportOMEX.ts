import type { BNGLModel } from '../types';
import { bnglService } from './bnglService';
import { getRegisteredModelSource } from './modelSourceRegistry';
import { normalizeSedMLMethod } from './exportSedML';

export interface OMEXExportOptions {
  modelName?: string;
  simulationOptions?: {
    method?: string;
    t_start?: number;
    t_end?: number;
    n_steps?: number;
  };
  includeMetadata?: boolean;
  includeSbml?: boolean;
}

export const exportToOMEXWithBng3 = async (
  bnglSource: string,
  options?: OMEXExportOptions,
  parameterOverrides?: Record<string, number>,
): Promise<Uint8Array> => {
  const normalizedMethod = normalizeSedMLMethod(options?.simulationOptions?.method);
  const res = await bnglService.interchangeExport('omex', {
    bnglSource,
    parameterOverrides,
    exportOptions: {
      model_name: options?.modelName || 'model',
      include_metadata: options?.includeMetadata ?? true,
      include_sbml: options?.includeSbml ?? false,
      simulation_options: {
        method: normalizedMethod,
        t_start: options?.simulationOptions?.t_start ?? 0,
        t_end: options?.simulationOptions?.t_end ?? 100,
        n_steps: options?.simulationOptions?.n_steps ?? 100,
      },
    },
  });
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const file of res.files) {
    zip.file(file.path, file.content);
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
};

export const exportToOMEX = async (
  model: BNGLModel,
  bnglCode?: string,
  options?: Partial<OMEXExportOptions>,
): Promise<Uint8Array> => {
  const source = bnglCode ?? getRegisteredModelSource(model);
  if (!source?.trim()) {
    throw new Error('OMEX export requires original BNGL source for BNG3 interchange.');
  }
  const normalizedMethod = normalizeSedMLMethod(options?.simulationOptions?.method, model);
  return await exportToOMEXWithBng3(source, {
    modelName: model.name || 'model',
    ...options,
    simulationOptions: {
      ...options?.simulationOptions,
      method: normalizedMethod,
    },
  });
};

export default exportToOMEX;
