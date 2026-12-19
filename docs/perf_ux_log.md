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
