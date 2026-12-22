import cytoscape from 'cytoscape';

type DynamicCytoscapeLayout = 'dagre' | 'fcose';

const registeredLayouts = new Set<DynamicCytoscapeLayout>();
const pendingRegistrations = new Map<DynamicCytoscapeLayout, Promise<void>>();

export function markCytoscapeLayoutRegistered(layoutName: DynamicCytoscapeLayout): void {
  registeredLayouts.add(layoutName);
}

/**
 * Lazily loads and registers optional Cytoscape layout extensions on first use
 * so graph viewers that default to built-in or alternative layouts do not pull
 * unused layout bundles (~170 kB raw combined) into their initial chunk.
 */
export function ensureCytoscapeLayout(layoutName: string): Promise<void> {
  if (layoutName !== 'dagre' && layoutName !== 'fcose') {
    return Promise.resolve();
  }
  if (registeredLayouts.has(layoutName)) {
    return Promise.resolve();
  }
  const existing = pendingRegistrations.get(layoutName);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    if (layoutName === 'dagre') {
      const mod = await import('cytoscape-dagre');
      cytoscape.use(mod.default);
    } else {
      const mod = await import('cytoscape-fcose');
      cytoscape.use(mod.default);
    }
    registeredLayouts.add(layoutName);
  })().finally(() => {
    pendingRegistrations.delete(layoutName);
  });

  pendingRegistrations.set(layoutName, promise);
  return promise;
}
