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


---

## 2026-12-19

- **Session Seed:** `2026-12-19-3c2dd0f5` (supplemented with targeted entry-state probes `corrupted-bngl` & `blank-editor` under seeds `2026-12-19-288eeffb` and `2026-12-19-87cbfa39`)
- **Base Ref:** `origin/main` (`7b852d99`; deduplicated against open PRs `#1170`, `#1171`, `#1172`, `#1173`)
- **Random Entry State:** `random-gallery-model` (index 21 of 138 in Example Gallery) at `1440×900`
- **Randomly Permuted Category Order:** `solvers` → `persistence` → `analysis` → `layout_and_edge_cases` → `editor` → `visualizations`
- **MCP / Tool-Init Smoke:**
  - `npm run test:tool-init`: PASS (`ode`, `ssa`, `nf` all OK)
  - `test:mcp-conformance`: not applicable in this repo (`bionetgen mcp` lives upstream in `RuleWorld/BNG3`)

### Tools Exercised
- **Core Solvers:** ODE, SSA, PLA, PSA, and NFsim (`bng3_nf.wasm`) via Simulation Options popover; structural & parameter edits in Monaco followed by direct `Run` (verifying auto-parse); switching to Network tab mid-run; rapid double-click Run.
- **Persistence & Sharing:** Version History (manual labeled snapshots `ProbeSnap1`/`ProbeSnap2`, auto-snapshots, timeline selection, and `Load This Version` restore), compressed `z.` Share-Link generation + new-tab open + full page reload, Export menu (`BNGL`, `SBML`, `NET`, `ODE`) + SBML round-trip re-import, ResultsChart Export dialog.
- **Analysis Tools:** Parameter Scan (1D scan + mid-tab model switch), Steady State, Local Sensitivity (FIM), Parameter Estimation (`Auto-Generate` CSV + model switch), Global Sensitivity (Sobol), Profile Likelihood, ABC-SMC, Bifurcation Analysis, Flux Analysis (CRNT), What-If Comparison (parameter multiplier & model switch), Verification (constraints + model switch), Temporal Info Theory (SSA firing log), PK/PD Framework, Jupyter Export.
- **Visualizations:** Time Courses chart (curves, legend, linear/log axes, Export dialog), Network Contact Map, Regulatory, Rules, Influence, and Network Analysis (Cytoscape canvas size checks), Rule Cartoons, Model Explorer (UMAP), Trajectory Explorer (SSA ensemble + UMAP + model switch).
- **Editor:** Corrupted BNGL syntax-error diagnostics & Monaco markers, Parameter Sliders live chart re-simulation, structural observable rename + direct Run, Designer Mode round-trip, Header inline document title rename.
- **Layout & Edge Cases:** Narrow laptop viewport (`1024×680`) on Time Courses, Network, and Network + Project Explorer (0 overflow issues), dark mode toggle.

### Findings

