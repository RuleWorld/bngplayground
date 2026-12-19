# Chaos Audit Log

Dated ledger of randomized end-to-end "Real Biologist" Playwright chaos audits on `akutuva21/julesplayground`.

---

## 2026-12-17

- **Session Seed:** `2026-12-17-cc9c1e89`
- **Base Ref:** `origin/main` (`f7132631`)
- **Random Entry State:** `random-gallery-model` (`Mitra 2019`, index 6 of 138 in Example Gallery) at `1440×900`
- **Randomly Permuted Category Order:** `solvers` → `analysis` → `layout_and_edge_cases` → `persistence` → `visualizations` → `editor`
- **MCP / Tool-Init Smoke:**
  - `npm run test:tool-init`: PASS (`ode`, `ssa`, `nf` all OK)
  - `npm run test:mcp-conformance`: PASS (all scored `2026-07-28` scenarios passed; 163 passed, 30 extension-only scenarios unscored)

### Tools Exercised
- **Core Solvers:** ODE, SSA, NFsim (`bng3_nf.wasm`), cancellation path, parameter-edit re-run verification.
- **Analysis Tools:** Parameter Scan (with mid-tab model switch), Local Sensitivity (FIM), Parameter Estimation (VI), Bifurcation Analysis, What-If Compare, Steady State, Flux Analysis, Verification, Global Sensitivity (Sobol).
- **Visualizations:** Time Courses chart, Network Contact Map / Regulatory / Rules / Influence / Network Analysis (Cytoscape canvas size checks), Rule Cartoons, Trajectory Explorer (UMAP), Model Explorer (UMAP).
- **Editor:** Monaco live edits, Format BNGL, Undo (`Meta+Z`), Parameter Sliders, broken-syntax parse error handling, Designer Mode round-trip, `.bngl` file upload & same-file re-upload.
- **Persistence & Sharing:** Version History (save snapshots, semantic diff, restore via "Load This Version"), Share-Link generation + new-tab open + full page reload, Export menu (`BNGL`, `SBML`, `NET`) + SBML re-import.
- **Layout & Edge Cases:** Narrow laptop viewport (`1024×680`), Analysis dropdown bounds, dark mode toggle.

### Findings

| # | Severity | Area | Finding | Repro Steps & Evidence | Status |
|---|---|---|---|---|---|
| 1 | **High** | Persistence | **Version History "Load This Version" strands user on `"Parse a model to use version tracking."` and loses history key alignment.** | Load `vh_probe.bngl`, save 2 snapshots (`SnapA_015`, `SnapB_088`), select `SnapA_015`, click **Load This Version**. `VisualizationPanel` passed `id = ''` and `App.tsx` called `handleCodeChange` (`setModel(null)`) without re-parsing, collapsing `VersionHistoryTab` into the empty state; `VersionHistoryTab` also lacked `modelName`/`modelId` props so auto-snapshots under `vh_probe` were invisible under `untitled`. Also fixed post-simulation toast link (`Network` now opens tab 1 instead of tab 2 Parameter Scan). | **Fixed** (`d8c89034`) |
| 2 | **High** | Sharing | **Reloading a Share-Link tab loses the shared model, and uncompressed base64 share URLs are unnecessarily long.** | Generate a `#model=...` share URL → open in a new tab (`PhosR` loads) → press browser Reload. `App.tsx` called `clearModelFromUrl()` immediately on startup, stripping the hash so reload reset the workspace to the default gallery model. Fixed to retain the hash across reloads (clearing only when loading another model) and compressed share payloads via `pako.deflateRaw` + URL-safe base64 (`z.<payload>`) with full backward compatibility for legacy base64 links. | **Fixed** (`c4475c98`) |
| 3 | **Medium** | Editor | **Re-uploading the exact same `.bngl` file from disk silently does nothing.** | Load `reupload_same.bngl` → modify code in Monaco (`kf 9.99`) → re-select `reupload_same.bngl` via file input. `EditorPanel.tsx` cleared `event.target.value = ''` on the SBML/XML branch but not on the `.bngl` branch, so `onChange` never fired. | **Fixed** (`a6e0d370`) |
| 4 | **Medium** | Layout | **Network View Mode buttons (`Regulatory`, `Rules`, `Influence`, `Analysis`) and Contact Map `Circle` layout button clip horizontally past viewport at `1024×680`.** | Resize viewport to `1024×680` → open **Network** tab. Non-wrapping header flex row pushes view buttons to `right=1219px` (`vw=1024px`). | Logged for follow-up |
| 5 | **Medium** | Persistence / SBML | **Re-importing an exported SBML file reports `"SBML imported successfully!"` but leaves `model = null` (`Export NET` and `Run simulation` stay disabled until manual Parse).** | Export SBML from a valid model → re-import the downloaded `.sbml` file via Load → `handleImportSBML` calls `handleCodeChange(result.bngl)` without `handleParse`. | Logged for follow-up |
| 6 | **Low** | Solvers / UX | **Editing a parameter manually in Monaco after a simulation does not show an explicit "results out of sync" badge before re-run.** | Run ODE → edit `kf 0.15` to `kf 5.0` in Monaco without clicking Run. Fast-path parameter patch updates asynchronously for pure numeric edits, but non-parameter edits show no explicit stale-plot indicator until Parse/Run. | Logged for follow-up |
| 7 | **Low** | Gallery / Upstream | **Random gallery model `Mitra 2019` fails BNG3 parse on load.** | Load `Mitra 2019` from Example Gallery → console logs `[PARSE_ERROR] Unknown parameter dependency 'KD_LckCd28__FREE' referenced by 'KD_LckCd28'`. (Upstream RuleHub model / BNG3 parser; RuleHub intentionally untouched.) | Logged (RuleHub/BNG3 upstream) |
| — | **Intentional** | Editor / Designer | **Designer Mode generates and syncs its BNGL output into Code on switch; Format BNGL strips `#` comments and excess whitespace.** | Confirmed as intended product behavior by maintainer during PR review; left unchanged. | By design |

