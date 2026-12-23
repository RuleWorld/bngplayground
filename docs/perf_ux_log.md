# Performance, Bundle & UX/Accessibility Optimization Log

This ledger tracks nightly browser performance, bundle-size, layout, and WCAG accessibility audits and verified fixes for BNG Playground.

## 2026-12-18

- **Branch / Base**: `perf-ux/daily-opt-2026-12-18` stacked on `main` (`f7132631`)
- **Deduplication**: Avoided editing files currently modified by open PR `#1163` (`App.tsx`, `components/EditorPanel.tsx`, `components/VisualizationPanel.tsx`, `components/tabs/VersionHistoryTab.tsx`, `services/parseBNGL.ts`, `src/utils/shareUrl.ts`). Remaining `aria-required-children` and badge contrast findings inside `VisualizationPanel.tsx` / `EditorPanel.tsx` are deferred until `#1163` lands.

### Bundle & Cold-Load Performance (Interleaved 5-Round Chromium Measurement)

| Metric | Baseline (`origin/main`) | Candidate | Delta |
| --- | ---: | ---: | ---: |
| Main entry chunk `index-*.js` (raw, Vite build) | 1,392.22 kB | 847.94 kB | **-544.28 kB (-39.1%)** |
| Main entry chunk `index-*.js` (gzip, Vite build) | 405.97 kB | 246.36 kB | **-159.61 kB (-39.3%)** |
| Initial app JS transferred before interactive | 1,564.3 kB | 1,020.0 kB | **-544.3 kB (-34.8%)** |
| Cold-load `DOMContentLoaded` (5-round median) | 83.2 ms | 59.5 ms | **-23.7 ms (-28.5%)** |
| Cold-load interactive (`Run simulation` visible, median) | 132.5 ms | 103.0 ms | **-29.5 ms (-22.3%)** |

#### Changes
1. **Lazy-load Recharts out of `components/ResultsChart.tsx`** into `components/charts/ResultsLineChart.tsx` (`React.lazy` + `Suspense`), moving `CartesianChart` (`413.97 kB` raw / `121.18 kB` gzip) and its Redux/D3/decimal stack out of the initial entry chunk. Also memoized `speciesToPlot`, returned linear `plotData` without per-row object cloning, moved `ResultsChartTooltip` out of render to stop tooltip remounts, disabled Recharts SVG animation on large datasets (`>500` rows or `>12` series), and raised BNG3 provenance badge contrast.
2. **Dynamically import `jszip`** inside the four async archive functions (`services/resultsExport.ts`, `services/exportOMEX.ts`, `services/historical/provenance/ROCrate.ts`, `services/workspace/providers/opfsWorkspaceProvider.ts`), moving `jszip.min.js` (`97.43 kB` raw / `30.00 kB` gzip) into an on-demand chunk and eliminating Vite's `[INEFFECTIVE_DYNAMIC_IMPORT]` warning for `jszip`.

### Playwright UX, Layout & Accessibility Audit (`1440x900` & `1280x720`, `@axe-core/playwright`)

| Finding (summed across scanned views per viewport) | Before | After | Resolution |
| --- | ---: | ---: | --- |
| `[critical] select-name` | 3 | **0** | Associated `<label htmlFor>` + `aria-label="Rule Overlay"` on Contact Map selector (`components/tabs/ContactMapTab.tsx`). |
| `[serious] label-content-name-mismatch` | 10 | **0** | Aligned `aria-label` with visible text in `components/HelpSection.tsx` and `components/SimulationControls.tsx` (preserving `aria-label="Configure simulation options"`). |
| `[serious] scrollable-region-focusable` | 2 | **0** | Added `tabIndex={0}` + `role="region"` + accessible labels to scrollable containers in `components/DesignerPanel.tsx`. |
| `[moderate] heading-order` | 1 | **0** | Replaced out-of-order `<h4>` headings in Contact Map legend (`components/ContactMapViewer.tsx`) and Simulation Options dialog (`components/SimulationControls.tsx`). |
| `[serious] color-contrast` | 25 | **19** | Fixed primary button hover contrast (`hover:bg-primary-700`, 5.51:1 vs 3.98:1 in `components/ui/Button.tsx`), DesignerPanel muted counts, and BNG3 provenance badge. Remaining nodes are in PR `#1163`-owned files. |
| Cytoscape deprecation console warnings (`width/height: 'label'`) | 6 | **0** | Replaced deprecated `'label'` sizing with numeric/label-length functions in `components/ContactMapViewer.tsx`. |
| Console errors / page errors / horizontal overflow | 0 / 0 / 0 px | **0 / 0 / 0 px** | Verified at both `1440x900` and `1280x720`. |