| # | Severity | Area | Finding | Repro Steps & Evidence | Status |
|---|---|---|---|---|---|
| 1 | **High** | Editor / Parse Diagnostics | **BNGL syntax errors print line/column diagnostics only to browser `console.error`, leaving Monaco with 0 red markers, no `Error` badge, and no line numbers in the toast.** | Paste BNGL with syntax errors on lines 4, 7, and 16 → click **Parse**. BNG3 ANTLR printed `line 4:11 ...`, `line 7:5 missing ')'`, `line 16:10 extraneous input '->'` to Emscripten `printErr` while `sessionOpen` returned only `BNGL syntax errors in inline.bngl: 4 error(s)` and `App.tsx` called `setValidationWarnings([])` + `setEditorMarkers([])` (`markerCount: 0`, header `"BNGL EditorAB"`). Fixed by capturing per-call `printErr` ANTLR diagnostics in `Bng3HostClient` (`services/bng3Loader.ts`), extracting line/column markers in `src/utils/parseErrorMarkers.ts`, and populating Monaco error markers + editor `Error` badge in `App.tsx`. | **Fixed** (`ff91bfd6`) |
| 2 | **High** | Analysis / What-If Compare | **What-If Comparison immediately relabels old trajectories when the multiplier dropdown changes before re-running, leaves `Compare` enabled on orphaned parameters after model switches, and ignores active simulation horizon options.** | Run `kf × 2×` on Model A (`curves: 6`, badge `Modified (2×)`) → change dropdown to `10×` without clicking **Compare** → badge and legend immediately lie (`Modified (10×)`) over `2×` data. Switch to Model B (`k_on`, `k_off`) → `<select>` shows `"Select parameter..."` (`value: ""`), yet **Compare** stays enabled and fails with `"Parameter not found"`. Fixed in `components/ComparisonPanel.tsx` & `components/VisualizationPanel.tsx` by snapshotting `appliedComparison`, showing an out-of-sync prompt when controls change, resetting orphaned `selectedParam` on model switch, and forwarding active `simulationOptions`. | **Fixed** (`bda96331`) |
| 3 | **High** | Analysis / Verification | **Verification tab keeps stale `Failed ✕` badges and orphaned Model A constraints masquerading under Model B's first observable after switching models.** | On Model A (`FreeA`, `PhosA`), add constraint (`FreeA < 100`) → fails (`1 failed`). Switch to Model B (`ObsX`, `ObsXY`) and parse (no run yet) → Verification still displays `Failed ✕` and `"Verification Summary: 0 passed, 1 failed"` from Model A, while `<Select value="FreeA">` visually falls back to `ObsX` even though React state still evaluates `FreeA`. Fixed in `components/tabs/VerificationTab.tsx` by pruning constraints whose observables no longer exist on model switch and clearing verification results automatically when `results` is cleared. | **Fixed** (`f3a16cbc`) |
| 4 | **High** | Visualizations / Trajectory Explorer | **Trajectory Explorer retains Model A's completed ensemble UMAP, observable chips, and Export control after switching to Model B, and does not abort in-flight ensemble runs on model switch.** | Run SSA ensemble on Model A (`FreeA`, `BoundAB`, `PhosA`) → switch to Model B (`ObsX`, `ObsXY`) and parse → Model A's UMAP scatter, `FreeA`/`PhosA` toggles, and `📥 Export` remain displayed; an in-flight Model A ensemble can also overwrite Model B on completion. Fixed in `components/tabs/TrajectoryExplorerTab.tsx` by clearing ensemble state on `model` change and aborting in-flight `AbortController` runs on model switch or unmount. | **Fixed** (`a65ea18b`) |
| 5 | **Medium** | Analysis / Parameter Estimation | **Parameter Estimation keeps auto-generated CSV data from Model A (`time, FreeA, BoundAB, PhosA`) when switching to Model B (`ObsX, ObsXY`).** | Click **Auto-Generate** on Model A → switch to Model B (`ObsX, ObsXY`) → CSV editor still shows Model A's synthetic trajectories (`Run Estimation` stays disabled due to 0 observable overlap until user clicks **Auto-Generate** or **Clear**). Left unchanged for now to avoid unexpectedly wiping real user-pasted CSV data on minor edits; track synthetic-origin flag in a follow-up. | Logged for follow-up |
| 6 | **Low** | Upstream WASM | **`bng3_finite.wasm` still emits benign `line 1:0 mismatched input '<EOF>'` to `stderr` during finite runs.** | Observed during ODE/SSA/analysis runs (previously tracked upstream in `RuleWorld/BNG3`). | Logged (RuleWorld/BNG3 upstream) |

