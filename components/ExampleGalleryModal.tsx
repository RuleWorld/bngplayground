import React, { useState, useMemo } from 'react';
import { Modal } from './ui/Modal';
import { Card } from './ui/Card';
import { Input } from './ui/Input';
import { SearchIcon } from './icons/SearchIcon';
import { SemanticSearchInput, SearchResult } from './SemanticSearchInput';
import { BioModelsSearch } from './BioModelsSearch';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from './ui/Tabs';
import { getManifestDebugInfo, loadModelCode } from '../services/modelLoader';
import { fetchBioModelsSbml } from '../services/bioModelsImport';
import { loadModelCatalog, type CatalogCategory, type CatalogExample } from '../services/modelCatalog';

// Helper to convert model names to Title Case
// Handles special acronyms like MAPK, EGFR, AMPK, SIR, etc.
const ACRONYMS: Record<string, string> = {
  mapk: 'MAPK',
  egfr: 'EGFR',
  egfrviii: 'EGFRvIII',
  akt: 'AKT',
  tlbr: 'TLBR',
  blbr: 'BLBR',
  bcr: 'BCR',
  tcr: 'TCR',
  fceri: 'FcεRI',
  nfkb: 'NF-κB',
  tnf: 'TNF',
  dna: 'DNA',
  rna: 'RNA',
  mrna: 'mRNA',
  ode: 'ODE',
  ssa: 'SSA',
  pde: 'PDE',
  ampk: 'AMPK',
  bmp: 'BMP',
  nfat: 'NFAT',
  vegf: 'VEGF',
  sir: 'SIR',
  seir: 'SEIR',
  igf1r: 'IGF1R',
  jak: 'JAK',
  stat: 'STAT',
  erk: 'ERK',
  hiv: 'HIV',
  covid: 'COVID',
  raf: 'RAF',
  rafi: 'RAFi',
  jnk: 'JNK',
  camkii: 'CaMKII',
  pkpd: 'PK/PD',
  sbml: 'SBML',
  bngl: 'BNGL',
  nfsim: 'NFsim',
  cvode: 'CVODE',
  lna: 'LNA',
  fim: 'FIM',
  crnt: 'CRNT',
  mek: 'MEK',
  pi3k: 'PI3K',
  mtor: 'mTOR',
  zap: 'ZAP',
  zap70: 'ZAP-70',
  msa: 'MSA',
  msas: 'MSAs',
  nyc: 'NYC',
  gpcr: 'GPCR',
  atp: 'ATP',
  camp: 'cAMP',
  il6: 'IL-6',
  il10: 'IL-10',
  tlr4: 'TLR4',
  cd40: 'CD40',
  bcl2: 'Bcl-2',
  nf: 'NF',
  gtp: 'GTP',
  gtpase: 'GTPase',
};

const toTitleCase = (str: string): string => {
  return str.split(' ').map(word => {
    const lowerWord = word.toLowerCase();
    if (ACRONYMS[lowerWord]) {
      return ACRONYMS[lowerWord];
    }
    // Preserve words that already contain internal uppercase (e.g. "FcεRI", "CaMKII", "Salazar-Cavazos")
    if (/[A-Z]/.test(word.slice(1))) {
      return word;
    }
    return word.charAt(0).toUpperCase() + word.slice(1);
  }).join(' ');
};

interface ExampleGalleryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (code: string, modelName?: string, modelId?: string) => void;
  onImportSBML?: (file: File) => void | Promise<void>; // optional: allow direct SBML import (used by BioModels search)
}

// Minimum cosine similarity for all-MiniLM-L6-v2 results to count as a relevant match.
// Empirically separates real biological/BNGL queries (>=0.47 top1) from gibberish (<=0.31 top1).
export const MIN_SEMANTIC_SIMILARITY_SCORE = 0.35;

export function formatExampleVariantLabel(example: Pick<CatalogExample, 'id' | 'name' | 'path'>): string | null {
  const fromPath = example.path?.split('/').pop()?.replace(/\.bngl$/i, '');
  const raw = (fromPath || example.id || '').trim();
  if (!raw) return null;
  const cleaned = raw
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.toLowerCase() === example.name.trim().toLowerCase()) {
    return null;
  }
  return cleaned;
}

const matchesKeywordQuery = (example: CatalogExample, term: string): boolean => {
  const lower = term.toLowerCase();
  return (
    example.name.toLowerCase().includes(lower) ||
    example.description.toLowerCase().includes(lower) ||
    example.id.toLowerCase().includes(lower) ||
    Boolean(example.tags?.some((tag) => tag.toLowerCase().includes(lower)))
  );
};