### Verification Gates
- `npm run type-check`: PASS (0 errors)
- `npx eslint` on all modified files: PASS (0 errors)
- `npm run test:fast`: PASS (`115/115` files, `1252/1252` tests, including `tests/ui/PerfUxAccessibility.spec.tsx` and updated `tests/contact-map-styles.spec.ts`)
- `npx playwright test tests/playwright/bng3-browser-smoke.spec.ts`: PASS (`1/1`, 3.3s)
- `npm run build:quick`: PASS (`index-GTXpANnn.js` `847.94 kB` / `246.36 kB` gzip)
- `git diff --check` & `.suppression-budget.json`: PASS (0 whitespace issues, `.suppression-budget.json` untouched)


## 2026-12-19

- **Branch / Base**: `perf-ux/daily-opt-2026-12-19` targeting `main` (`7b852d99`)
- **Deduplication**: Avoided editing files currently modified by open PR `#1170` (`App.tsx`, `components/EditorPanel.tsx`, `components/ResultsChart.tsx`, `components/SimulationControls.tsx`, `components/VisualizationPanel.tsx`, `components/tabs/TrajectoryExplorerTab.tsx`, `services/bnglWorker.ts`, `services/parseBNGL.ts`, `services/resultsExport.ts`, `services/workspace/*`). Remaining `aria-required-children` and badge/tab contrast findings inside `VisualizationPanel.tsx`, `EditorPanel.tsx`, and `ResultsChart.tsx` remain deferred until `#1170` lands.

### Bundle & Cold-Load Performance (Interleaved 5-Round Chromium Measurement)

| Metric | Baseline (`origin/main`) | Candidate | Delta |
| --- | ---: | ---: | ---: |
| Main entry chunk `index-*.js` (raw, Vite build) | 893.83 kB | 671.90 kB | **-221.93 kB (-24.8%)** |
| Main entry chunk `index-*.js` (gzip, Vite build) | 261.38 kB | 204.65 kB | **-56.73 kB (-21.7%)** |
| Initial app JS loaded before interactive | 1,044.3 kB | 938.3 kB | **-106.1 kB (-10.2%)** |
| Cold-load `DOMContentLoaded` (5-round median) | 58.6 ms | 52.1 ms | **-6.5 ms (-11.0%)** |
| Cold-load interactive (`Run` button visible, median) | 101.4 ms | 94.0 ms | **-7.5 ms (-7.4%)** |

#### Changes
1. **Lazy-load RuleHub gallery catalog data in `services/modelCatalog.ts`**: Dynamically import `src/generated/gallery-data.ts` (`113.31 kB` raw / `24.94 kB` gzip) inside `loadModelCatalog()` in parallel with `getManifest()`, removing the static 110+ kB gallery data table from the main entry chunk (`index-*.js`).
2. **Lazy-load `components/DesignerPanel.tsx`** into `components/DesignerPanelContent.tsx` (`React.lazy` + `Suspense`), plus dynamic-import `services/indra` inside async INDRA handlers and `React.lazy` `CheatsheetModal`. Moves `DesignerPanelContent` (`59.43 kB` raw / `16.99 kB` gzip), `indra` + main-thread `parseBNGL`/core graph parser stack (`38.64 kB` raw / `13.64 kB` gzip), and `CheatsheetModal` (`11.98 kB` raw / `2.40 kB` gzip) out of `index-*.js` until Designer Mode is opened.

### Playwright UX, Layout & Accessibility Audit (`1440x900` & `1280x720`, `@axe-core/playwright`)