### Verification
- `npm run type-check`: PASS (0 errors)
- `npx eslint` on all 11 modified/added `.ts`/`.tsx` files: PASS (0 errors)
- `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS
- `npm run test:fast`: PASS (101 test files, 945 tests passing)
- `npm run test:full:safe`: PASS (77 test files, 836 tests passing)
- `npm run build:quick && npm run build:verify`: PASS
- `npx playwright test tests/playwright/bng3-browser-smoke.spec.ts`: PASS (1/1)
- Live Playwright E2E verification (`verify_fixes_2026_12_19.mjs`): PASS across BNG3 parse-error Monaco markers (`markerCount: 4` on lines `[4, 4, 7, 16]`, `Error` badge, `Line 4:11:` toast), What-If Comparison applied-multiplier snapshot + model-switch reset, Verification Tab orphaned-constraint pruning + summary reset, and Trajectory Explorer model-switch cleanup, with 0 uncaught `pageerror`s.

## 2026-12-20 · Evening chaos audit

**Seed** `2026-12-20-6ee4daf52dd5534979824ab7` (local date plus 96 random bits). Python `random.Random(seed)` chose from blank, gallery, partial, share and narrow, then shuffled editor, solvers, analysis, visual, persistence and tool-init. **Entry** was a blank Monaco buffer in Chromium at 1440 × 900 on local Vite. Base was `main` at `341cc5db`. The only open PR, #1197, replaced the WASM bundle. No pending ledger existed.

### Journey and evidence

The main model used `A(b,p~u) + B(a) <-> A(b!1,p~u).B(a!1) kf, kr` and catalytic release to `A(b,p~p) + B(a)` at `kcat`. Initial counts were 100 and 80, rates 0.1, 0.05 and 0.2, and the ODE action used 40 time units and 80 steps. Its observables were FreeA, BoundAB and PhosA. The replacement model bound X to Y with observables ObsX and ObsXY. Focused Playwright runs repeated menu, solver, fitting and chart actions using their accessible names.

1. **Tool initialization** passed ODE, SSA and NFsim via `npm run test:tool-init`. No `test:mcp-conformance` script exists in this checkout.
2. **Persistence** saved SnapOne, edited kf to 0.88, parsed, saved SnapTwo, compared and restored 0.1. A shared kf of 0.42 survived a new tab and full reload. Exported BNGL (612 bytes), SBML (4,304 bytes), NET and ODE. Reloaded BNGL and SBML through the editor. Downloaded current-view GDAT and SVG in the chart ZIP.
3. **Visualization** dragged to zoom, hid and restored a legend series (3 → 2 → 3 curves), toggled log scale and visited Contact Map, Regulatory, Rules, Influence, reaction network Analysis and Rule Cartoons. Switched Model Explorer between 2D and 3D, dragged and zoomed its 426-model canvas. Ran an SSA ensemble and selected Run #0 in Trajectory Explorer's three-input UMAP.
4. **Solvers** ran ODE, SSA, NFsim, PLA, PSA and Auto with three curves each. Switched to Network during Run and rapidly re-ran. Increased counts to 5,000,000 and 4,000,000, edited kf to 0.98 during SSA and clicked Cancel. The UI reported “Simulation cancelled.” and enabled Run. Undo/redo returned 0.1 then 0.98. A fresh ODE run completed.
5. **Analysis** ran a 1D scan, steady state, local sensitivity, bifurcation continuation, parameter estimation, SSA firing log and What-If (kf × 2, six base/modified curves). Switched models during analysis checks. Inspected Sobol, profile likelihood, ABC-SMC, flux/CRNT, verification, PK/PD and Jupyter export controls.
6. **Editor and layout** changed a slider and edited kf to 5.0, each changing the chart. Direct Run after renaming PhosA produced the PhosA_NEW legend button. An empty Recharts legend selector was a probe error. Corrupt BNGL produced four markers on lines 4, 4, 7 and 10, cleared curves and disabled Run. Switched Designer/Code, renamed the document and toggled dark mode. No horizontal control overflow at 1024 × 680 in Time Courses or Network with/without Explorer.

### Reproduced findings

| Severity | Steps and observed evidence | Resolution and replay |
|---|---|---|
| High | Parameter Estimation → PEtab → Auto-Generate. Remove all PhosA measurement rows, then erase the textarea. The preview remained “using uploaded files” with “11 TP \| 3 Obs” and Run Estimation enabled. Generated in-memory files shadowed edits. | `efee508e` keeps generated PEtab in combined text. Replay showed 2 Obs after removal and disabled fitting on erase. Vitest checks an edited value of 42 reaches the worker. |
| High | Auto-generate CSV and PEtab, then parse X/Y while the fitting tab stays open. CSV still began `time, FreeA, BoundAB, PhosA` alongside “No matching observables!”. PEtab retained 11 time points and enabled fitting. | `220a0f03` clears synthetic inputs and cancels obsolete generation. Replay cleared both generated formats and preserved user edits. Tests also cover pending requests and failed generation. |
| Medium | Export Time Courses → Current view → GDAT, unzip and paste `current-view.gdat` in fitting. The header `# time` followed by tab-separated observables was discarded. The UI showed “Invalid time value on line 1”. | `f4ce34a7` reads Playground GDAT with strict numeric and time validation. Replay matched all 81 time points and 3 observables and rendered the fit. A 50-evaluation trial reported 51 evaluations and “Did not converge”. The budget overrun remains for upstream investigation. |
| Medium | Parse a parameter change and save a labeled copy immediately. The five-entry timeline called SnapTwo (HEAD, 0 changes) “Initial version — no changes.” | `b6ac4189` checks ancestry. Replay showed “No semantic changes since the previous version.” and a separate baseline comparison showed 0.1 → 0.88. |
| Low | Run a valid finite simulation and inspect the console. Repeated `line 1:0 mismatched input '<EOF>'` stderr accompanied successful charts. | Previously observed upstream WASM diagnostic. No engine changes. |

