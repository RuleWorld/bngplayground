export function getVersionHistoryKey(modelName?: string | null, modelId?: string | null): string {
  const raw = (modelId || modelName || 'untitled').trim().toLowerCase();
  const normalized = raw.replace(/\.bngl$/i, '').replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return normalized || 'untitled';
}
