# Live Site Audit Log (`https://ruleworld.github.io/bngplayground/`)

Daily exploratory "first-time beginner" audit ledger for the live deployed BNG Playground site.

---

## 2026-12-19 — Exploratory Live-Site Audit & Fixes

- **Target:** `https://ruleworld.github.io/bngplayground/` (BNG3 `0995e171`), viewport `1280x800` (with Explorer closed and open).
- **Open PRs checked for deduplication:** `#1170` (`fix/audit-2026-12-19`), `#1171` (`perf-ux/daily-opt-2026-12-19`), `#1172` (`fix/daily-redteam-2026-12-19`).
- **Prior pending note folded in:** Earlier 2026-12-19 automation verification smoke run on default model `AB` (`0px` horizontal overflow with Explorer closed/open, BNG3 WASM `0995e171`, `simulation-results_2026-12-19_0505.zip` inspected cleanly, `0` page errors).
- **Random models tested (seeded `2026-12-19-8a59bbcb` / `2026-12-19-p3-entropy`):**
  - Default `AB` (ODE, plus careless empty/whitespace/gibberish/broken-rule/undefined-parameter editor abuse & negative/zero/blank/huge `T End`/`Steps` abuse)
  - `Compartment Endocytosis` (Feature Demos & NFsim; compartmental ODE)
  - `Compartment Nuclear Transport` (Feature Demos & NFsim; compartmental ODE, CSV export verified)
  - `Interferon Signaling` (Immunology)
  - `LR` (Tutorials; ODE, CSV export verified, full post-simulation Analysis sweep)
  - `Mitra 2019` (`Fcerig (fceri gamma2)`, Published Models — uses PyBioNetFit `kp1__FREE` placeholder parameters; flagged as upstream RuleHub model note)
- **Controls & tabs exercised:**
  - **Header:** Code / Designer Mode (including natural-language input check), Explorer toggle, inline rename (including blank rename guard), Share modal, BNGL Syntax Guide, About, Contact Us (`mailto:`), Theme toggle.
  - **Editor toolbar & exports:** Models gallery (categories + semantic & keyword search), Format, Parse, Run, Simulation Options popover (`Auto`/`ODE`/`SSA`/`PLA`/`PSA`/`NFsim`, `T End`, `Steps`), Parameter Sliders (rapid drags), Export BNGL / SBML / SED-ML / OMEX / NET / ODE.
  - **Time Courses:** Legend toggle & double-click isolate, All, X/Y Linear/Log scale toggles, Custom Expressions (invalid & valid math expressions), Reset View, Export current view CSV.
  - **Network (all 5 subtabs):** Contact Map, Regulatory, Rules Inspector, Influence, Analysis.
  - **Analysis dropdown (all 18 tabs, pre- and post-simulation):** Parameter Scan, Local Sensitivity, Global Sensitivity (Sobol), Parameter Estimation (VI), ABC-SMC, Profile Likelihood, Steady State, Bifurcation Analysis, Temporal Info Theory, Trajectory Explorer, Flux Analysis, Rule Cartoons, What-If Compare, Verification, Model Explorer, Jupyter Export (`.ipynb` download verified), Version History, PK/PD Framework.
  - **Workspace (OPFS):** Opened Explorer (`0px` horizontal overflow at `1280x800`), created Browser Project (`AuditProject2026`), opened New File input, closed project, verified Recent Projects entry.

### Findings Fixed in This PR

1. **[HIGH] `Export SED-ML` and `Export OMEX` fail 100% of the time on default `Auto` method (and ignore live Options method switches)**
   - **Repro:** Load any model on the default `Auto` method (or switch method in `Options` without re-running) -> click `Export` -> click `Export SED-ML` or `Export OMEX`.
   - **Observed:** Zero file downloaded; worker fails with `[EXPORT_ERROR] (interchange) Unsupported SED-ML simulation method: default`, while UI shows a generic error with no recovery hint.
   - **Fix:** Added `normalizeSedMLMethod(method, model)` in `services/exportSedML.ts` (shared with `services/exportOMEX.ts` and `App.tsx`) using `resolveAutoMethod` to resolve `'default'` -> `'ode' | 'ssa' | 'nf'` and map `'nfsim'` -> `'nf'`, wired live method changes from `SimulationControls` -> `EditorPanel` -> `App.tsx`, and surfaced actionable errors when unsupported methods (`PLA`/`PSA`) are selected.
