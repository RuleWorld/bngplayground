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
