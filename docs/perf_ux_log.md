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