The full trace had zero uncaught page errors or failed requests. Five other console errors corresponded to the deliberate invalid parse. The app automatically fetched the public RuleHub manifest and default AB example via GET. The dedicated 3D replay intercepted external catalog reads and used local embeddings. No RuleHub changes or sync.

### Local verification

Type-check, fast tests (1,051), full safe suite (896), quick build, dist verification, browser WASM smoke (Chromium), dead-code and suppression gates passed. All four fixes passed focused browser replays. Workspace lint exited nonzero with 179 errors outside the diff. ESLint on all six changed TypeScript files reported zero errors and four existing warnings.

## 2026-12-21 · Evening chaos audit

**Seed** `2026-12-21-df73a50429c6c17b76864fdd` combines the New York date and 96 random bits. The first little-endian uint32 of SHA-256(seed) initialized a generator with `s = (1664525*s + 1013904223) mod 2^32`. Each draw picked index `floor(s*n/2^32)`. Drew from blank, gallery, partial, share, narrow, then sampled editor, solvers, analysis, visual, persistence, init without replacement. Chromium started at **1024 × 680** on local Vite preview. Focused replays used 1440 × 900.

**Base** was #1198 at `2bc59275`, the newest mergeable chaos PR. Reviewed #1197–1202 and excluded the WASM updates, fitting/history fixes, accessibility and loading work, worker and override fixes, and the validation, cancellation and empty-ensemble export fixes. No pending ledger. Playwright intercepted remote catalog requests with local fixtures. No gallery sync.

### Journey

Used A(b,p~u~p) and B(a) at 100 and 80. Reversible binding used kf = 0.1 and kr = 0.05. Catalytic release produced phosphorylated A at kcat = 0.2. The action specified ODE to 40 with 80 steps. Observables were FreeA, BoundAB and PhosA.

1. **Analysis.** Ran a 1D parameter scan, steady state, local sensitivity (FIM), fitting data generation, bifurcation continuation, What-If Compare (kf × 2, six curves) and SSA firing log. Reparsed an X/Y model with ObsX and ObsXY between tools. The old scan cleared. Inspected Sobol, profile likelihood, ABC-SMC, flux/CRNT, verification, PK/PD and Jupyter controls. Ran fitting with exported data in step 4.
2. **Visualizations.** Dragged to zoom, toggled a legend series (three curves to two and back) and log scale. Opened Contact Map, Regulatory, Rules, Influence, reaction network Analysis and Rule Cartoons. Rotated and zoomed Model Explorer in 3D, then switched to 2D (426 local embeddings). Ran an SSA ensemble and selected Run #5 in the three-input trajectory UMAP.
3. **Tool initialization.** `npm run test:tool-init` passed ODE, SSA and NFsim on the existing preview. No `test:mcp-conformance` script exists.
4. **Persistence.** Saved labeled versions around a kf change from 0.1 to 0.88, compared the diff and restored 0.1. Shared 0.42 survived opening a new tab and reloading. Exported and reloaded BNGL (612 bytes) and SBML (4,304 bytes), also downloaded NET and ODE. Exported chart GDAT with SVG, unzipped and pasted GDAT in Parameter Estimation. Preview showed “81 TP | 3 Matching Obs”. A 50-evaluation fit rendered three experimental and three fitted series.
5. **Solvers.** ODE, SSA, NFsim, PLA, PSA and Auto each rendered three curves. Switched to Network after starting a run. With 5,000,000 A and 4,000,000 B, edited kf to 0.98 while SSA was running. Cancel showed “Simulation cancelled.” and enabled Run. Undo and redo returned 0.1 and 0.98. Rapid ODE reruns completed with three curves.
6. **Editor and layout.** Slider edits changed code and curves. Editing kf to 5 and directly running changed the plot. Renaming PhosA produced the PhosA_NEW legend button. A malformed expression, incomplete molecule and doubled arrow produced markers on lines 4, 4, 7 and 10, cleared curves and disabled Run. Switched Designer/Code, renamed the document, toggled dark mode and checked Time Courses and Network with and without Explorer. Document width stayed 1024 px with no horizontal control overflow.

### Reproductions and verified fixes

