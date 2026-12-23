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


## 2026-12-21 — Live Site Exploratory Audit (`https://ruleworld.github.io/bngplayground/`)

- **Base commit:** `origin/main` (`341cc5db`, no open `fix/live-audit-*` PRs; skipped items already covered by open PRs `#1197`, `#1198`, `#1199`, `#1200`).
- **Random seed:** `2026-12-21-87127c32cf31`
- **Random models tested from live Model Gallery (plus default `AB` and gallery `TLR4`/`LR` search hit):**
  1. `Feature Synthesis Degradation Ss` (*Feature Demos & NFsim* — ODE): parsed, simulated (`1.5s`), Time Courses (Y Log/Linear, legend toggle/isolate/All, search filter, Custom Expressions, Reset View, Current View ZIP with 201 rows verified via `jszip`), all 6 Editor exports (`BNGL`, `SBML`, `SED-ML`, `OMEX` 4-entry archive, `NET`, `ODE`), and all 5 Network subtabs (`Contact Map`, `Regulatory`, `Rules`, `Influence`, `Analysis`).
  2. `Ordyan 2020` / `CaMKII_holo` (*Published Models* — NFsim, `gml=>1000000, t_end=>600, n_steps=>100000`): loaded and parsed, then crashed Chromium tab (`Target crashed`) during simulation (logged for follow-up below).
  3. `Organelle Transport Struct` (*Tutorials* — ODE): parsed and simulated cleanly (`chartVisible: true`).
- **Controls & tabs exercised:**
  - **Header & layout:** `1280x800` and cramped `1024x720` with Explorer open (0 horizontal overflow, 0 clipped buttons), Code <-> Designer Mode round-trip (code & model title preserved), inline rename (blank guard + valid rename), Theme toggle, Share / About / Syntax Guide modals (`Escape` check), Hide Editor -> Split restore.
  - **Editor toolbar & careless inputs:** Blank editor (`Format`, `Parse`, `Run`), broken BNGL with unresolved parameter, Simulation Options popover (`T End = -5`, `Steps = 0` inline alerts), Parameter Sliders drag + Reset, BioModels invalid-ID check, all 6 Editor exports.
  - **All 18 Analysis dropdown tabs (pre- and post-simulation + bad-input hammering):** Parameter Scan, Local Sensitivity, Global Sensitivity (Sobol), Parameter Estimation (VI), ABC-SMC (Inference), Profile Likelihood, Steady State, Bifurcation Analysis, Temporal Info Theory (`Run SSA with Firing Log`), Trajectory Explorer (3-run ensemble + Export ZIP modal), Flux Analysis, Rule Cartoons, What-If Compare, Verification, Model Explorer (`umap.html` iframe), Jupyter Export (`.ipynb` 20-cell JSON verified), Version History (snapshot save), PK/PD Framework.
  - **Workspace (OPFS):** Opened Explorer, created Browser Project (`LiveAuditOPFS`), verified file/folder/archive/settings/close controls.

### Findings Fixed in This PR

1. **[HIGH] `SobolSensitivityTab` has no Cancel button and never aborts in-flight worker sweeps on tab switch or model switch, freezing subsequent simulations**
   - **Repro:** Open `Analysis -> Global Sensitivity (Sobol)`, start a sweep (`N = 1024` or on a large model), then try to cancel or switch to `Steady State` -> `Run to Steady State`.
   - **Observed:** `handleRun` created a local `AbortController` that was never stored in a ref or aborted on unmount/model change, and rendered no `Cancel` control. Switching tabs left heavy Sobol runs saturating the worker and locking subsequent actions behind a stuck `Simulation progress` overlay; inverted bounds also stayed clickable until submit.
   - **Fix:** Added `abortControllerRef`, `runGenerationRef`, `useEffect(..., [model])` cleanup on unmount/model switch, a live `Cancel` button while running, and inline parameter-bound validation disabling both `Start Analysis` CTAs in `components/tabs/SobolSensitivityTab.tsx`.
