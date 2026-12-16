import JSZip from 'jszip';
import { BNGLModel, generateOMEX, OMEXExportOptions } from '@bngplayground/engine';
import { bnglService } from './bnglService';

export const exportToOMEXWithBng3 = async (
  bnglSource: string,
  options?: {
    modelName?: string;
    simulationOptions?: {
      method?: string;
      t_start?: number;
      t_end?: number;
      n_steps?: number;
    };
    includeMetadata?: boolean;
    includeSbml?: boolean;
  },
  parameterOverrides?: Record<string, number>,
): Promise<Uint8Array> => {
  const res = await bnglService.interchangeExport('omex', {
    bnglSource,
    parameterOverrides,
    exportOptions: {
      model_name: options?.modelName || 'model',
      include_metadata: options?.includeMetadata ?? true,
      include_sbml: options?.includeSbml ?? false,
      simulation_options: {
        method: options?.simulationOptions?.method || 'ode',
        t_start: options?.simulationOptions?.t_start ?? 0,
        t_end: options?.simulationOptions?.t_end ?? 100,
        n_steps: options?.simulationOptions?.n_steps ?? 100,
      },
    },
  });
  const zip = new JSZip();
  for (const file of res.files) {
    zip.file(file.path, file.content);
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
};

/**
 * Service to export BNGL models to COMBINE/OMEX archives
 */
export const exportToOMEX = (model: BNGLModel, bnglCode: string, options?: Partial<OMEXExportOptions>): Uint8Array => {
  const defaultOptions: OMEXExportOptions = {
    bnglCode,
    modelName: model.name || 'model',
    simulationOptions: {
      method: 'ode',
      t_end: 100,
      n_steps: 100
    },
    ...options
  };

  return generateOMEX(model, defaultOptions);
};

export default exportToOMEX;