export const ExampleGalleryModal: React.FC<ExampleGalleryModalProps> = ({ isOpen, onClose, onSelect, onImportSBML }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('');
  const [focusedExample, setFocusedExample] = useState<string | null>(null);
  const [semanticResults, setSemanticResults] = useState<SearchResult[] | null>(null);
  const [semanticQuery, setSemanticQuery] = useState('');
  const [semanticInputKey, setSemanticInputKey] = useState(0);
  const semanticQueryRef = React.useRef('');
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [allModels, setAllModels] = useState<CatalogExample[]>([]);
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [isCatalogLoading, setIsCatalogLoading] = useState(isOpen);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);
  const [bioModelsImportError, setBioModelsImportError] = useState<string | null>(null);
  const [bioModelsLoadingId, setBioModelsLoadingId] = useState<string | null>(null);

  const currentCategory = useMemo(() => {
    return categories.find(cat => cat.id === selectedCategory) || categories[0];
  }, [categories, selectedCategory]);

  // Debug: Log model counts in dev mode
  if ((import.meta as any)?.env?.DEV) {
    console.log('[ExampleGalleryModal] Total RuleHub gallery models:', allModels.length);
    console.log('[ExampleGalleryModal] Models after category filtering:', allModels.length);
    console.log('[ExampleGalleryModal] Total category count:', categories.reduce((sum, cat) => sum + cat.models.length, 0));
  }

  const filteredExamples = useMemo(() => {
    // If semantic search ran, keep only genuinely relevant hits above the similarity floor,
    // falling back to keyword matching on the same query so short model IDs still resolve.
    if (semanticResults !== null) {
      const relevant = semanticResults.filter((result) => result.score >= MIN_SEMANTIC_SIMILARITY_SCORE);
      const mapped = relevant
        .map(result => {
          // Match by id or by filename (without .bngl extension)
          const modelId = result.id.split('/').pop() || result.id;
          return allModels.find(m =>
            m.id === modelId ||
            m.id === result.filename.replace('.bngl', '') ||
            m.name.toLowerCase().replace(/\s+/g, '-') === modelId.toLowerCase() ||
            m.name.toLowerCase().replace(/\s+/g, '_') === modelId.toLowerCase()
          );
        })
        .filter((m): m is NonNullable<typeof m> => m !== undefined);

      // Deduplicate the mapped models by id to prevent duplicates in the UI
      const deduped = Array.from(new Map(mapped.map(m => [m.id, m])).values());
      if (deduped.length > 0) {
        return deduped;
      }

      const trimmedSemanticQuery = semanticQuery.trim();
      if (trimmedSemanticQuery) {
        return allModels.filter((example) => matchesKeywordQuery(example, trimmedSemanticQuery));
      }

      return [];
    }

    // Use keyword search if there's a search term
    if (searchTerm) {
      return allModels.filter((example) => matchesKeywordQuery(example, searchTerm));
    }

    // Category-scoped list when not searching
    if (!currentCategory) return [];
    return currentCategory.models;
  }, [searchTerm, semanticResults, semanticQuery, currentCategory, allModels]);

  const displayedExamples = filteredExamples;

  const duplicateTitleCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ex of displayedExamples) {
      const title = toTitleCase(ex.name);
      counts.set(title, (counts.get(title) ?? 0) + 1);
    }
    return counts;
  }, [displayedExamples]);

  const handleLoadExample = React.useCallback(async (example: CatalogExample) => {
    if (loadingId) return; // prevent double-click
    setModelLoadError(null);
    setLoadingId(example.id);
    try {
      // Use embedded code if present (fastest), otherwise fetch
      const code = example.code ?? await loadModelCode(example.id);
      console.log('[ExampleGalleryModal] Load Model clicked:', {
        id: example.id,
        name: example.name,
        codeLength: code.length,
        codePreview: code.substring(0, 200),
      });
      onSelect(code, toTitleCase(example.name), example.id);
    } catch (err) {
      console.error('[ExampleGalleryModal] Failed to load model:', example.id, err);
      const detail = err instanceof Error ? err.message : String(err);
      setModelLoadError(`Failed to load ${toTitleCase(example.name)}. ${detail}`);
    } finally {
      setLoadingId(null);
    }
  }, [loadingId, onSelect]);

  // Total number of models across ALL categories (sum of category counts).
  const totalModelsCount = useMemo(() => {
    return allModels.length;
  }, [allModels]);

  const handleSemanticQueryChange = React.useCallback((nextQuery: string) => {
    semanticQueryRef.current = nextQuery;
    setSemanticQuery(nextQuery);
    if (!nextQuery.trim()) {
      setSemanticResults(null);
    }
  }, []);

  // Handle semantic search results
  const handleSemanticResults = (results: SearchResult[]) => {
    if (results.length > 0 || semanticQueryRef.current.trim()) {
      setSemanticResults(results);
      setSearchTerm(''); // Clear keyword search when semantic search is active
    } else {
      setSemanticResults(null);
    }
  };

  const handleClearSemanticSearch = () => {
    semanticQueryRef.current = '';
    setSemanticQuery('');
    setSemanticResults(null);
    setSemanticInputKey((prev) => prev + 1);
  };

  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    setFocusedExample(null);
    setSemanticQuery('');
    setSemanticResults(null);
    setModelLoadError(null);
    setBioModelsImportError(null);
    setBioModelsLoadingId(null);
    if (isOpen) {
      setIsCatalogLoading(true);
      setCatalogError(null);
      setSearchTerm('');
      setSemanticInputKey((prev) => prev + 1);
    }
  }

  React.useEffect(() => {
    if (!isOpen) {
      semanticQueryRef.current = '';
      return;
    }

    let cancelled = false;
    semanticQueryRef.current = '';

    void loadModelCatalog()
      .then((catalog) => {
        if (cancelled) return;
        setAllModels(catalog.examples);
        setCategories(catalog.categories);
        setSelectedCategory(catalog.categories[0]?.id || '');
      })
      .catch((error) => {
        if (cancelled) return;
        const debug = getManifestDebugInfo();
        const message = error instanceof Error ? error.message : String(error);
        setCatalogError(`Failed to load RuleHub models. Tried: ${debug.candidates.join(', ')}. ${message}`);
        console.error('[ExampleGalleryModal] Failed to load RuleHub catalog', {
          error,
          manifestCandidates: debug.candidates,
          manifestResolved: debug.resolved,
        });
      })
      .finally(() => {
        if (!cancelled) setIsCatalogLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="BNGL Models" size="3xl">
      <div className="flex flex-col">
        <Tabs>
          <div className="px-1 border-b border-slate-200 dark:border-slate-700 dark:border-slate-700">
            <TabList>
              <Tab>Example Gallery</Tab>
              <Tab>BioModels Repository</Tab>
            </TabList>
          </div>

          <TabPanels>
            <TabPanel className="py-4">
              <div className="px-1">
                <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                  Browse {totalModelsCount} models across {categories.length} categories.
                </p>

                {catalogError && (
                  <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
                    {catalogError}
                  </div>
                )}

                {modelLoadError && (
                  <div className="mb-4 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-700 dark:bg-red-950/40 dark:text-red-200">
                    {modelLoadError}
                  </div>
                )}

                {/* Semantic Search */}
                <div className="mb-4">
                  <SemanticSearchInput
                    key={semanticInputKey}
                    onResults={handleSemanticResults}
                    onQueryChange={handleSemanticQueryChange}
                    onSearchStart={() => {}}
                    onSearchEnd={() => {}}
                  />
                </div>

                {/* Semantic search results indicator */}
                {semanticResults !== null && (
                  <div className="mb-4 flex items-center justify-between">
                    <span className="text-sm text-slate-600 dark:text-slate-300">
                      {filteredExamples.length > 0
                        ? `Found ${filteredExamples.length} matching model${filteredExamples.length === 1 ? '' : 's'}`
                        : semanticQuery.trim()
                          ? `No models match "${semanticQuery.trim()}"`
                          : 'No matching models found'}
                    </span>
                    <button
                      onClick={handleClearSemanticSearch}
                      className="text-xs text-primary hover:underline"
                      aria-label="Clear semantic search results and browse categories"
                    >
                      Clear &amp; browse categories
                    </button>
                  </div>
                )}

                {/* Fallback keyword search (shows when no semantic results) */}
                {!semanticResults && (
                  <div className="relative mb-4">
                    <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400 pointer-events-none" aria-hidden="true" />
                    <Input
                      type="text"
                      placeholder="Or filter by keyword..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      className="pl-10 pr-9"
                      aria-label="Filter by keyword"
                    />
                    {searchTerm && (
                      <button
                        type="button"
                        onClick={() => setSearchTerm('')}
                        aria-label="Clear keyword filter"
                        title="Clear keyword filter"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-200 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                )}

                {/* Category Tabs - hide when semantic results are shown */}
                {!semanticResults && !searchTerm && (
                  <div className="flex flex-wrap gap-2 mb-6 border-b border-stone-200 dark:border-slate-700 pb-4">
                    {categories.map(category => (
                      <button
                        key={category.id}
                        onClick={() => setSelectedCategory(category.id)}
                        className={`px-4 py-2 text-sm font-medium rounded-t-md transition-colors ${selectedCategory === category.id
                            ? 'bg-primary text-white'
                            : 'bg-slate-100 dark:bg-slate-700/60 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-600'
                          }`}
                      >
                        {category.name} ({category.models.length})
                      </button>
                    ))}
                  </div>
                )}

                {/* Category Description - hide when semantic results are shown */}
                {!semanticResults && !searchTerm && currentCategory && (
                  <p className="text-sm text-slate-600 dark:text-slate-400 mb-4 italic">
                    {currentCategory.description}
                  </p>
                )}
              </div>

              {/* Model Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pr-2 pb-4">
                {isCatalogLoading && (
                  <p className="text-slate-500 dark:text-slate-400 col-span-full text-center">Loading RuleHub models...</p>
                )}
                {displayedExamples.length > 0 ? displayedExamples.map(example => {
                  const displayTitle = toTitleCase(example.name);
                  const variantLabel =
                    (duplicateTitleCounts.get(displayTitle) ?? 0) > 1
                      ? formatExampleVariantLabel(example)
                      : null;
                  return (
                  <Card
                    key={example.id}
                    onClick={() => void handleLoadExample(example)}
                    className="flex flex-col min-w-0 overflow-hidden cursor-pointer hover:border-primary/50"
                  >
                    <div className="flex items-center justify-between gap-2 min-h-[1.25rem]">
                      {variantLabel ? (
                        <span
                          className="truncate rounded bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 text-[10px] font-mono text-slate-600 dark:text-slate-300"
                          title={variantLabel}
                        >
                          {variantLabel}
                        </span>
                      ) : focusedExample === example.id ? (
                        <div className="text-xs text-primary">Focused</div>
                      ) : (
                        <div className="text-xs text-slate-500 dark:text-slate-400">&nbsp;</div>
                      )}
                    </div>
                    <div className="flex-grow min-w-0">
                      <h3
                        className="font-semibold text-slate-800 dark:text-slate-100 break-words [overflow-wrap:anywhere]"
                        title={displayTitle}
                      >
                        {displayTitle}
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 line-clamp-2 break-words [overflow-wrap:anywhere]">
                        {example.description}
                      </p>
                      <div className="flex flex-wrap gap-1 mt-2 min-w-0">
                        {example.tags?.filter(tag => tag.length >= 3).slice(0, 3).map(tag => (
                          <span key={tag} className="max-w-full truncate px-2 py-0.5 text-xs bg-primary-100 dark:bg-primary-900/50 text-primary-800 dark:text-primary-300 rounded-full">
                            {tag}
                          </span>
                        ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleLoadExample(example);
                      }}
                      disabled={loadingId === example.id}
                      aria-label={variantLabel ? `Load ${displayTitle} (${variantLabel})` : `Load ${displayTitle}`}
                      className="mt-3 w-full text-center px-4 py-2 text-sm font-semibold bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-md transition-colors text-slate-800 dark:text-slate-100 disabled:opacity-50 disabled:cursor-wait"
                    >
                      {loadingId === example.id ? 'Loading...' : 'Load Model'}
                    </button>
                  </Card>
                  );
                }) : (
                  <div className="col-span-full py-6 text-center space-y-2">
                    <p className="text-slate-500 dark:text-slate-400">
                      {searchTerm.trim()
                        ? `No models match "${searchTerm.trim()}".`
                        : 'No models match your search.'}
                    </p>
                    {searchTerm.trim() && (
                      <button
                        type="button"
                        onClick={() => setSearchTerm('')}
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        Clear filter &amp; browse categories
                      </button>
                    )}
                  </div>
                )}
              </div>
            </TabPanel>

            <TabPanel className="py-4 px-1">
              <div className="mb-4">
                <h3 className="text-lg font-medium text-slate-800 dark:text-slate-100 mb-2">BioModels Repository</h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
                  Search and import public models directly from the BioModels repository (SBML format).
                </p>
                <div className="p-4 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-900/40 rounded-md border border-slate-100 dark:border-slate-700">
                  <BioModelsSearch onImportById={async (id) => {
                    if (bioModelsLoadingId) return;

                    setBioModelsImportError(null);
                    setBioModelsLoadingId(id);
                    try {
                      const { normalizedId, sbmlText } = await fetchBioModelsSbml(id);
                      const file = new File([sbmlText], `${normalizedId}.xml`, { type: 'application/xml' });
                      if (onImportSBML) {
                        await onImportSBML(file);
                      } else {
                        onSelect(sbmlText, normalizedId, normalizedId);
                      }
                      onClose();
                    } catch (e) {
                      console.warn('BioModels quick import failed', e);
                      setBioModelsImportError(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBioModelsLoadingId(null);
                    }
                  }} />
                  {bioModelsLoadingId && (
                    <div className="mt-3 text-sm text-slate-600 dark:text-slate-300">
                      Importing {bioModelsLoadingId}...
                    </div>
                  )}
                  {bioModelsImportError && (
                    <div className="mt-3 text-sm text-red-600">
                      {bioModelsImportError}
                    </div>
                  )}
                </div>
              </div>
            </TabPanel>
          </TabPanels>
        </Tabs>
      </div>
    </Modal>
  );
};