2. **[HIGH] `ResultsExportDialogBody` opens to an empty disabled `Current view` after running `Trajectory Explorer` (`<=3` runs / unselected run), and `TrajectoryExplorerTab` silently coerces invalid `Ensemble Size`, `T End`, and `Steps`**
   - **Repro:** Open `Analysis -> Trajectory Explorer`, enter `Ensemble Size = 0`, `T End = -5`, `Steps = 0` (button stays enabled with no alert); then run 3 trajectories and click `📥 Export` -> modal opens on `Current view` displaying `"No completed result is available for this scope yet. 0 items selected"` with `Export current view` disabled.
   - **Fix:** Updated `components/ResultsExportDialogBody.tsx` to default to `'full'` scope whenever `'current'` has 0 available artifacts and `'full'` has completed output (plus plain-English guidance if manually switching to an empty scope). Added `validateTrajectoryExplorerConfig` with raw string `Ensemble Size` state, `aria-invalid`, inline `role="alert"` feedback, and disabled `☄️ Run Ensemble` state in `components/tabs/TrajectoryExplorerTab.tsx`.
3. **[HIGH] `PKPDTab` accepts negative/zero `Dose`, invalid `Drug Name`, non-positive `Infusion Duration`, and inverted `Therapeutic Window`, silently overwriting the editor with `Dose -100` and reporting `"Simulation (ode) completed"`**
   - **Repro:** Open `Analysis -> PK/PD Framework`, set `Dose (mg) = -100`, click `Generate Model`.
   - **Observed:** Generated `Dose -100 # mg` into the live BNGL editor and auto-ran ODE simulation with negative concentrations; changing `Dose` also left the Dosing Schedule card displaying stale `100mg` amounts.
   - **Fix:** Added `validatePKPDConfig` in `components/tabs/PKPDTab.tsx` checking valid BNGL `Drug Name`, positive `Dose`, positive `Infusion Duration` (`iv_infusion`), and ordered non-negative `Therapeutic Window`, with inline `role="alert"` feedback, `aria-invalid`, disabled `Generate Model` when invalid, derived dosing event amounts synced to `Dose`, and guarded `<ReferenceArea>` + async NCA computation.
4. **[HIGH] `BifurcationTab` accepts inverted `Start Value >= End Value` and `Max Steps <= 0` / blank (`NaN`), passing invalid `param_min > param_max` and `num_steps: 0`/`NaN` to BNG3**
   - **Repro:** Open `Analysis -> Bifurcation Analysis`, set `Start Value = 50`, `End Value = 5`, `Max Steps = 0`.
   - **Observed:** `Run Continuation` stayed enabled with no inline validation; `maxSteps` was never validated and blank input coerced to `NaN` (`Array.from({ length: NaN })`).
   - **Fix:** Added `validateBifurcationConfig` (`Start Value < End Value`, integer `2 <= Max Steps <= 5000`) with raw string inputs, `aria-invalid`, inline `role="alert"` banner, and disabled `Run Continuation` button in `components/tabs/BifurcationTab.tsx`.

### Remaining Observations Logged for Follow-Up

- **[HIGH] `Ordyan 2020` (`CaMKII_holo`) NFsim action with `n_steps=>100000` crashed Chromium tab (`Target crashed`)** during live simulation (likely memory pressure from 100k output rows across many observables in WASM/worker serialization or chart rendering).
- **[MEDIUM] Gallery models containing file-backed BNG2 actions (e.g., `writemfile` on TLR4/Toggle, `writesbml`/`writexml`/`readfile`) fail in hosted WASM mode with cryptic error `[RESUME_ERROR] (simulation) HOST_FS_UNSUPPORTED: file-backed action 'writemfile' is disabled in hosted mode`** — needs plain-English beginner recovery guidance or hosted-mode handling.
- **[LOW] Model Gallery `Published Models` shows 6 cards all titled `"Mitra 2019"`** without differentiating variant subtitles in the card title, making them hard to distinguish at a glance.


---

## 2026-12-22 — Live Site Exploratory Audit (`https://ruleworld.github.io/bngplayground/`)

