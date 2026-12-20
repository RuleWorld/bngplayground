import type { Example } from '../types';
import type { ModelCategory } from '../src/generated/gallery-data';
import { getManifest, getManifestSync, type ManifestEntry, type ModelManifest } from './modelLoader';
import { getEnvString } from './envUtils';
import {
  formatPublishedModelDescription,
  formatPublishedModelLabel,
  isPublishedModelPath,
  repairMojibake,
} from '../src/utils/publishedModelLabels';

export interface CatalogExample extends Example {
  path?: string;
  origin?: string;
  category: string;
  visible: boolean;
  bng2Compatible: boolean;
}

export interface CatalogCategory {
  id: string;
  name: string;
  description: string;
  models: CatalogExample[];
}

export interface ModelCatalog {
  examples: CatalogExample[];
  visibleExamples: CatalogExample[];
  categories: CatalogCategory[];
  defaultModelId: string | null;
}

type GalleryDataModule = {
  EXAMPLES: Example[];
  MODEL_CATEGORIES: ModelCategory[];
};

let catalogCache: ModelCatalog | null = null;
let catalogPromise: Promise<ModelCatalog> | null = null;
let galleryDataCache: GalleryDataModule | null = null;
let galleryDataPromise: Promise<GalleryDataModule> | null = null;

async function loadGalleryData(): Promise<GalleryDataModule> {
  if (galleryDataCache) return galleryDataCache;
  if (!galleryDataPromise) {
    galleryDataPromise = import('../src/generated/gallery-data').then((mod) => {
      galleryDataCache = {
        EXAMPLES: mod.EXAMPLES,
        MODEL_CATEGORIES: mod.MODEL_CATEGORIES,
      };
      return galleryDataCache;
    });
  }
  return galleryDataPromise;
}

function normalizeLookupValue(value: string): string {
  return value.trim().toLowerCase().replace(/\.bngl$/i, '');
}

function _mapEntry(entry: ManifestEntry): CatalogExample {
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    tags: entry.tags ?? [],
    path: entry.path,
    origin: entry.origin,
    category: entry.category ?? 'uncategorized',
    visible: entry.visible !== false,
    bng2Compatible: entry.bng2_compatible,
  };
}

function toManifestLookupKeys(value: string): string[] {
  const normalized = normalizeLookupValue(value);
  const swapped = normalized.includes('_') ? normalized.replace(/_/g, '-') : normalized.replace(/-/g, '_');
  return Array.from(new Set([normalized, swapped]));
}

function buildManifestIndex(manifest: ModelManifest): Map<string, ManifestEntry> {
  const index = new Map<string, ManifestEntry>();

  for (const entry of manifest.models) {
    const candidates = [entry.id, entry.name, entry.path, entry.file].filter((value): value is string => Boolean(value));
    for (const candidate of candidates) {
      for (const key of toManifestLookupKeys(candidate)) {
        if (!index.has(key)) {
          index.set(key, entry);
        }
      }
    }
  }

  return index;
}

function mergeExample(base: Example, entry: ManifestEntry, categoryId?: string): CatalogExample {
  // Always format published models as "Author Year" across every tab (not only Published Models)
  const isPublished =
    categoryId === 'published-models' ||
    (entry.origin === 'published' && isPublishedModelPath(entry.path));
  const labelInput = {
    id: base.id,
    name: base.name,
    path: entry.path,
    description: base.description,
  };
  const displayName = isPublished
    ? formatPublishedModelLabel(labelInput)
    : repairMojibake(base.name);
  const displayDescription = isPublished
    ? formatPublishedModelDescription(labelInput, displayName)
    : repairMojibake(base.description);

  return {
    ...base,
    name: displayName,
    description: displayDescription,
    path: entry.path,
    origin: entry.origin,
    category: categoryId ?? entry.category ?? 'uncategorized',
    visible: entry.visible !== false,
    bng2Compatible: entry.bng2_compatible,
  };
}