| Severity | Steps and evidence before the fix | Replay on rebuilt preview |
|---|---|---|
| High | Parameter Scan → 1D → kf, ODE, t_end 12, five default points → Run Scan. Change to kr, SSA and 72 without running again. Export Full result. The CSV still said kf at 0.09–0.11, but both `manifest.json` and `analysis/settings.json` claimed kr at 0.045–0.055, SSA and 72. | `bb4aa729` keeps settings with the scan and flags pending edits. Both files recorded kf, ODE and 12. The CSV was byte-identical. |
| High | Bifurcation → kf, FreeA, Max Steps 16 → Run Continuation. Change to kr, PhosA and 57. Export Full result. The diagram axes still said kf and FreeA, but both settings files claimed kr, PhosA and 57. | `f3e05638` exports the actual parameter, plotted observable and run limits. Both files recorded kf, FreeA and 16 with identical branch CSV and an inline notice about unapplied edits. |
| Medium | Run the 1D scan above with FreeA. Select PhosA. The selector read PhosA while legend buttons still read “Hide series FreeA” and “Show series PhosA”. | `0748aebd` switches the curve. The buttons reversed and all five Current view rows contained only PhosA. |
| Medium | In that scan hide the only visible series. In What-If Compare run kf × 2 and hide all six. Each panel had zero visible curves. Export Current view silently downloaded all three scan observables or all six comparison columns. | `919e0b79` disables empty current downloads and explains how to proceed. Both Full result ZIPs remained available. Showing FreeA again exported only FreeA in the scan and only FreeA (base) alongside time in comparison. |

### Other findings and verification

- **Low.** At 1024 × 680, run ODE and immediately open Parameter Scan. The success alert at bottom right intercepted Run Scan for the 3.5-second click window. Waiting for dismissal let the same click succeed.
- **Medium, previously logged.** The GDAT fit above showed 51 objective evaluations for a budget of 50 and “Did not converge”. **Low, previously logged.** Valid finite runs still emit `line 1:0 mismatched input '<EOF>'` on stderr. Engine behavior was unchanged.
- Traces showed zero uncaught page errors or failed requests. Four syntax diagnostics and a worker parse error followed deliberate corruption. An empty default catalog prevented initial tool startup, and an object-shaped mock caused `manifest.forEach is not a function` in Model Explorer. Replays with the appropriate local fixtures passed. An empty Recharts legend query was a probe error confirmed via the accessible series buttons.
- All five new regression cases failed before their fixes. Focused tests (19), type-check, fast (1,056), full safe (896), quick build, dist guard (80 chunks, seven WASM artifacts), Chromium WASM smoke, tool-init, dead-code and suppression gates passed. Stopped the journey preview before rerunning smoke because Vite's per-project preview lock blocked its second server. Changed-file ESLint had zero errors and three existing warnings. Repository lint reported 178 errors outside this diff (179 on base). Raw Knip still lists unused items within budget.

---

## 2026-12-22

**Seed** `2026-12-22-c1420a5a85160cad9938662b` combines the New York date with 96 random bits. Python `random.Random(seed)` chose from blank, gallery, partial, share, narrow and shuffled editor, solver, analysis, visual, persistence, smoke. The last eight hex digits scaled by 2⁻³² picked gallery card 3 of 4. Chromium used local Vite preview at 1440 × 900. The gallery served local binding and phosphorylation fixtures under AB, ABC, ABp and ABC_ssa. The selected ABC_ssa fixture had A0 = 200. No remote catalog was needed.

**Base** #1203 at `c5538bf4` was the newest non-conflicting chaos PR. Reviewed #1197–1198 and #1199–1206, including the prior fitting, scan, comparison, graph, validation, worker and WASM changes. No pending reports.

### Journey in drawn order