- **Base commit:** `origin/fix/live-audit-2026-12-21` (`6fb34fe9`, stacked on open PR `#1201`; deduplicated against open PRs `#1197`–`#1205`).
- **Random seed:** `2026-12-22-01b22788799d` (plus earlier crawl seed `2026-12-22-bb8a6aaf1fae`).
- **Random models tested from live Model Gallery (plus default `AB`, `LR`, and multi-stage `writeMfile()` stress model):**
  1. `P53 Mdm2 Oscillator` (*Cell Cycle*): loaded, parsed, simulated cleanly (`404ms`, chart rendered).
  2. `Complement Activation Cascade` (*Example Models*): loaded, parsed, simulated cleanly (`404ms`, chart rendered).
  3. `Feature Global Functions Scan` (*Feature Demos & NFsim*): loaded, parsed, simulated cleanly (`403ms`, chart rendered).
  4. Earlier crawl models also verified: `Viral Sensing Innate Immunity` (*Immunology*), `Compartment Organelle Exchange` (*Feature Demos & NFsim*), and `Cs Regex Nfa` (*Example Models*) — all simulated cleanly.
- **Controls & tabs exercised:**
  - **Header & layout:** `1280x800` and cramped `1024x720` with Explorer closed and open, Code <-> Designer Mode (with plain-English clueless input), inline rename (blank guard + valid rename `CluelessTestModel`), Share modal + live Share URL round-trip in a second page (`title="CluelessTestModel"`, 0 errors), Syntax Guide, About, Theme toggle, Hide/Show Editor.
  - **Editor toolbar & exports:** Models gallery (category switching + search), Load (`BioModels` invalid-ID check), all 6 Editor exports (`BNGL`, `SBML`, `SED-ML`, `OMEX` 4-entry archive, `NET`, `ODE`), Format, Parse, Run, Parameter Sliders (rapid drag + Reset).
  - **Time Courses:** X/Y Linear & Log scales, Reset View, Custom Expressions (`1 / 0 + ???`, `NonExistentVar + 5`, `A / 0`), Results Export Dialog (`Current View` ZIP + `Full Result` ZIP verified via `jszip`: `manifest.json`, `observables.gdat`, `species.csv`, `model.bngl`, `settings.json`).
  - **Network (all 5 subtabs):** Contact Map, Regulatory (`ARGraphViewer`), Rules, Influence (`InfluenceGraphViewer`), Analysis (`NetworkAnalysisTab`) — checked layout clipping with Explorer open at `1280x800` and `1024x720`.
  - **Analysis dropdown (all 18 tabs, bad-input hammering + model-switch checks):** Parameter Scan (1D & 2D), Local Sensitivity (`FIMTab`), Global Sensitivity (Sobol), Parameter Estimation (VI), ABC-SMC, Profile Likelihood, Steady State, Bifurcation Analysis, Temporal Info Theory (`Run SSA with Firing Log`), Trajectory Explorer, Flux Analysis, Rule Cartoons, What-If Compare, Verification, Model Explorer, Jupyter Export, Version History, PK/PD Framework.
  - **Workspace (OPFS):** Opened Explorer, created Browser Project (`AuditProjectDec22`), added file (`extra_model.bngl`), checked cramped layout and Explorer controls.

### Findings Fixed in This PR

1. **[HIGH] `ParameterEstimationTab` snaps cleared `Nominal`/`Min`/`Max` inputs to `0`, leaves `Run Estimation` enabled on invalid bounds/budget, references nonexistent `"Generate from Simulation"` button, and swallows `Auto-Generate` failures**
   - **Repro:** Open `Analysis -> Parameter Estimation (VI)` -> default textarea says `"Click Generate from Simulation"` while `Run Estimation` is disabled with no hint; clear `Min` (`pe-min-*`) -> snaps to `0` (`Max` blank -> `0`, inverting bounds); enter `Evaluation budget = -5` -> `Run Estimation` stays enabled with no inline `role="alert"`.
   - **Fix:** Added raw string bound drafts (`priorDrafts`) and exported `validateParameterEstimationConfig` in `components/tabs/ParameterEstimationTab.tsx` validating integer `50 <= Evaluation budget <= 5000`, finite `Min < Max` and `Min <= Nominal <= Max` per selected parameter, and PEtab preview errors, with `aria-invalid`, inline `role="alert"`, disabled-reason guidance below `Run Estimation`, corrected `"Auto-Generate"` placeholder copy, and visible error reporting if `Auto-Generate` fails.