2. **[HIGH] Clearing the editor -> `Parse` leaves `▶ Run` enabled with misleading warning -> `Run` fails with internal developer jargon**
   - **Repro:** Clear the editor (empty or whitespace-only) -> click `Parse` -> click `▶ Run`.
   - **Observed:** `Parse` reports `"Model parsed with validation issues. Review the warnings panel."` and leaves `▶ Run` enabled; clicking `▶ Run` throws `"Simulation requires original BNGL source for BNG3 WASM execution; legacy TS simulation fallback has been removed."`.
   - **Fix:** Guarded empty/whitespace source upfront in `App.tsx` (`handleParse` and `handleSimulate`) to clear `model` (disabling `▶ Run`) and display `"Editor is empty. Enter a BNGL model or click Models to load an example."`.
3. **[HIGH] Invalid `T End` (`<= 0`, blank) and `Steps` (`< 1`, non-integer, blank) silently fall back with a misleading green `"Simulation completed"` toast**
   - **Repro:** Open `Options`, enter `T End = -10` and `Steps = 0`, close popover, click `▶ Run`.
   - **Observed:** No validation message; silently falls back while leaving `-10` and `0` in the fields and flashing `"Simulation (ode) completed"`.
   - **Fix:** Added `validateSimulationControlOptions` in `components/SimulationControls.tsx` with `min`/`step`/`aria-invalid`, inline `role="alert"` messages, a red indicator on the `Options` button when invalid, and reopening the Options popover instead of running when the user clicks `▶ Run` with invalid inputs.
4. **[MEDIUM] Model Gallery primary search returns 18–19 unrelated models for gibberish queries (`"zzzzznotamodel"`)**
   - **Repro:** Click `Models` -> type `"zzzzznotamodel"` in the primary search box.
   - **Observed:** Displays `"Found 19 semantically similar models"` (`Wacky Zombie Infection`, `Wacky Alchemy Stone`, etc.) with no cosine similarity floor and hides the keyword filter.
   - **Fix:** Added `MIN_SEMANTIC_SIMILARITY_SCORE = 0.35` (empirically separating real biological queries `>= 0.47` from gibberish `<= 0.31`) in `components/ExampleGalleryModal.tsx`, added `onQueryChange` to `components/SemanticSearchInput.tsx`, added keyword fallback when semantic hits fall below threshold, rendered `"No models match \"<query>\""` with a working `"Clear & browse categories"` reset, and cleaned up two `react-hooks/set-state-in-effect` lint errors in both components.

### Remaining Non-Blocking / Upstream Observations

- **[LOW / Upstream RuleHub]** First card in `Published Models` (`Mitra 2019` / `Fcerig (fceri gamma2)`) contains PyBioNetFit placeholder parameters (`kp1__FREE`) that fail parsing; out of scope because RuleHub models are not modified here.
- **[LOW / Upstream BNG3 WASM]** Upstream BNG3 WASM logs ANTLR stderr (`line 1:0 mismatched input '<EOF>'`) to `console.error` during routine parsing/simulation; `0` uncaught `pageerror`s occurred.

---

## 2026-12-20 — Exploratory Live-Site Audit & Fixes

