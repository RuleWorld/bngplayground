import type { BNGLModel } from '../types';
import { bnglService } from './bnglService';
import { getRegisteredModelSource } from './modelSourceRegistry';

export const exportToNetWithBng3 = async (
  bnglSource: string,
  parameterOverrides?: Record<string, number>,
): Promise<string> => {
  const res = await bnglService.interchangeExport('net', {
    bnglSource,
    parameterOverrides,
  });
  const provLine = res.provenance?.bng3_commit
    ? `# BNG3 commit: ${res.provenance.bng3_commit} (abi_version=${res.provenance.abi_version})\n`
    : '';
  return provLine && !res.text.includes('BNG3 commit:') ? `${provLine}${res.text}` : res.text;
};

export const exportToNet = async (
  model: BNGLModel,
  _evalParamMap?: Map<string, number>,
  bnglSource?: string,
): Promise<string> => {
  const source = bnglSource ?? getRegisteredModelSource(model);
  if (!source?.trim()) {
    throw new Error('NET export requires original BNGL source for BNG3 execution.');
  }
  return await exportToNetWithBng3(source);
};

export default exportToNet;