### Verification
- `npm run type-check`: PASS (0 errors)
- `npx eslint` on new/modified files (`src/utils/shareUrl.ts`, `components/EditorPanel.tsx`, `tests/ui/EditorFileReload.spec.tsx`, `tests/ui/VersionHistoryRestore.spec.tsx`, `tests/shareUrl.spec.ts`): PASS (0 errors, 0 warnings)
- `npm run test:fast`: PASS (116 test files, 1,250 tests passing)
- `npm run build:quick`: PASS
- Live Playwright E2E verification (`verify-fixes-playwright.mjs`): PASS across `.bngl` same-file reload, Version History restore, and compressed `z.` Share-Link round-trip + full page reload with 0 uncaught `pageerror`s.

---

## 2026-12-18

- **Session Seed:** `2026-12-18-db0a209e`
- **Base Ref:** `origin/main` (`df510308`)
- **Random Entry State:** `blank-editor` (cleared Monaco editor + Parse check) at `1440×900`
- **Randomly Permuted Category Order:** `analysis` → `persistence` → `visualizations` → `layout_and_edge_cases` → `solvers` → `editor`
- **MCP / Tool-Init Smoke:**
  - `npm run test:tool-init`: PASS (`ode`, `ssa`, `nf` all OK)
  - `test:mcp-conformance`: not applicable in this repo (`bionetgen mcp` lives upstream in `RuleWorld/BNG3`)

### Tools Exercised
- **Analysis Tools:** Parameter Scan (with mid-tab model switch), Local Sensitivity (FIM), Global Sensitivity (Sobol), Parameter Estimation (VI + Auto-Generate), ABC-SMC (Inference), Profile Likelihood, Steady State, Bifurcation Analysis, Temporal Info Theory (SSA firing log), PK/PD Framework, Flux Analysis, What-If Compare, Verification, Jupyter Export.
- **Persistence & Sharing:** Version History (snapshots & restore), compressed `z.` Share-Link round-trip + full page reload, Export (`BNGL`, `SBML`, `NET`, `ODE`) + SBML round-trip re-import, ResultsChart Export dialog.
- **Visualizations:** Time Courses chart + Custom Expressions (`RatioA = PhosA / (FreeA + 1)`) across parameter edits and model switches; Network Contact Map, Regulatory, Rules, Influence, and Network Analysis (Cytoscape canvases); Rule Cartoons, Model Explorer (UMAP), Trajectory Explorer (UMAP).
- **Core Solvers:** ODE, SSA, NFsim (`bng3_nf.wasm`), Options popover switching, live numeric parameter edits in Monaco, running simulation while on Network tab.
- **Editor:** Blank-editor parse, corrupted-BNGL parse after simulation, Parameter Sliders, Designer Mode round-trip, Header inline document title rename.
- **Layout & Edge Cases:** Narrow laptop viewport (`1024×680`) with and without Project Explorer sidebar open, Analysis dropdown viewport bounds, dark mode toggle.

### Findings

