import type { BNGLModel } from '../types';
import { generateSBML } from '../src/lib/atomizer';
import { bnglService } from './bnglService';
import { getRegisteredModelSource } from './modelSourceRegistry';

export const exportToSBMLWithBng3 = async (
  bnglSource: string,
  parameterOverrides?: Record<string, number>,
  options?: { level?: number; version?: number; networks_export?: boolean; start_time?: number },
): Promise<string> => {
  const res = await bnglService.interchangeExport('sbml', {
    bnglSource,
    parameterOverrides,
    exportOptions: options,
  });
  return res.text;
};

/**
 * SBML export via BNG3 (`bng3_interchange`) when BNGL source is registered/available,
 * with pure TS fallback kept only for isolated unit tests without Worker/BNGL source.
 */
export const exportToSBML = async (model: BNGLModel, bnglSource?: string): Promise<string> => {
  const source = bnglSource ?? getRegisteredModelSource(model);
  if (source && typeof Worker !== 'undefined') {
    return await exportToSBMLWithBng3(source);
  }
  return await generateSBML(model);
};

export default exportToSBML;