2. **[HIGH] `ParameterScanTab` leaves `Run Scan` enabled with zero inline alerts on invalid `Scan points` (`<= 0`, `> 400`, 2D product `> 400`), non-positive/blank `t_end`, and invalid `Steps`**
   - **Repro:** Open `Analysis -> Parameter Scan`, enter `Scan points = 0`, `t_end = -5`, `Steps = ""` (or enable `Log scale` with `Start = 0`).
   - **Observed:** `Run Scan` remained enabled on invalid `Scan points`/`t_end`/`Steps` with zero `aria-invalid` or `role="alert"` feedback until clicking Run.
   - **Fix:** Added exported `validateParameterScanConfig` in `components/tabs/ParameterScanTab.tsx` (preserving intentional decreasing scan ranges `Start > End`), wired `aria-invalid` on range/step/horizon inputs, disabled `Run Scan` when invalid, rendered inline `role="alert"` messages directly beneath controls, and eliminated a cascading `setState`-in-`useEffect` on `selectedObservable`.
3. **[HIGH] Hosted-mode file-backed action error (`HOST_FS_UNSUPPORTED`) exposes raw engine jargon (`[RESUME_ERROR] (simulation) HOST_FS_UNSUPPORTED: file-backed action 'writemfile' is disabled in hosted mode`), and `ExpressionInputPanel` lacks `role="alert"` / `aria-invalid` / finite guard**
   - **Repro:** Run any model with a multi-stage action block containing `writeMfile()` -> status banner prints raw `[RESUME_ERROR] (simulation) HOST_FS_UNSUPPORTED: ...` with no recovery instructions; enter `A / 0` in Time Courses -> `Custom Expressions` -> error div lacks `role="alert"` and `aria-invalid`, and `evaluateExpression` checked only `isNaN` instead of `Number.isFinite`.
   - **Fix:** Added `formatSimulationErrorMessage` (`services/simulationErrorFormatter.ts`, wired in `App.tsx`) translating `HOST_FS_UNSUPPORTED` into plain English telling beginners to comment out/remove `'<action>(...)'` or use the toolbar Export menu; hardened `evaluateExpression` to `Number.isFinite` and added `role="alert"`, `aria-invalid`, and clear-on-edit in `components/ExpressionInputPanel.tsx`.
4. **[MEDIUM] `ARGraphViewer` & `InfluenceGraphViewer` toolbars clip layout buttons (`◎ Rings`, `⊢ Tree`, `○ Circle`) off-screen when Explorer is open, and `FIMTab` never aborts in-flight worker sweeps on unmount/model switch**
   - **Repro:** Open Explorer at `1280x800` or `1024x720` -> `Network -> Regulatory` or `Influence` -> `○ Circle` clips past `1280px` (`right: 1306px`) and `◎ Rings`, `⊢ Tree`, `○ Circle` clip past `1024px`. Open `Analysis -> Local Sensitivity`, click `Clear` -> hero CTA button remains enabled; start a run and switch tabs/models -> worker request is never aborted.
   - **Fix:** Added `flex-wrap` to both toolbar rows in `components/ARGraphViewer.tsx` (also moving render-time ref mutations into `useEffect`) and `components/InfluenceGraphViewer.tsx`. Refactored `components/tabs/FIMTab.tsx` to store `AbortController` in `abortControllerRef` + `runGenerationRef` with `useEffect(..., [model])` cleanup, disabled the hero CTA when 0 parameters are selected, and added a live `Cancel` button while computing.

### Remaining Observations Logged for Follow-Up

- **[HIGH] `Ordyan 2020` (`CaMKII_holo`) NFsim action with `n_steps=>100000`** remains tracked from 2026-12-21 for high-row-count memory pressure investigation.
- **[LOW] Model Gallery `Published Models` shows 6 cards all titled `"Mitra 2019"`** without differentiating variant subtitles in the card title (tracked from 2026-12-21).

---

## 2026-12-23 — Live Site Exploratory Audit (`https://ruleworld.github.io/bngplayground/`)