| # | Severity | Area | Finding | Repro Steps & Evidence | Status |
|---|---|---|---|---|---|
| 1 | **High** | Persistence / SBML | **Re-importing an exported SBML file leaves `model = null` (`Run simulation`, `Export NET`, and `Export ODE` stay disabled) despite reporting `"SBML imported successfully!"`.** | Export SBML from a valid model → re-import `.sbml` via file input (`codeLen=2044`, `runEnabled=false`, `netDisabled=true`). `App.tsx`'s `handleImportSBML` called `handleCodeChange(result.bngl)` without invoking `handleParse(result.bngl)` or clearing `loadedModelId`. Extracted `importSbmlFile` in `src/utils/sbmlImport.ts` to auto-parse atomized BNGL and only report success when parsing succeeds. | **Fixed** (`21828f73`) |
| 2 | **High** | Analysis | **Prominent EmptyState `"Start Analysis"` buttons in ABC-SMC, Global Sensitivity (Sobol), and Profile Likelihood stay enabled when prerequisites are unmet and silently do nothing on click.** | Open ABC-SMC on any model without observables named `A, B` (default sample data) → header `Start Inference` is disabled, while central EmptyState `Start Analysis` is enabled (`disabled: false`) and hits `if (!canRun) return;` with zero feedback. Same silent no-op in Sobol (`Clear` all params) and Profile Likelihood (0 selected params). Added `disabled`/`title` support to `EmptyState` and aligned all three tabs' EmptyState CTAs with their header guards. | **Fixed** (`5ed7088f`) |
| 3 | **High** | Visualizations | **Custom Expressions leak across model switches and silently vanish from the Time Courses chart on same-model re-parse.** | Add `RatioA = PhosA / (FreeA + 1)` on Model A → edit `kf` in Monaco → `VisualizationPanel` overwrote `visibleSpecies` with only observables, hiding `RatioA` from the chart; then load Model B (`ObsX`, `ObsY`) → `RatioA` remained in `ExpressionInputPanel` referencing nonexistent observables. Reconciled `expressions` and `visibleSpecies` on model/identity changes so valid expressions stay plotted across same-model edits, invalid ones are pruned, and model switches start clean. | **Fixed** (`8d14a1d7`) |
| 4 | **Medium** | Layout | **Network View Mode buttons (`Contact Map`, `Regulatory`, `Rules`, `Influence`, `Analysis`) and Contact Map `Circle` layout button clip horizontally past `1024×680` viewports (and worse with Project Explorer open).** | Resize to `1024×680` → open **Network** tab → `Regulatory` clips at `right=1037px` (`vw=1024px`); open Project Explorer → `Contact Map` clips at `right=1094px`. Enabled `flex-wrap` on `VisualizationPanel`'s tab header + Network View Mode group and `ContactMapViewer`'s layout/action toolbar rows. | **Fixed** (`22f4fc66`) |
| 5 | **Medium** | Editor / UX | **Stale simulation chart stays displayed with no out-of-sync indicator after editing BNGL code to invalid/corrupted syntax.** | Run ODE → paste corrupted BNGL into Monaco → `.recharts-wrapper` remains visible with no stale-results badge or inline parse-error banner until manual re-parse/clear. | Logged for follow-up |
| 6 | **Low** | Upstream WASM | **`bng3_finite.wasm` emits `line 1:0 mismatched input '<EOF>'` to `stderr`/`console.error` on finite runs (3× per ODE/SSA run, amplified to 3,183× during Bifurcation continuation).** | Run ODE/SSA/Local Sensitivity/Parameter Estimation/Bifurcation → Emscripten `printErr` logs ANTLR `<EOF>` messages from `bng3_finite.wasm` without affecting numerical results. (Upstream `RuleWorld/BNG3` C++ WASM binary.) | Logged (RuleWorld/BNG3 upstream) |
| 7 | **Low** | Editor / UX | **Clicking `Run simulation` while viewing the Network tab runs the simulation in the background without switching to Time Courses (only shows a toast link).** | Open Network tab → click `▶ Run` → active tab remains `🔗 Network`. Mildly surprising if the user expects immediate trajectory feedback, though toast provides a direct `Time Courses` link. | Logged for follow-up |

### Verification
- `npm run type-check`: PASS (0 errors)
- `npx eslint` on all modified/new files (`App.tsx`, `src/utils/sbmlImport.ts`, `components/ui/EmptyState.tsx`, `components/tabs/ABCSMCTab.tsx`, `components/tabs/SobolSensitivityTab.tsx`, `components/tabs/ProfileLikelihoodTab.tsx`, `components/VisualizationPanel.tsx`, `components/ContactMapViewer.tsx`, `tests/sbmlImport.spec.ts`, `tests/ui/EmptyStateActionGuard.spec.tsx`, `tests/ui/CustomExpressionsModelSwitch.spec.tsx`, `tests/ui/NetworkToolbarResponsive.spec.tsx`): PASS (0 errors)
- `npm run test:fast`: PASS (96 test files, 934 tests passing)
- `npm run build:quick && npm run build:verify`: PASS (54 JS chunks, 7 BNG3 WASM artifacts, 0 legacy modules)
- `node scripts/check-suppression-budget.mjs`: PASS (0 new suppressions)
- Live Playwright E2E verification (`verify-fixes-2026-12-18.mjs`): PASS across SBML export/re-import auto-parse (`Run` & `Export NET` enabled, 14 curves rendered), ABC-SMC & Sobol EmptyState disabled-state parity, Custom Expressions persistence/cleanup across same-model edit (4 curves) and model switch (2 curves), and `1024×680` Network/Contact Map toolbar bounds (with and without Project Explorer) with 0 uncaught `pageerror`s.