1. **Analysis.** Used A0 = 100, B0 = 80, kf = 0.1, kr = 0.05, kcat = 0.2, 80 steps through t = 40. Ran 1D Scan, Steady State, local sensitivity (FIM), fit Auto-Generate, bifurcation continuation, What-If comparison and temporal firing analysis. Switching to an X/Y model cleared the scan curve and old labels. Inspected Sobol, Profile Likelihood, ABC-SMC, Verification, PK/PD and Jupyter Export without running them. Probed automatic Flux Analysis separately below.
2. **Persistence.** Saved alpha01 and beta88, compared kf 0.1 → 0.88 and restored 0.1. Shared 0.42 in a new page and retained it through full reload. Exported and re-imported BNGL (612 bytes) and SBML (4,304 bytes) with Run enabled. Downloaded NET, ODE and the chart ZIP. Pasted its GDAT into fitting, matched 81 times × 3 observables and ran Nelder-Mead.
3. **Solvers.** Switched to Network during the run sequence. ODE, SSA, NFsim, PLA, PSA and Auto each rendered three curves. With A0 = 5,000,000 and B0 = 4,000,000, edited kf to 0.98 during SSA, cancelled, saw “Simulation cancelled.” and regained Run. Undo/redo restored 0.1/0.98. A rapid ODE double-click returned three curves.
4. **Editor.** Sliders changed code and plot. Running directly after changing kf to 5 changed the curve and renaming PhosA showed PhosA_NEW. Broken syntax on lines 4, 7 and 10 produced four markers, cleared three curves and disabled Run. Switched to Designer and renamed the document.
5. **Initialization.** `npm run test:tool-init` passed ODE, SSA and NF using the local fixture. No `test:mcp-conformance` script exists.
6. **Visualization.** Drag zoom changed the x-axis to 2–34. Legend toggling reduced three curves to two. Checked log scale, chart export, Contact Map, Regulatory, Rules, Influence, Network Analysis and Rule Cartoons. Explicit Reaction → Run Analysis replay produced 4 nodes, 5 edges and 3 visible canvases. Rotated and zoomed Model Explorer, toggled 3D/2D and confirmed “3D • 426 models”. Ran an ensemble and selected Run #0 in trajectory UMAP. At 1024 × 680, Time Courses and Network with Explorer closed/open had 1024 px document width and no detected clipped controls. Toggled dark mode.

### Reproduced flux issues and rebuilt-preview checks

For all four, define k = 0.1 and 56 molecule types M0() through M55(), each seeded at 10. Observe M0(). Add 55 rules Step0 through Step54 converting Mi() to M(i+1)(), plus Gain and Loss as below, all at k. Run ODE to 2 over 10 steps. Open Analysis → Flux Analysis. Compare the DOM, Current view CSV and Full result ZIP.

| Severity | Reproduction and evidence on base | Verified result |
|---|---|---|
| High | Focus M0(). Gain M0() → M0() + M0() was blue and exported as neutral. Focus M1(). Loss M1() + M1() → M1() was also neutral. Checking presence on each side ignored copy counts. | `63a6891e` counts exact species. Gain became green/production and Loss red/consumption. Equal copies remain neutral. |
| High | Download either CSV and inspect the full flux-result JSON. The rate constant was 0.1 but the rate field was 0 because the UI parsed k as a float. | `e52d1a3f` preserves the rate expression as text. All 57 rows and JSON entries retained k. A scaled expression is covered by the regression test. |
| Medium | Select Top N → All. The channel count and full CSV had 57 reactions, but the table and Current view CSV stopped at 50. The settings recorded 50. | `f74ba6b4` showed and downloaded 57 and recorded all. Returning to 5 limited both views. |
| High | Change Time Point from index 10 to 1. Immediately after the change event the heading said [0, 0.2000] but Loss still showed 7.109e+0 from t = 2 and Export remained enabled. It later changed to 1.669e+0. Help also called the integral an instantaneous rate. | `ee13b34a` removed the stale heading, table and Export synchronously. The new result showed 1.669e+0 and restored Export. Help describes the integration interval. Failed and mismatched responses show errors. |

### Other observations and verification

- **Medium, previously logged.** Run the GDAT fit above with budget 50. The result reported 51 objective evaluations and “Did not converge”. **Low, previously logged.** Valid finite runs still print `line 1:0 mismatched input '<EOF>'` (465 entries in the main trace). Both remain open.
- The trace had no page errors or failed requests. Four syntax errors and one worker diagnostic followed the deliberate corruption. Five 200 ms probe timeouts checked for absent textareas. An initial fixture used IDs missing from the gallery and a legacy legend query returned an empty list. Replayed the seeded journey with registered IDs and accessible series buttons.
- Six focused Vitest cases passed. The original behavior failed targeted checks before each fix. All 57 reaction names and integrated values matched between full downloads before and after. Type-check, changed-file ESLint, fast (1,062), full safe (896), quick build, dist verification (80 chunks, seven WASM artifacts), Chromium WASM smoke, tool-init, dead-code and suppression gates passed. Full ESLint output matched the untouched base byte for byte (178 errors and 541 warnings). Raw Knip reported unused items within the existing budget.