function resolveManifestEntry(index: Map<string, ManifestEntry>, example: Example): ManifestEntry | null {
  const candidates = [example.id, example.name].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    for (const key of toManifestLookupKeys(candidate)) {
      const match = index.get(key);
      if (match) return match;
    }
  }
  return null;
}

const FEATURE_DEMO_PATH_RE = /^Examples\/(?:feature-demos|nfsim|compartments|energy|processes)\//i;
const GENERIC_TUTORIAL_IDS_EXCLUDED_FROM_METABOLISM = new Set(['AB', 'ABC', 'ABp']);

const CATEGORY_ORDER: string[] = [
  'published-models',
  'tutorials',
  'example-models',
  'feature-demos',
  'cancer',
  'immunology',
  'neuroscience',
  'cell-cycle',
  'metabolism',
  'developmental',
  'synbio',
  'ecology',
  'physics',
  'cs-ml',
];

function dedupeModels(models: CatalogExample[]): CatalogExample[] {
  const seen = new Set<string>();
  const out: CatalogExample[] = [];
  for (const m of models) {
    if (!seen.has(m.id)) {
      seen.add(m.id);
      out.push(m);
    }
  }
  return out;
}

function buildCategories(manifest: ModelManifest, modelCategories: ModelCategory[]): CatalogCategory[] {
  const manifestIndex = buildManifestIndex(manifest);
  const rawById = new Map<string, { name: string; description: string; models: CatalogExample[] }>();

  for (const category of modelCategories) {
    // Drop the 1-model "multistage" execution-pattern tab (Hat 2016 stays in Published Models & domains)
    if (category.id === 'multistage') continue;

    const models = category.models
      .map((example) => {
        const entry = resolveManifestEntry(manifestIndex, example);
        if (!entry) return null;
        if (category.id === 'published-models' && !isPublishedModelPath(entry.path)) {
          return null;
        }
        if (category.id === 'metabolism' && GENERIC_TUTORIAL_IDS_EXCLUDED_FROM_METABOLISM.has(example.id)) {
          return null;
        }
        return mergeExample(example, entry, category.id);
      })
      .filter((example): example is CatalogExample => example !== null);

    rawById.set(category.id, {
      name: category.name,
      description: category.description,
      models,
    });
  }

  const organized = new Map<string, CatalogCategory>();

  // 1. Merge Tutorials + Native Tutorials into one clean Tutorials tab
  const tutBase = rawById.get('tutorials');
  const nativeTut = rawById.get('native-tutorials');
  if (tutBase || nativeTut) {
    const mergedTutorials = dedupeModels([
      ...(nativeTut?.models ?? []),
      ...(tutBase?.models ?? []),
    ]).map((m) => ({ ...m, category: 'tutorials' }));
    organized.set('tutorials', {
      id: 'tutorials',
      name: 'Tutorials',
      description: 'Step-by-step BioNetGen tutorials covering rule-based modeling fundamentals, kinetics, and actions.',
      models: mergedTutorials,
    });
  }

  // 2. Rename "Test Models" (Examples/*) -> "Example Models" + split out "Feature Demos & NFsim"
  const rawExamples = rawById.get('test-models');
  if (rawExamples) {
    const featureDemos: CatalogExample[] = [];
    const generalExamples: CatalogExample[] = [];
    for (const m of rawExamples.models) {
      if (m.path && FEATURE_DEMO_PATH_RE.test(m.path)) {
        featureDemos.push({ ...m, category: 'feature-demos' });
      } else {
        generalExamples.push({ ...m, category: 'example-models' });
      }
    }
    if (generalExamples.length > 0) {
      organized.set('example-models', {
        id: 'example-models',
        name: 'Example Models',
        description: 'Curated biological pathways and example BNGL models ready to simulate and explore.',
        models: dedupeModels(generalExamples),
      });
    }
    if (featureDemos.length > 0) {
      organized.set('feature-demos', {
        id: 'feature-demos',
        name: 'Feature Demos & NFsim',
        description: 'Focused demonstrations of compartments, energy BNGL, NFsim network-free kinetics, and BNGL language features.',
        models: dedupeModels(featureDemos),
      });
    }
  }

  // 3. Combine Computer Science + ML / Signal Processing into one clean computational tab
  const csCat = rawById.get('cs');
  const mlCat = rawById.get('ml-signal');
  if (csCat || mlCat) {
    const mergedCsMl = dedupeModels([
      ...(csCat?.models ?? []),
      ...(mlCat?.models ?? []),
    ]).map((m) => ({ ...m, category: 'cs-ml' }));
    organized.set('cs-ml', {
      id: 'cs-ml',
      name: 'CS & ML / Signal',
      description: 'Rule-based encodings of computer science, machine learning, and signal processing algorithms.',
      models: mergedCsMl,
    });
  }

  // 4. Carry over Published Models and all biological/physical domain tabs
  for (const [id, data] of rawById.entries()) {
    if (id === 'tutorials' || id === 'native-tutorials' || id === 'test-models' || id === 'cs' || id === 'ml-signal') {
      continue;
    }
    organized.set(id, {
      id,
      name: data.name,
      description: data.description,
      models: dedupeModels(data.models),
    });
  }

  // Return in canonical order (collections first, then biological domains, then physical/computational)
  const ordered: CatalogCategory[] = [];
  for (const id of CATEGORY_ORDER) {
    const cat = organized.get(id);
    if (cat && cat.models.length > 0) {
      ordered.push(cat);
      organized.delete(id);
    }
  }
  for (const cat of organized.values()) {
    if (cat.models.length > 0) ordered.push(cat);
  }
  return ordered;
}

