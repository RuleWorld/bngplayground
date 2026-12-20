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
