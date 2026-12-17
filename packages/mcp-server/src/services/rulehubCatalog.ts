import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface EmbeddingCatalogEntry {
  id: string;
  filename?: string;
  path: string;
  name?: string;
  tags?: string[];
  category?: string;
  preview?: string;
  simulationMode?: string;
}

interface GalleryModelEntry {
  id: string;
  name: string;
  description: string;
  tags: string[];
}

export interface BundledRuleHubCatalog {
  models: Array<Record<string, unknown>>;
  totalModels: number;
  generated: string;
}

const moduleDir = dirname(fileURLToPath(import.meta.url));

function parseGallerySet(source: string, exportName: string): Set<string> {
  const match = source.match(new RegExp(`export const ${exportName} = new Set\\((\\[[\\s\\S]*?\\])\\);`));
  if (!match) return new Set();
  return new Set(JSON.parse(match[1]) as string[]);
}

function deriveOriginFromPath(modelPath: string): string | undefined {
  if (modelPath.startsWith('Published/')) return 'published';
  if (modelPath.startsWith('Tutorials/')) return 'tutorial';
  if (modelPath.startsWith('Contributed/')) return 'contributed';
  if (modelPath.startsWith('Examples/')) return 'example';
  if (modelPath.startsWith('PyBioNetGen/')) return 'pybionetgen';
  return undefined;
}

function deriveMethods(simulationMode: string | undefined, nfsim: boolean): string[] {
  const methods = new Set<string>();
  const normalized = simulationMode?.toLowerCase() ?? '';
  if (normalized.includes('ode')) methods.add('ode');
  if (normalized.includes('ssa') || normalized.includes('gillespie')) methods.add('ssa');
  if (normalized.includes('nf') || nfsim) methods.add('nf');
  return Array.from(methods);
}

/**
 * Builds the compact offline RuleHub catalog from the repository's checked-in
 * model embeddings metadata and generated gallery metadata (no network calls).
 */
export async function buildRuleHubCatalogFromRepo(repoRoot: string): Promise<BundledRuleHubCatalog> {
  const [embeddingsRaw, gallerySource] = await Promise.all([
    readFile(resolve(repoRoot, 'public', 'model-embeddings.json'), 'utf8'),
    readFile(resolve(repoRoot, 'src', 'generated', 'gallery-data.ts'), 'utf8'),
  ]);

  const embeddingsPayload = JSON.parse(embeddingsRaw) as {
    generated?: string;
    models: EmbeddingCatalogEntry[];
  };

  const bng2Set = parseGallerySet(gallerySource, 'BNG2_COMPATIBLE');
  const nfsimSet = parseGallerySet(gallerySource, 'NFSIM_COMPATIBLE');
  const excludedSet = parseGallerySet(gallerySource, 'EXCLUDED');

  const galleryById = new Map<string, GalleryModelEntry>();
  const rowPattern = /\{ id: ("[^"]+"), name: ("[^"]*"), description: ("[^"]*"), tags: (\[[^\]]*\]) \}/g;
  for (const match of gallerySource.matchAll(rowPattern)) {
    const id = JSON.parse(match[1]) as string;
    galleryById.set(id, {
      id,
      name: JSON.parse(match[2]) as string,
      description: JSON.parse(match[3]) as string,
      tags: JSON.parse(match[4]) as string[],
    });
  }

  const modelsById = new Map<string, Record<string, unknown>>();
  for (const entry of embeddingsPayload.models) {
    const gallery = galleryById.get(entry.id);
    const bng2 = bng2Set.has(entry.id);
    const nfsim = nfsimSet.has(entry.id);
    const excluded = excludedSet.has(entry.id);
    const methods = deriveMethods(entry.simulationMode, nfsim);
    const origin = deriveOriginFromPath(entry.path);
    const tags = Array.from(new Set([
      ...(gallery?.tags ?? []),
      ...(entry.tags ?? []),
      ...(entry.category ? [entry.category] : []),
    ]));

    modelsById.set(entry.id, {
      id: entry.id,
      name: gallery?.name || entry.name || entry.id,
      ...(gallery?.description || entry.preview ? { description: gallery?.description || entry.preview } : {}),
      path: entry.path,
      ...(entry.filename ? { file: entry.filename } : {}),
      tags,
      ...(entry.category ? { category: entry.category } : {}),
      ...(origin ? { origin } : {}),
      compatibility: {
        bng2,
        nfsim,
        ...(excluded ? { excluded: true } : {}),
        ...(methods.length > 0 ? { methods } : {}),
      },
    });
  }

  for (const [id, gallery] of galleryById.entries()) {
    if (modelsById.has(id)) continue;
    const nfsim = nfsimSet.has(id);
    modelsById.set(id, {
      id,
      name: gallery.name || id,
      ...(gallery.description ? { description: gallery.description } : {}),
      path: `${id}.bngl`,
      tags: gallery.tags,
      compatibility: {
        bng2: bng2Set.has(id),
        nfsim,
        ...(excludedSet.has(id) ? { excluded: true } : {}),
        ...(nfsim ? { methods: ['nf'] } : {}),
      },
    });
  }

  const models = Array.from(modelsById.values());
  return {
    models,
    totalModels: models.length,
    generated: embeddingsPayload.generated ?? new Date().toISOString(),
  };
}

let cachedCatalogPromise: Promise<BundledRuleHubCatalog> | null = null;

/**
 * Loads the bundled offline RuleHub catalog from `dist/rulehub-catalog.json`
 * (when running from compiled dist or package source after build), falling back
 * to building from repo metadata during unbuilt monorepo dev/test runs.
 */
export async function loadBundledRuleHubCatalog(): Promise<BundledRuleHubCatalog> {
  if (!cachedCatalogPromise) {
    cachedCatalogPromise = (async () => {
      const candidates = [
        // Compiled: dist/packages/mcp-server/src/services -> dist/rulehub-catalog.json
        resolve(moduleDir, '..', '..', '..', '..', 'rulehub-catalog.json'),
        // Source: packages/mcp-server/src/services -> packages/mcp-server/dist/rulehub-catalog.json
        resolve(moduleDir, '..', '..', 'dist', 'rulehub-catalog.json'),
      ];
      for (const candidate of candidates) {
        try {
          return JSON.parse(await readFile(candidate, 'utf8')) as BundledRuleHubCatalog;
        } catch {
          // Try next candidate
        }
      }
      // Unbuilt dev/test fallback inside monorepo
      const repoRoot = resolve(moduleDir, '..', '..', '..', '..');
      return buildRuleHubCatalogFromRepo(repoRoot);
    })().catch((error) => {
      cachedCatalogPromise = null;
      throw error;
    });
  }
  return cachedCatalogPromise;
}