| Finding (across audited non-PR-#1170 views per viewport) | Before | After | Resolution |
| --- | ---: | ---: | --- |
| `[critical] select-name` | 1 | **0** | Linked `<label htmlFor="pe-regularization">` to the Regularization `<select>` and labeled the conditional lambda input in `components/tabs/ParameterEstimationTab.tsx` (also replaced cascading `useEffect` state syncs with `useMemo` / prop-change reset). |
| `[serious] label-content-name-mismatch` | 2 | **0** | Replaced mismatched `aria-label` on rule cards (`components/RuleCartoon.tsx`, `components/CompactRuleVisualization.tsx`) with `aria-pressed` + `title`, and aligned `AboutModal` BioNetGen link `aria-label` with visible text (`components/AboutModal.tsx`). |
| `[serious] scrollable-region-focusable` | 1 | **0** | Added `tabindex="0" role="region" aria-label="Model category legend"` to `#legend` in Model Explorer (`public/umap.html`). |
| `[moderate] heading-order` | 2 | **0** | Promoted `Share Model` modal heading from `<h3>` to `<h2>` with `aria-labelledby` + `Escape` close (`components/ShareButton.tsx`), and fixed `<h4>` -> `<h3>` under `<h2>` in `components/tabs/JupyterExportTab.tsx`. |
| `[serious] color-contrast` | 21 | **0** | Raised WCAG AA contrast across `AboutModal`, `Header` (dark-mode Designer Mode button), `public/umap.html` (`--text-muted`), `JupyterExportTab` (`bg-orange-700`), `ParameterEstimationTab`, `SobolSensitivityTab`, `ABCSMCTab`, and `ProfileLikelihoodTab` (`bg-teal-700`, removed low-contrast `opacity-60` and `text-slate-300`/`400`). |
| Page errors / horizontal overflow | 0 / 0 px | **0 / 0 px** | Verified at both `1440x900` and `1280x720` across all audited views. |

### Verification Gates
- `npm run type-check`: PASS (0 errors)
- `npx eslint` on all 14 modified `.ts`/`.tsx` files: PASS (0 errors)
- `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS
- `npm run test:fast`: PASS (`97/97` files, `941/941` tests, including `11/11` in `tests/ui/PerfUxAccessibility.spec.tsx`)
- `npx playwright test tests/playwright/bng3-browser-smoke.spec.ts`: PASS (`1/1`, `2.8s`)
- `npm run build:quick && npm run build:verify`: PASS (`index-CF6xYfgk.js` `671.90 kB` / `204.65 kB` gzip)
- `git diff --check origin/main` & `.suppression-budget.json`: PASS (0 whitespace issues, `.suppression-budget.json` untouched)


## 2026-12-20

- **Branch / Base**: `perf-ux/daily-opt-2026-12-20` targeting `main` (`4f5727cf`)
- **Deduplication**: No non-Dependabot PRs open (`#1186`–`#1189` only touch `package.json`/`package-lock.json`), unblocking previously deferred accessibility and bundle-split work in `App.tsx`, `components/EditorPanel.tsx`, `components/VisualizationPanel.tsx`, `components/ResultsChart.tsx`, `components/SimulationControls.tsx`, and `components/tabs/VersionHistoryTab.tsx`.

### Bundle & Cold-Load Performance (Interleaved 5-Round Chromium Measurement)

| Metric | Baseline (`origin/main`) | Candidate | Delta |
| --- | ---: | ---: | ---: |
| Main entry chunk `index-*.js` (raw, Vite build) | 682.34 kB | 519.50 kB | **-162.84 kB (-23.9%)** |
| Main entry chunk `index-*.js` (gzip, Vite build) | 207.98 kB | 157.42 kB | **-50.56 kB (-24.3%)** |
| Initial app JS loaded before interactive | 981.9 kB | 819.0 kB | **-162.8 kB (-16.6%)** |
| Cold-load `DOMContentLoaded` (5-round median) | 22.0 ms | 19.4 ms | **-2.6 ms (-11.8%)** |
| Cold-load interactive (`Run simulation` visible, median) | 60.4 ms | 55.6 ms | **-4.8 ms (-7.9%)** |

#### Changes
1. **Decouple BNG3 manifest, `pako` share codec, and lazy-load modals/export handlers (`App.tsx`, `components/EditorPanel.tsx`, `components/ShareButton.tsx`, `components/ShareModal.tsx`)**:
   - Read `bng3_commit`/`abi_version` in `App.tsx` directly from `src/config/bng3-wasm-manifest.json`, removing `services/bng3Loader.ts` (`64.0 kB` source) and `services/bng3/HostContract.ts` (`22.2 kB` source) from the main-thread entry bundle.
   - Dynamically import `src/utils/shareUrl.ts` only when `window.location.hash` contains `model=`, and split `ShareButton`'s modal into lazy-loaded `components/ShareModal.tsx`, moving `shareUrl` + `pako` (`44.44 kB` raw / `13.92 kB` gzip) out of `index-*.js`.
   - Lazy-load closed-by-default panels and modals (`FileNavigator`, `AboutModal`, `SimulationModal`, `ExampleGalleryModal`, `BioModelsImportModal`) and dynamically import async SBML/NET/SED-ML/OMEX export & import helpers on click.
2. **Lazy-load influence graph, BNGL pattern validation, and on-demand chart export (`components/ResultsExportDialog.tsx`, `components/ResultsExportDialogBody.tsx`, `components/ResultsChart.tsx`, `components/ExpressionInputPanel.tsx`, `components/VisualizationPanel.tsx`)**:
   - Split `ResultsExportDialog` into a thin button shell plus lazy `ResultsExportDialogBody` supporting an async `getDescriptor` callback; updated `ResultsChart` to build filtered export rows and dynamically import `services/resultsExport.ts` + `FigureExporter.ts` only when the user clicks Export, eliminating per-render `Object.fromEntries` row cloning across chart renders/zooms/toggles.
   - Dynamically import `buildRuleOverlays`/`computeInfluenceGraph` in `VisualizationPanel` only when viewing Network -> Influence, and `validatePattern` in `ExpressionInputPanel` only when adding a BNGL pattern, removing the `SpeciesGraph`/`SpeciesGraphParser` stack from `index-*.js`.

### Playwright UX, Layout & Accessibility Audit (`1440x900` & `1280x720`, `@axe-core/playwright`)

| Finding (across 21 scanned views/modals/dropdowns) | Before | After | Resolution |
| --- | ---: | ---: | --- |
| `[critical] aria-required-children` | 21 (every view) | **0** | Scoped `role="tablist"` strictly around `<TabButton role="tab">` elements in `components/VisualizationPanel.tsx`, keeping the Analysis dropdown sibling outside `role="tablist"` inside `<nav aria-label="Visualization views">`. |
| `[serious] label-content-name-mismatch` | 21 (every view) | **0** | Aligned Hide editor button `aria-label="Hide editor panel"` with visible text `⟨ Hide` in `components/EditorPanel.tsx` (WCAG 2.5.3). |
| `[moderate] region` | 2 (Analysis menu) | **0** | Added `role="region" aria-label="Dropdown menu"` wrapper around the portaled menu in `components/ui/Dropdown.tsx`. |
| `[serious] color-contrast` | up to 12/view | **0** | Raised WCAG AA contrast across active tabs & Analysis headers (`components/VisualizationPanel.tsx`), Ready/Warn/Error/model badges (`components/EditorPanel.tsx`), All/Search toggles (`components/ResultsChart.tsx`), method selector & Reset button (`components/SimulationControls.tsx`), URL/Recents headers & empty states (`components/workspace/FileNavigator.tsx`, plus `htmlFor="workspace-open-url"`), `(HEAD)`/timestamps/hints (`components/tabs/VersionHistoryTab.tsx`, also removed cascading `setState` in `useEffect`), and observable code chips (`components/ExpressionInputPanel.tsx`). |
| Page errors / horizontal overflow / clipped controls | 0 / 0 px / 0 | **0 / 0 px / 0** | All 21 scanned views across `1440x900` and `1280x720` reported `CLEAN` (0 axe violations). |

### Verification Gates
- `npm run type-check`: PASS (0 errors)
- `npx eslint` on all modified/created `.ts`/`.tsx` files: PASS (0 errors)
- `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS
- `npm run test:fast`: PASS (`105/105` files, `986/986` tests, including `15/15` in `tests/ui/PerfUxAccessibility.spec.tsx`)
- `npx playwright test tests/playwright/bng3-browser-smoke.spec.ts`: PASS (`1/1`, `3.0s`)
- `npm run build:quick && npm run build:verify`: PASS (`index-POz5lI6g.js` `519.50 kB` / `157.42 kB` gzip)
- `git diff --check origin/main` & `.suppression-budget.json`: PASS (0 whitespace issues, `.suppression-budget.json` untouched)



## 2026-12-21

- **Branch / Base**: `perf-ux/daily-opt-2026-12-21` targeting `main` (`341cc5db`)
- **Deduplication**: Avoided all files modified by open PRs `#1198` (`components/tabs/ParameterEstimationTab.tsx`, `components/tabs/VersionHistoryTab.tsx`, `src/services/data/experimentalData.ts`, `tests/services/ExperimentalData.spec.ts`, `tests/ui/AnalysisTabsModelSwitch.spec.tsx`, `tests/ui/VersionHistoryRestore.spec.tsx`) and `#1197` (`public/bng3/*`, `src/config/bng3-wasm-manifest.json`).

### Bundle & Cold-Load Performance (Interleaved 5-Round Chromium Measurement)

| Metric | Baseline (`origin/main`) | Candidate | Delta |
| --- | ---: | ---: | ---: |
| Main entry chunk `index-*.js` (raw, Vite build) | 520.23 kB | 458.59 kB | **-61.64 kB (-11.8%)** |
| Main entry chunk `index-*.js` (gzip, Vite build) | 157.52 kB | 141.74 kB | **-15.78 kB (-10.0%)** |
| Initial app JS transferred before interactive | 800.8 kB | 739.2 kB | **-61.6 kB (-7.7%)** |
| Cold-load `DOMContentLoaded` (5-round interleaved median) | 49.61 ms | 47.40 ms | **-2.21 ms (-4.5%)** |
| Cold-load interactive (`Run simulation` visible, median) | 89.65 ms | 85.77 ms | **-3.88 ms (-4.3%)** |

#### Changes
1. **Defer `bnglLinter`, `versionHistoryStore`/`ModelVersionTracker`, and collapsed editor chrome (`App.tsx`, `components/EditorPanel.tsx`, `services/versionHistoryKey.ts`, `services/versionHistoryStore.ts`, `components/ResultsChart.tsx`, `services/exportODE.ts`)**:
   - Dynamically import `services/bnglLinter.ts` (including `UnreachableRules.ts`) at all three async/deferred lint sites in `App.tsx`.
   - Split the 5-line pure `getVersionHistoryKey` helper into `services/versionHistoryKey.ts` and dynamically import `recordModelSnapshot` from `services/versionHistoryStore.ts` after parse/simulate, removing `ModelVersionTracker.ts` from `index-*.js`.
   - Lazy-load `EditorTabBar`, `ConflictBanner`, and `ParameterPanel` inside `EditorPanel.tsx` so none are pulled into `index-*.js` on cold boot.
   - Removed the Vite `[INEFFECTIVE_DYNAMIC_IMPORT]` warning on `services/bnglService.ts` in `ResultsChart.tsx` and `exportODE.ts`.
2. **Lazy-load `services/workspace/*` during browser idle (`src/hooks/useWorkspace.ts`, `services/workspace/capabilities.ts`, `services/workspace/providers/localDirectoryProvider.ts`, `services/workspace/providers/opfsWorkspaceProvider.ts`)**:
   - Extracted synchronous feature checks (`isLocalDirectorySupported`, `isOPFSSupported`) into `services/workspace/capabilities.ts` and deferred loading `workspaceManager` + OPFS/LocalDirectory/IndexedDB/AutoSave providers (`32.22 kB` raw / `8.37 kB` gzip) via `requestIdleCallback` (with immediate on-demand loading on user interaction), dropping `index-*.js` below Vite's `500 kB` chunk threshold.

### Playwright UX, Layout & Accessibility Audit (Light & Dark Themes, `1440x900` & `1280x720`, `@axe-core/playwright`)

| Finding (across 84 scanned light/dark views & modals) | Before | After | Resolution |
| --- | ---: | ---: | --- |
| Broken keyboard `Escape` close in `CheatsheetModal` | Failed (modal stayed open & intercepted clicks) | **Fixed** | Added `Escape` keydown listener and backdrop click dismissal in `components/CheatsheetModal.tsx`. |
| `[serious] scrollable-region-focusable` (`CheatsheetModal`) | 1 | **0** | Added `tabIndex={0} role="region" aria-label="Rule syntax cheatsheet"` to scrollable body in `components/CheatsheetModal.tsx`. |
| `[serious] color-contrast` (`CheatsheetModal`, `ParameterPanel`, `RuleChangeBadges`) | 13+ (including `1.35:1` dark-mode badge) | **0** | Raised light-mode heading contrast in `CheatsheetModal.tsx`, raised slider tick label contrast (`text-slate-600 dark:text-slate-300`) in `ParameterPanel.tsx`, and added dark-mode backgrounds (`dark:bg-slate-800` / dark tinted surfaces) in `RuleChangeBadges.tsx`. |
| `[serious] color-contrast` (light & dark Analysis / Network tabs) | 26 across 8 views | **0** | Fixed light and/or dark WCAG AA contrast in `InfluenceGraphViewer.tsx`, `ParameterScanTab.tsx`, `ProfileLikelihoodTab.tsx`, `BifurcationTab.tsx`, `TemporalAnalysisTab.tsx`, `PKPDTab.tsx`, `SobolSensitivityTab.tsx`, and `ABCSMCTab.tsx` (also replaced cascading `setState`-in-`useEffect` with render-time sync / cancelled async effect in `ParameterScanTab`, `TemporalAnalysisTab`, and `PKPDTab`). |
| `[moderate] heading-order` (`1280x720` Network & Parameter Scan) | 6 (3 light + 3 dark) | **0** | Replaced out-of-order `<h4>Legend</h4>` with `<div>` in `ARGraphViewer.tsx` and `InfluenceGraphViewer.tsx`, and promoted `<h4>Parameter {axis}</h4>` to `<h3>` in `ParameterScanTab.tsx`. |
| Page errors / horizontal overflow / clipped controls | 0 / 0 px / 0 | **0 / 0 px / 0** | All 84/84 scanned views (`28/28` light `1440x900`, `14/14` light `1280x720`, `28/28` dark `1440x900`, `14/14` dark `1280x720`) reported `CLEAN` (0 axe violations). |

### Verification Gates
- `npm run type-check`: PASS (0 errors)
- `npx eslint` on all 23 modified/created `.ts`/`.tsx` files: PASS (0 errors)
- `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS (dead-code counts improved: files `4 -> 3`, exports `126 -> 124`, types `144 -> 140`; `.suppression-budget.json` untouched)
- `npm run test:fast`: PASS (`111/111` files, `1043/1043` tests, including `19/19` in `tests/ui/PerfUxAccessibility.spec.tsx`)
- `npx playwright test tests/playwright/bng3-browser-smoke.spec.ts`: PASS (`1/1`, `1.7s`)
- `npm run build:quick && npm run build:verify`: PASS (`index-DTVa1lxG.js` `458.59 kB` / `141.74 kB` gzip)
- `git diff --check origin/main` & `.suppression-budget.json`: PASS (0 whitespace issues, `.suppression-budget.json` untouched)



## 2026-12-22

- **Branch / Base**: `perf-ux/daily-opt-2026-12-22` stacked on `perf-ux/daily-opt-2026-12-21` (`6fbf7eba`, PR `#1199`)
- **Deduplication**: Avoided all files modified by open PRs `#1197`, `#1198`, `#1200`, `#1201`, `#1202`, and `#1203` (`public/bng3/*`, `services/BnglWorkerPool.ts`, `services/bnglService.ts`, `services/bnglWorker.ts`, `services/bng3Loader.ts`, `components/ComparisonPanel.tsx`, `components/ResultsExportDialogBody.tsx`, `components/tabs/{Bifurcation,ParameterScan,PKPD,SobolSensitivity,TrajectoryExplorer,ParameterEstimation,VersionHistory}Tab.tsx`, `vitest.config.ts`).

### Bundle & Graph-Chunk Performance (Interleaved 5-Round Chromium Measurement)

| Metric | Baseline (`perf-ux/daily-opt-2026-12-21`) | Candidate | Delta |
| --- | ---: | ---: | ---: |
| Main entry chunk `index-*.js` (raw, Vite build) | 458.59 kB | 413.19 kB | **-45.40 kB (-9.9%)** |
| Main entry chunk `index-*.js` (gzip, Vite build) | 141.74 kB | 127.07 kB | **-14.67 kB (-10.4%)** |
| Initial app JS transferred before interactive (median) | 791.8 KiB | 772.0 KiB | **-19.8 KiB (-2.5%)** |
| Cold-load `DOMContentLoaded` (5-round interleaved median) | 46.38 ms | 45.93 ms | **-0.45 ms (-1.0%)** |
| Cytoscape core chunk (built-in layout views e.g. Influence `circle`) | 610.60 kB (192.03 kB gzip) | 440.40 kB (141.87 kB gzip) | **-170.20 kB (-27.9% raw / -26.1% gzip)** |
| Cytoscape Regulatory/AR Graph (`core + dagre`, skips `fcose`) | 610.60 kB (192.03 kB gzip) | 486.21 kB (158.17 kB gzip) | **-124.39 kB (-20.4% raw / -17.6% gzip)** |
| Cytoscape Network-tab transfer (Contact Map `fcose`, skips `dagre`, live median) | 596.3 KiB | 551.9 KiB | **-44.4 KiB (-7.4%)** |
| Vite `>500 kB` chunk-size warnings | 1 (`cytoscape-fcose`) | **0** | **Eliminated** |

#### Changes
1. **Defer secondary visualization tabs, Monaco BNGL setup, and async model/validation loaders out of `index-*.js`** (`App.tsx`, `components/VisualizationPanel.tsx`, `components/VisualizationPanelSecondaryTabs.tsx`, `components/MonacoEditor.tsx`, `src/utils/monacoBnglSetup.ts`):
   - Split all non-default (`activeTab !== 0`) Network and Analysis tab panels and their `HelpSection` copy (`24.60 kB` raw / `7.42 kB` gzip) into lazy-loaded `components/VisualizationPanelSecondaryTabs.tsx`, keeping the Time Courses tab and Network View Mode toolbar synchronous.
   - Extracted the 270-line BNGL Monarch tokenizer, themes, and snippet completions (`5.38 kB` raw / `1.93 kB` gzip) into `src/utils/monacoBnglSetup.ts`, loaded in parallel with the async Monaco CDN loader.
   - Dynamically imported `services/modelValidation.ts` (`2.60 kB` raw / `1.27 kB` gzip, including `UnreachableRules.ts`), `services/modelCatalog.ts` (`7.44 kB` raw / `3.15 kB` gzip), and `services/modelLoader.ts` at async call sites in `App.tsx`.
2. **Lazy-load Cytoscape layout extensions (`cytoscape-fcose` and `cytoscape-dagre`) on demand** (`services/visualization/cytoscapeLayouts.ts`, `components/ARGraphViewer.tsx`, `components/InfluenceGraphViewer.tsx`, `components/ContactMapViewer.tsx`, `components/tabs/NetworkAnalysisTab.tsx`):
   - Split the monolithic `610.60 kB` Cytoscape bundle into `cytoscape` core (`440.40 kB`), `cytoscape-fcose` (`124.75 kB`), and `cytoscape-dagre` (`45.81 kB`), eliminating Vite's last `>500 kB` chunk warning while keeping `ARGraphViewer`'s default `dagre` registration synchronous.
   - Also replaced two cascading `setState`-in-`useEffect` resets in `NetworkAnalysisTab.tsx` with render-time derived-state syncing.

### Playwright UX, Layout & Accessibility Audit (Light & Dark Themes, `1440x900` & `1280x720`, `@axe-core/playwright`)

| Finding (across 60 views & 28 modal keyboard lifecycles) | Before | After | Resolution |
| --- | ---: | ---: | --- |
| Broken trigger-focus restoration on `Modal` close (`AboutModal`, `ExampleGalleryModal`, `ResultsExportDialog`) | 12/12 failed | **0/12** | Fixed inverted Effect 1 / Effect 2 order via shared `src/hooks/useModalFocusTrap.ts` in `components/ui/Modal.tsx` (captures trigger before moving focus inside, hardens Tab wrap, restores focus on close). |
| Missing focus entry, Tab trap & focus restoration in `ShareModal`, `CheatsheetModal`, and `INDRA Guide` | 8/8 failed (`INDRA Guide` lacked `Escape` too) | **0/12** (`28/28 KBD_CLEAN`) | Wired shared `useModalFocusTrap` into `components/ShareModal.tsx`, `components/CheatsheetModal.tsx`, and `INDRA Guide` in `components/DesignerPanelContent.tsx` (plus backdrop click close). |
| `[serious] color-contrast` in Designer Mode Monaco editor (`.mtk7` comment `#608b4e` on `#1e1e1e`, `4.2:1`) | 8 views | **0** | Defined WCAG AA `bngl-designer-dark` theme (`comment: #86C166`, `8.3:1`) via `beforeMount` in `components/DesignerPanelContent.tsx` (and updated `bngl-dark` comment token in `src/utils/monacoBnglSetup.ts`). |
| `[serious] color-contrast` in Designer INDRA `Generated BNGL` line count (`.text-slate-400` on `#ffffff`, `2.63:1`) | 1+ views | **0** | Raised line-count and heading contrast to `text-slate-600 dark:text-slate-300` in `components/DesignerPanelContent.tsx`. |
| Console/page errors / horizontal overflow | 0 / 0 px | **0 / 0 px** | Verified `60/60 CLEAN` and `28/28 KBD_CLEAN` across `1440x900` & `1280x720` in light & dark themes. |

### Verification Gates
- `npm run type-check`: PASS (0 errors)
- `npx eslint` on all 16 modified/created `.ts`/`.tsx` files: PASS (0 errors)
- `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS (`files: 4 -> 3`, `exports: 126 -> 125`, `types: 144 -> 140`; `.suppression-budget.json` untouched)
- `npm run test:fast`: PASS (`111/111` files, `1047/1047` tests, including `23/23` in `tests/ui/PerfUxAccessibility.spec.tsx`)
- `npx playwright test tests/playwright/bng3-browser-smoke.spec.ts`: PASS (`1/1`, `1.7s`)
- `npm run build:quick && npm run build:verify`: PASS (`index-c2BtRS04.js` `413.19 kB` / `127.07 kB` gzip; 0 Vite chunk-size warnings)
- `git diff --check origin/perf-ux/daily-opt-2026-12-21` & `.suppression-budget.json`: PASS (0 whitespace issues, `.suppression-budget.json` untouched)


## 2026-12-23

- **Branch / Base**: `perf-ux/daily-opt-2026-12-23` stacked on `perf-ux/daily-opt-2026-12-22` (`8ddf0f5b`, PR `#1204`)
- **Deduplication**: Avoided all files modified by open PRs `#1197`, `#1198`, `#1200`, `#1201`, `#1202`, `#1203`, `#1205`, `#1206`, and `#1207` (`App.tsx`, `components/VisualizationPanel.tsx`, `components/ExpressionInputPanel.tsx`, `components/ARGraphViewer.tsx`, `components/InfluenceGraphViewer.tsx`, `components/ComparisonPanel.tsx`, `components/ResultsExportDialogBody.tsx`, `components/tabs/{Bifurcation,FIM,FluxAnalysis,ParameterEstimation,ParameterScan,PKPD,SobolSensitivity,TrajectoryExplorer,VersionHistory}Tab.tsx`, `public/bng3/*`, `services/{bng3/*,bng3Loader.ts,bnglWorker.ts,bnglService.ts,BnglWorkerPool.ts,parseBNGL.ts,visualization/*}`, `src/services/data/experimentalData.ts`, `src/utils/jupyterExport.ts`, `vitest.config.ts`).

### Large-Trajectory Chart Rendering, Expression Eval & Bundle Performance (Interleaved 5-Round Chromium Measurement)

| Metric | Baseline (`perf-ux/daily-opt-2026-12-22`) | Candidate | Delta |
| --- | ---: | ---: | ---: |
| 10,000-pt × 10-series chart initial mount + paint (median) | 645.2 ms | 383.8 ms | **-261.4 ms (-40.5%, 1.68×)** |
| 10,000-pt × 10-series 5× legend visibility toggles (median) | 1,359.7 ms | 367.5 ms | **-992.2 ms (-73.0%, 3.70×)** |
| 10,000-pt × 10-series 5× series highlight updates (median) | 822.4 ms | 163.3 ms | **-659.1 ms (-80.1%, 5.04×)** |
| Rendered SVG `<path>` segments / string bytes (10,000-pt × 10 series) | 100,000 / 4.63 MB | 3,010 / 137.5 kB | **-97.0% vertices / -97.0% bytes** |
| Custom math expressions eval (5,000 rows × 3 exprs, median; checksum diff `0`) | 50.50 ms | 1.60 ms | **-48.90 ms (-96.8%, 31.6×)** |
| Main entry chunk `index-*.js` (raw / gzip, Vite build) | 413.19 kB / 127.07 kB | 407.89 kB / 127.31 kB | **-5.30 kB raw (-1.3%; 0 warnings)** |
| Cold-load `DOMContentLoaded` / interactive (5-round interleaved median) | 44.51 ms / 81.74 ms | 43.99 ms / 81.76 ms | **-0.52 ms / +0.02 ms (parity)** |

#### Changes
1. **Min-max envelope chart decimation, React memoization & compiled custom math expressions (`src/utils/chartDecimation.ts`, `src/utils/chartMathCompiler.ts`, `components/ResultsChart.tsx`, `components/charts/ResultsLineChart.tsx`, `components/charts/InteractiveLegend.tsx`)**:
   - Added pure per-series min-max envelope decimation (`decimateChartData` / `sliceDataByXDomain`, threshold `1,200` points) inside lazy `ResultsLineChart` so dense trajectories preserve exact start/end points and per-bucket extrema across all visible series while slicing to the zoom domain first so zooming restores full resolution (and CSV/GDAT exports retain full un-decimated rows).
   - Pre-compiled custom math expressions once via `SafeExpressionEvaluator.compile` (with BNGL complex-name aliasing and safe fallback to `evaluateExpression`) and reused a scratch variable object across synchronous row evaluations instead of re-parsing ASTs and compiling regexes per row.
   - Wrapped `ResultsLineChart`, `InlineLegend`, and `ExternalLegend` in `React.memo`, stabilized callbacks/derived domains/legend payloads in `ResultsChart`, and guarded `ResizeObserver` `setDimensions` against no-op state updates.
2. **Lazy-load method-specific simulation options (`components/SimulationControls.tsx`, `components/SimulationMethodOptions.tsx`)**:
   - Split the 300-line ODE/SSA/PLA/PSA/NFsim advanced options sub-panel (`11.23 kB` raw / `2.16 kB` gzip) into on-demand `SimulationMethodOptions`, keeping the default `Auto` options popover synchronous while preventing bundle growth in `index-*.js`.

### Playwright UX, Keyboard & Accessibility Audit (Light & Dark Themes, `1440x900` & `1280x720`, `@axe-core/playwright`)

| Finding (across 64 light/dark `1440x900` & `1280x720` checks) | Before | After | Resolution |
| --- | ---: | ---: | --- |
| Broken keyboard focus entry, Tab trap & Escape return in `SimulationControls` options dialog | 8/8 failed | **0/8** | Wired `useModalFocusTrap` (with optional `shouldRestoreFocusRef` so outside clicks don't steal focus) into `components/SimulationControls.tsx` & `src/hooks/useModalFocusTrap.ts`. |
| Missing ARIA menu keyboard navigation (`ArrowDown`/`ArrowUp`/`Home`/`End`), Escape focus return & permanent idle `mousedown` listeners in `Dropdown` | 24/24 menu checks failed | **0/24** | Implemented WAI-ARIA Menu Button keyboard navigation, Escape trigger focus restoration, fallback trigger `Enter`/`Space`, and open-only `mousedown` listener in `components/ui/Dropdown.tsx`. |
| `SimulationModal` React Rules-of-Hooks violation (`return null` before `useMemo`), missing focus trap/Escape cancel, `<h3>` heading order & low contrast | Present | **Fixed** | Moved early return after hooks, wired `useModalFocusTrap` (`onClose={onCancel}`), promoted heading to `<h2>`, and raised WCAG AA contrast in `components/SimulationModal.tsx`. |
| Model Explorer (`public/umap.html`) `[moderate]` axe violations (`landmark-one-main`, `page-has-heading-one`, `region` ×6), missing ARIA labels & `Enter` on toolbar buttons navigating away | 32 nodes + 4 kbd failures | **0 violations / 0 failures** | Replaced wrapper `<div>`s with `<header>`, `<h1>`, `<main>`, added `aria-label`/`aria-pressed`, guarded button `Enter` in document keydown handler, and hoisted `models.indexOf(model)` out of `.map()` in `findSimilar()`. |
| Post-fix Playwright UX/keyboard/axe matrix (`light` & `dark` × `1440x900` & `1280x720`) | 40+ failures | **64/64 PASS (0 failures)** | Verified live across all 4 viewport/theme combinations. |

### Verification Gates
- `npm run type-check`: PASS (0 errors)
- `npx eslint` on all 11 modified/created `.ts`/`.tsx` files: PASS (0 errors)
- `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS (`files: 4 -> 3`, `exports: 126 -> 124`, `types: 144 -> 140`; `.suppression-budget.json` untouched)
- `npm run test:fast`: PASS (`112/112` files, `1055/1055` tests, including `4/4` in `tests/ui/ChartDecimationAndPerf.spec.tsx` and `27/27` in `tests/ui/PerfUxAccessibility.spec.tsx`)
- `npx playwright test tests/playwright/bng3-browser-smoke.spec.ts`: PASS (`1/1`, `2.5s`)
- `npm run build:quick && npm run build:verify`: PASS (`index-D_elQaQ_.js` `407.89 kB` / `127.31 kB` gzip; 0 Vite chunk-size warnings)
- `git diff --check origin/perf-ux/daily-opt-2026-12-22` & `.suppression-budget.json`: PASS (0 whitespace issues, `.suppression-budget.json` untouched)
