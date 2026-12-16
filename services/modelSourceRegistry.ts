import type { BNGLModel } from '../types';

const modelSources = new WeakMap<BNGLModel, string>();
const modelSpeciesSources = new WeakMap<object, string>();

export function registerModelSource(model: BNGLModel, code: string): void {
  if (!model || typeof code !== 'string') return;
  modelSources.set(model, code);
  if (Array.isArray(model.species)) {
    modelSpeciesSources.set(model.species, code);
  }
}

export function getRegisteredModelSource(model?: BNGLModel | null): string | undefined {
  if (!model) return undefined;
  const inline = (model as { bnglSource?: unknown; source?: unknown }).bnglSource
    ?? (model as { source?: unknown }).source;
  if (typeof inline === 'string' && inline.trim().length > 0) {
    return inline;
  }
  return modelSources.get(model)
    ?? (Array.isArray(model.species) ? modelSpeciesSources.get(model.species) : undefined);
}