function findInExamples(examples: CatalogExample[], query: string): CatalogExample | null {
  const normalized = normalizeLookupValue(query);

  for (const example of examples) {
    const candidates = [
      example.id,
      example.name,
      example.path,
      example.path?.split('/').pop(),
    ].filter((value): value is string => Boolean(value));

    if (candidates.some((value) => normalizeLookupValue(value) === normalized)) {
      return example;
    }
  }

  return null;
}

function buildCatalog(manifest: ModelManifest, galleryData: GalleryDataModule): ModelCatalog {
  const manifestIndex = buildManifestIndex(manifest);
  const examples = galleryData.EXAMPLES
    .map((example) => {
      const entry = resolveManifestEntry(manifestIndex, example);
      return entry ? mergeExample(example, entry) : null;
    })
    .filter((example): example is CatalogExample => example !== null);

  const visibleExamples = examples;
  const categories = buildCategories(manifest, galleryData.MODEL_CATEGORIES);

  const preferredDefault = getEnvString('VITE_RULEHUB_DEFAULT_MODEL_ID') ?? getEnvString('VITE_DEFAULT_MODEL_ID');
  const defaultExample =
    (preferredDefault ? findInExamples(examples, preferredDefault) : null) ??
    findInExamples(examples, 'AB') ??
    visibleExamples[0] ??
    examples[0] ??
    null;

  return {
    examples,
    visibleExamples,
    categories,
    defaultModelId: defaultExample?.id ?? null,
  };
}

export async function loadModelCatalog(): Promise<ModelCatalog> {
  if (catalogCache) return catalogCache;

  if (!catalogPromise) {
    catalogPromise = (async () => {
      const [manifest, galleryData] = await Promise.all([getManifest(), loadGalleryData()]);
      catalogCache = buildCatalog(manifest, galleryData);
      return catalogCache;
    })();
  }

  return catalogPromise;
}

export function getModelCatalogSync(): ModelCatalog | null {
  if (catalogCache) return catalogCache;

  const manifest = getManifestSync();
  if (!manifest || !galleryDataCache) return null;

  catalogCache = buildCatalog(manifest, galleryDataCache);
  return catalogCache;
}

export async function findCatalogExampleByQuery(
  query: string,
  options: { includeHidden?: boolean } = {}
): Promise<CatalogExample | null> {
  const catalog = await loadModelCatalog();
  const pool = options.includeHidden === false ? catalog.visibleExamples : catalog.examples;
  return findInExamples(pool, query);
}