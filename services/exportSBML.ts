import type { BNGLModel } from '../types';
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
  if (res.provenance?.bng3_commit && !res.text.includes('BNG3 commit:')) {
    const comment = `<!-- BNG3 commit: ${res.provenance.bng3_commit} (abi_version=${res.provenance.abi_version}) -->\n`;
    return res.text.startsWith('<?xml')
      ? res.text.replace(/(<\?xml[^>]*>\s*)/i, `$1${comment}`)
      : `${comment}${res.text}`;
  }
  return res.text;
};

export const exportToSBML = async (model: BNGLModel, bnglSource?: string): Promise<string> => {
  const source = bnglSource ?? getRegisteredModelSource(model);
  if (!source?.trim()) {
    throw new Error('SBML export requires original BNGL source for BNG3 interchange.');
  }
  return await exportToSBMLWithBng3(source);
};

export default exportToSBML;