- **Target:** `https://ruleworld.github.io/bngplayground/` (BNG3 `0995e171`), viewport `1280x800` (Explorer closed and open, verified `0px` horizontal overflow, `0` clipped buttons, `0` overlapping controls).
- **Open PRs checked for deduplication:** `#1190` (`perf-ux/daily-opt-2026-12-20`), `#1191` (`fix/daily-redteam-2026-12-20`).
- **Random models & stress inputs tested (seeded `2026-12-20-84c790f5` / `2026-12-20-7488a7ff` / `2026-12-20-p4-88581176`):**
  - Default `AB` (ODE, plus careless empty/broken-rule/unparsed edits, negative/zero Options inputs, rapid parameter slider drags, full export matrix)
  - `NFsim Hybrid Particle Field` (Feature Demos & NFsim)
  - `ABp Approx` (Tutorials)
  - `E2f Rb Cell Cycle Switch` (Cell Cycle)
  - `Faeder 2003` (Published Models — 19 rules; Full Result Export ZIP inspected cleanly)
  - Custom two-stage equilibration + stimulation model (`suffix=>"equil"` + `suffix=>"stim"`, `continue=>1`; Full Result Export ZIP verified `observables_equil.gdat`, `observables_stim.gdat`, `species_equil.csv`, `species_stim.csv`, and `manifest.json`)
  - Designer Mode clueless plain-English input + `Code <-> Designer Mode` round-trip
- **Controls & tabs exercised:**
  - **Header:** Code / Designer Mode, Explorer toggle, inline rename (including blank rename guard), Share modal, BNGL Syntax Guide, About, Help & Resources, Theme toggle.
  - **Editor toolbar & exports:** Models gallery (categories + search), Load (`BioModels` import modal invalid-ID & Escape check), Export BNGL / SBML / SED-ML / OMEX / NET / ODE, Format, Parse, Run, Options popover, Parameter Sliders, Hide/Expand panel.
  - **Time Courses:** Legend toggle/isolate, All, Search filter (including no-match check), X/Y Linear/Log scale, Custom Expressions (invalid & valid), Reset View, Results Export Dialog (Current View ZIP + Full Result ZIP inspected with `jszip`).
  - **Network (all 5 subtabs):** Contact Map, Regulatory, Rules, Influence, Analysis.
  - **Analysis dropdown (all 18 tabs, pre- and post-simulation + interactive runs & model-switch stale-state checks):** Parameter Scan, Local Sensitivity, Global Sensitivity (Sobol), Parameter Estimation (VI), ABC-SMC, Profile Likelihood, Steady State, Bifurcation Analysis, Temporal Info Theory, Trajectory Explorer (5-trajectory ensemble + ZIP export verified), Flux Analysis, Rule Cartoons, What-If Compare, Verification, Model Explorer (`umap.html` iframe verified), Jupyter Export (`.ipynb` 20-cell JSON verified), Version History, PK/PD Framework.
  - **Workspace (OPFS):** Created Browser Project (`RoundTrip2026`), created `second.bngl`, customized Simulation Options (`T End = 77`, `Steps = 150`), exported project ZIP (`['second.bngl', 'AB.bngl']`), closed project, reopened from Recent Projects, verified both files and persisted Simulation Options.

### Findings Fixed in This PR

1. **[HIGH] Clicking `Designer Mode` silently overwrites Code Mode's BNGL source with the default `Lck/TCR` template and permanently wipes model name/ID to `Untitled.bngl`**
   - **Repro:** Load `AB` (or edit/rename any model in Code Mode) -> click `Designer Mode` in the header -> click `Code` without syncing anything.
   - **Observed:** `DesignerPanelContent` runs an unconditional mount `useEffect` that calls `onCodeChange(lastGeneratedCode)` with `DEFAULT_TEXT`, destroying the user's Code Mode BNGL, while `App.tsx`'s `handleViewModeChange` sets `loadedModelId(null)` and `loadedModelName(null)` and never restores them on return to `Code` (breaking header title, export filenames, share links, and version history keys).
   - **Fix:** Removed the automatic mount-time `onCodeChange` `useEffect` from `components/DesignerPanelContent.tsx` (explicit `Sync and Visualize` / INDRA actions still push generated code), and preserved/restored Code Mode's `{ name, id }` in `App.tsx` across `Code <-> Designer Mode` switches unless the user explicitly commits a Designer-generated model.