- **Base commit:** `origin/fix/live-audit-2026-12-22` (`0a6e9f2c`, stacked on open PR `#1206`; deduplicated against open PRs `#1197`–`#1209`).
- **Random seeds:** `2026-12-23-eaf10d1804aa` (Pass 1) / `2026-12-23-p2-12232026` (Pass 2) + Pass 3 deep interactive probes.
- **Random models tested from live Model Gallery (plus default `AB` and `LR`):**
  1. `Compartment Nested Transport` (*Feature Demos & NFsim* — compartmental ODE): loaded, parsed, simulated cleanly (`642ms`, chart rendered).
  2. `Competitive Enzyme Inhibition` (*Metabolism* — ODE): loaded, parsed, simulated cleanly (`641ms`, chart rendered).
  3. `CircadianOscillator` (*Tutorials* — SSA / oscillating): loaded, parsed, simulated cleanly (`620ms`, chart rendered), and probed under `Steady State`.
- **Controls & tabs exercised (`1280x800`, Explorer closed & open — `0px` horizontal overflow, `0` uncaught `pageerror`s):**
  - **Header & modals:** Code / Designer Mode, Explorer toggle, inline rename (blank guard), Share, BNGL Syntax Guide, About BNG Playground, Theme toggle, Hide Editor / Split restore.
  - **Editor toolbar & exports:** Models gallery (Example Gallery + BioModels Repository search/categories/keyword filter/card click), Load -> BioModels modal (invalid ID validation), Format, Parse, Run, Parameter Sliders, and all 6 Editor exports (`AB.bngl`, `AB.sbml`, `AB.sedml`, `AB.omex`, `AB.net`, `AB.ode`).
  - **Time Courses:** X/Y Linear & Log scale toggles, Search filter (including no-match check), Reset View, Results Export Dialog (`Current view` ZIP & `Full result` ZIP inspected via `jszip`: `manifest.json`, `observables.gdat`, `species.csv`, `current-view.csv`, `current-view.svg`, `settings.json`, `model.bngl`).
  - **Network (all 5 subtabs):** Contact Map (`Rule Overlay`, layout buttons), Regulatory, Rules Inspector, Influence, Network Analysis (`Molecule`/`Reaction`/`Regulatory`, metrics & layout buttons).
  - **Analysis dropdown (all 18 tabs):** Parameter Scan, Local Sensitivity, Global Sensitivity (Sobol), Parameter Estimation (VI), ABC-SMC, Profile Likelihood, Steady State (`Run to Steady State` + model switch), Bifurcation Analysis, Temporal Info Theory (`Run SSA with Firing Log` -> `Analyze Information Flow` — 769 firing events), Trajectory Explorer, Flux Analysis, Rule Cartoons, What-If Compare (`Compare` + model switch), Verification (`+ Add Constraint`, bad/blank values & negative tolerance), Model Explorer, Jupyter Export, Version History, PK/PD Framework.
  - **Designer Mode:** Empty input & nonsense text (`Local Grammar`) + `Code <-> Designer Mode` round-trip.
  - **Workspace (OPFS):** Created Browser Project (`RoundTripAudit23`), tested file filter, `Project archive actions -> Export project as ZIP` (inspected with `jszip`), `Close Project`, and reopen from Recent Projects.

### Findings Fixed in This PR

1. **[HIGH] `VerificationTab` leaves Tolerance editable (and failing) on strict inequalities, lacks inline `aria-invalid`/`role="alert"` validation on blank/invalid targets or negative tolerance, and disables `Run Verification` pre-simulation with zero explanation**
   - **Repro:** Open `Analysis -> Verification` before running a simulation -> click `+ Add Constraint` -> `Run Verification` is disabled with no hint. After simulating, leave default operator `<` -> Tolerance input stays enabled and entering `-50` fails `<` with `"Invalid tolerance"`; clearing `Value` or entering negative tolerance on `==` renders no `aria-invalid` or `role="alert"` and leaves `Run Verification` and `Export` active.
   - **Fix:** Added exported `operatorUsesTolerance` and `validateVerificationConstraint` in `components/tabs/VerificationTab.tsx`, disabled Tolerance for `<`/`<=`/`>`/`>=` (and skipped tolerance checks in `evaluateConstraint` for those operators), wired `aria-invalid` and an inline `role="alert"` summary banner, gated `Run Verification` and `Export` when inputs are invalid, and added plain-English pre-simulation guidance (`"Run a simulation first to verify constraints."`).
