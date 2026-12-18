# Nightly Red-Team Bug-Hunting Ledger

This ledger tracks nightly adversarial bug-hunting and bug-fixing passes on `akutuva21/julesplayground`, rotating across hunting lanes so subsequent runs avoid duplicating work.

---

## 2026-12-18

- **Branch / Base**: `fix/daily-redteam-2026-12-18` (base: `main`, previous stacked PR: none)
- **Hunted Lanes**:
  1. **Lane 1 — WASM Solver & WebWorker Lifecycle** (`services/bnglWorker.ts`, `services/bnglService.ts`, `services/BnglWorkerPool.ts`, `services/workerHandlers/*`, `services/bng3Loader.ts`)
  2. **Lane 3 — Interactive Analysis Panels & UI State** (`components/tabs/ParameterScanTab.tsx`, `components/tabs/SobolSensitivityTab.tsx`, `components/tabs/FIMTab.tsx`, `components/tabs/ProfileLikelihoodTab.tsx`, `components/tabs/ABCSMCTab.tsx`)
- **Verified Fixes (4)**:
  1. **Species & compartment override routing in BNG3 WASM worker** (`services/workerHandlers/applyParameterOverrides.ts`, `services/bnglWorker.ts`, `services/workerHandlers/simulateHandler.ts`; regression test: `tests/services/bnglWorkerSpeciesOverrides.spec.ts`):
     - Direct seed-species overrides (e.g. from `ParameterScanTab` direct initial-amount scans) were forwarded into BNG3 `parameter_overrides`, causing finite ODE simulations to fail with `[SESSION_UPDATE_ERROR] Unknown parameter override` and NFsim simulations to silently ignore the species override.
     - Added `partitionModelOverrides` to route parameter, species, and compartment overrides to BNG3's `parameter_overrides`, `species_overrides`, and `compartment_overrides` respectively while keeping unrecognized keys in `parameter_overrides` so typos still fail loudly. Also deferred caching the persistent session ID until `__baseline__` snapshot setup succeeds.
  2. **Registered BNGL source propagation in `bnglService.generateNetwork()` and `BnglWorkerPool.simulate()`, plus symbolic `.net` seed evaluation** (`services/bnglService.ts`, `services/BnglWorkerPool.ts`, `services/bnglWorker.ts`; regression test: `tests/services/workerSourcePropagation.spec.ts`):
     - `bnglService.generateNetwork()` and `BnglWorkerPool.simulate()` omitted the registered BNGL source string when posting to `bnglWorker`, causing every call on parsed models to fail with `"requires original BNGL source for BNG3 WASM execution"`.
     - `parseGeneratedNetIntoModel` parsed `.net` seed concentrations with `Number()`, turning symbolic seed expressions (e.g. `1 A() A0`) into `0`; updated it to evaluate expressions against model parameters via `evaluateSimpleNetRate`.
  3. **`BnglWorkerPool.runParameterSweep()` abort deadlock & `cacheHandler` `cachedSources` LRU leak** (`services/BnglWorkerPool.ts`, `services/workerHandlers/cacheHandler.ts`; regression test: `tests/services/workerPoolAbortAndCache.spec.ts`):
     - `runParameterSweep()` did not check `signal?.aborted` before spawning workers and unconditionally awaited `releaseModelOnWorker` in `finally`, hanging indefinitely if workers were blocked inside synchronous WASM runs when aborted; aligned it with `runEnsemble()` to reject immediately when pre-aborted and replace aborted workers on cancellation.
     - `handleCacheModel` evicted `cachedModels` entries on LRU overflow without deleting the matching `cachedSources` entry.
  4. **Stale model-switch state across Sobol, FIM, Profile Likelihood, and ABC-SMC tabs** (`components/tabs/SobolSensitivityTab.tsx`, `components/tabs/FIMTab.tsx`, `components/tabs/ProfileLikelihoodTab.tsx`, `components/tabs/ABCSMCTab.tsx`; regression test: `tests/ui/AnalysisTabsModelSwitch.spec.tsx`):
     - All four tabs guarded parameter/prior initialization with `length === 0`, retaining the previous model's parameter names (and `SobolSensitivityTab`'s focus observable and `FIMTab`'s previous results) when switching models, causing BNG3 analysis failures on the newly loaded model.
     - Fixed zero/negative parameter default bounds in `SobolSensitivityTab` and `ABCSMCTab` so `min < max` always holds, and fixed `ProfileLikelihoodTab`'s `DEFAULT_DATA` header (`# time, A, B` -> `time, A, B`) which commented out its own CSV header row.
- **Probed Clean**:
  - `Bng3WorkerSessionManager` baseline parameter/concentration reset for parameter-driven seed species (`A() A0` overridden via `parameter_overrides: { A0: 250 }` properly updates `A_tot(0)` to `250`).
  - `ParameterEstimationTab` model-switch parameter/prior reset.
- **Verification**:
  - `npm run type-check`: PASS
  - `npx eslint` on all modified/added files: PASS (0 errors)
  - `npm run test:fast`: PASS (118 files, 1257 tests)
  - `npm run test:full:safe`: PASS (76 files, 808 tests)
  - `npm run build:quick` + `npm run build:verify`: PASS
  - Note: `npm run test:tool-init` could not launch headless Chromium because Playwright browser binary revision `1260` is not installed in the local cache (`~/Library/Caches/ms-playwright`).