2. **[HIGH] Obsolete `window.confirm("⚠️ Large Model Detected ... 30-60 seconds")` gate blocks fast BNG3 models (<1s) and silently breaks `▶ Run` in sandboxed Share embeds**
   - **Repro:** Load `E2f Rb Cell Cycle Switch` (9 rules) or `Faeder 2003` (19 rules) -> click `▶ Run`.
   - **Observed:** Legacy pre-WASM heuristic (`seedCount * ruleCount^1.5 * molTypeCount > 150`) triggers a blocking browser `window.confirm` popup claiming a 30–60s freeze even though BNG3 WASM completes both models in `0.5s`–`0.9s`; in sandboxed `<iframe src="...">` Share embeds where `window.confirm` is suppressed (`false`), `▶ Run` becomes a silent dead click.
   - **Fix:** Removed the obsolete blocking `window.confirm` complexity gate in `App.tsx` so BNG3 WASM runs non-blockingly in the Web Worker with live progress and `Cancel`.
3. **[HIGH] `ProfileLikelihoodTab` accepts invalid/negative `Grid Resolution` and `Range Factor`, shows `[val/-5 to val*-5]`, reports bogus `✅ Analysis Complete` (`PRACTICALLY UNIDENTIFIABLE`), and references nonexistent `'Generate Synthetic Data'` button**
   - **Repro:** Open `Analysis -> Profile Likelihood`, enter `Grid Resolution = 0` and `Range Factor = -5`, click `Start Analysis` (or click `Clear` on Experimental Data and click `Start Analysis`).
   - **Observed:** Renders `Scan range: [val/-5 to val*-5]`, runs with `num_grid_points: 0`, and displays `✅ Analysis Complete` declaring all parameters `PRACTICALLY UNIDENTIFIABLE`; empty-data error tells beginners to click `'Generate Synthetic Data'` instead of `'Auto-Generate'`.
   - **Fix:** Added `validateProfileLikelihoodConfig` (`3 <= nGrid <= 200` integer, `1 < rangeFactor <= 1000` finite) with `min`/`max`/`aria-invalid` and inline `role="alert"` messages in `components/tabs/ProfileLikelihoodTab.tsx`, disabled both `Start Analysis` CTAs when invalid, suppressed nonsensical range previews, and updated the empty-data error to reference `'Auto-Generate'`.
4. **[HIGH] `ABCSMCTab` selects 0 priors on non-`AB` models and accepts invalid/empty `Particle Count`, `Populations`, or inverted prior bounds (`min >= max`), risking `NaN` worker inputs**
   - **Repro:** Load `LR` (parameters `L_tot`, `R_tot`, `kp1`, `km1`) -> open `Analysis -> ABC-SMC` -> 0 priors active and `Start Inference` disabled with no sidebar explanation; or on `AB`, enter `Particle Count = 0` / invert `ka` prior `min >= max`.
   - **Observed:** Parameter activation heuristic only matched `ka`/`kd`/`*0`; invalid numeric inputs coerced to `0`/`NaN` (`Math.max(10, NaN) === NaN`) and `Math.log` posterior marker broke when `spec.min <= 0`.
   - **Fix:** Added `buildInitialAbcPriors` (falling back to the first 2 model parameters when none match `ka`/`kd`/`*0`) and `validateAbcSmcConfig` (`10 <= nParticles <= 5000`, `1 <= nPopulations <= 50`, finite `min < max` per active prior) with inline `role="alert"` validation, visible disabled-reason guidance under `Start Inference`, and linear fallback for non-positive prior range indicators in `components/tabs/ABCSMCTab.tsx`.

### Live-Only Issues Already Fixed on `origin/main` (Not Re-Fixed)

- `Share` modal ignoring `Escape`, `Export SED-ML`/`Export OMEX` failing on default `Auto` method, and invalid `T End`/`Steps` silently running with green toast were observed on the live GitHub Pages deploy but verified already fixed on `origin/main` preview.