2. **[HIGH] `SteadyStateTab` presents regular short-horizon/SSA simulation endpoints as `"Final Concentrations"`, gives no settled vs. unsettled convergence status on oscillating models, and mislabels observables as `"species"`**
   - **Repro:** Run regular `AB` simulation (`t_end = 10`) or an oscillating model -> open `Analysis -> Steady State` -> immediately displays `"Final Concentrations — Last reported time point: t = 10"` and `"Showing 3 species, sorted by abundance"` with no indication that steady-state integration has not run or did not settle.
   - **Fix:** Added exported `assessSteadyStateConvergence` in `components/tabs/SteadyStateTab.tsx` distinguishing regular simulation endpoints (`"Latest Simulation Endpoint"` + amber prompt to click `"Run to Steady State"`), numerically settled steady-state runs (emerald confirmation), and unsettled/oscillating runs reaching `t_end` (amber warning), added an NFsim caveat banner when the model declares `method: 'nf'`, fixed `"observables"` wording and capitalized `'Time'`/non-finite filtering, and scaled bar-chart height to observable count.
3. **[MEDIUM] `ExampleGalleryModal` card clicks are dead clicks, duplicate `"Author Year"` cards (`Mitra 2019` × 12) lack distinguishing variant labels, keyword zero-match hides categories with no Clear button, and `BioModelsSearch` allows empty dead-click searches with no empty-results state**
   - **Repro:** Click `Models` -> `Published Models` shows 12+ identical `<h3>Mitra 2019</h3>` cards; clicking a card heading/body does nothing (only the `Load Model` button works); typing a non-matching keyword into `"Or filter by keyword..."` hides category tabs with no reset button; in `BioModels Repository`, `Search` is enabled while empty and 0-hit queries display nothing.
   - **Fix:** Made gallery cards clickable (`handleLoadExample`, preserving button `stopPropagation`), added exported `formatExampleVariantLabel` displaying a compact variant badge whenever multiple displayed cards share the same title (plus descriptive button `aria-label`s), added inline `✕` clear and `"Clear filter & browse categories"` reset for keyword search in `components/ExampleGalleryModal.tsx`, and disabled empty `Search` + added `role="alert"` errors and a `"No SBML models found"` status message in `components/BioModelsSearch.tsx`.
4. **[MEDIUM] `FileNavigator` retains stale file filters across Close/Reopen project switches, mislabels `.bngl`-filtered empty views as `"Empty folder"`, silently discards invalid filenames, and relies on blocking `window.confirm` for delete**
   - **Repro:** Open Explorer -> create Browser Project -> type `"nonexistent_filter"` in `Filter files…` -> `Close Project` -> reopen from Recent Projects -> project opens showing `"No matching files"` with the stale filter intact; toggle `.bngl` only on a folder with non-`.bngl` files -> displays `"Empty folder"`; submit `../bad.bngl` in New File -> no inline validation alert.
   - **Fix:** Reset `filterText`, `bnglOnly`, and transient inline create/rename/delete states whenever `snapshot.workspace?.id` changes in `components/workspace/FileNavigator.tsx`, added accurate `"No .bngl files in this view"` copy + `"Clear filters"` and inline `✕` clear controls, added exported `validateWorkspaceEntryName` with `aria-invalid` and inline `role="alert"` feedback, and replaced native `window.confirm` with an inline two-step delete confirmation bar.

### Remaining Non-Blocking Observations

- **[HIGH / Tracked]** `Ordyan 2020` (`CaMKII_holo`) NFsim `n_steps=>100000` memory-pressure crash remains tracked from 2026-12-21.
- **[LOW / Upstream BNG3 WASM]** Upstream BNG3 WASM still logs ANTLR `<EOF>` stderr to `console.error` during routine runs (`0` uncaught `pageerror`s).
