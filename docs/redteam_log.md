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

---

## 2026-12-19

- **Branch / Base**: `fix/daily-redteam-2026-12-19` (base: `main`, previous stacked PR: none; deduplicated against open PRs `#1170` and `#1171`)
- **Hunted Lanes**:
  1. **Lane 2 — BNGL Parser, Serialization & SBML/Export Round-Trip** (`services/bngl/BNGLWriter.ts`, `services/historical/gdatParser.ts`, `services/exportSBML.ts`, `services/exportSedML.ts`, `services/exportOMEX.ts`, `services/exportNet.ts`, `services/exportODE.ts`, `src/utils/shareUrl.ts`)
  2. **Lane 5 — Visualization & Graph Components** (`services/visualization/dynamicContactMap.ts`, `services/visualization/arGraphBuilder.ts`, `services/visualization/arGraphExporter.ts`, `services/visualization/contactMapBuilder.ts`, `services/visualization/regulatoryGraphBuilder.ts`, `services/visualization/computeInfluence.ts`)
- **Verified Fixes (4)**:
  1. **Invalid BNGL rule modifiers and unsolicited `begin reactions` block in `writeBNGL`** (`services/bngl/BNGLWriter.ts`; regression test: `tests/services/bnglWriter.spec.ts`):
     - `writeBNGL` joined multiple rule modifiers with `', '` (`DeleteMolecules, MoveConnected`), emitted the non-BioNetGen keyword `exclude_intramolecular`, omitted `TotalRate`, and unconditionally emitted a `.net`-only `begin reactions` block with species-string syntax whenever `model.reactions` was populated (true for every `parseBNGL` output), causing parse/abort errors in both `BNG2.pl` and `BNG3 WASM`.
     - Updated `writeBNGL` to emit space-separated BioNetGen modifiers (`TotalRate`, `DeleteMolecules`, `MoveConnected`, `MatchOnce`), remove invalid `exclude_intramolecular`, and gate `begin reactions` behind an explicit `includeReactions` option (default `false`), matching `BNGModel.pm::writeBNGL`.
  2. **Header-row data corruption and comment-header hijacking in `parseGdat`** (`services/historical/gdatParser.ts`; regression test: `tests/services/gdatParser.spec.ts`):
     - Unprefixed CSV/TSV/GDAT files (e.g. `time, A, B\n0, 100, 0`) left `dataStartIndex` at `0`, parsing the header row itself as a phantom all-zero first data row and preserving untrimmed whitespace in comma/tab-delimited headers.
     - Leading metadata comments containing `"time"` as a substring (e.g. `# Generated at runtime`) matched `line.toLowerCase().includes('time')` and hijacked column headers; `looksNumeric` also accepted empty/sign-only tokens (`""`, `"-"`) and rejected explicit `+` signs (`+1.5e2`).
     - Fixed token-level `"time"` header matching, advanced `dataStartIndex` past unprefixed header rows, trimmed delimited header tokens, and tightened numeric token validation.
  3. **Dynamic Contact Map `bondOccupancy` and multi-site `stateFractions` normalization errors** (`services/visualization/dynamicContactMap.ts`; regression test: `tests/visualization/dynamicContactMap.test.ts`):
     - `bondOccupancy` divided only by `molTotalForBond` (which summed exclusively over bound species), reporting `1.0` (100% occupancy) for single-bond-type models even when 90–99% of molecules were unbound, and dropped bond multiplicity in multi-bond complexes.
     - `stateFractions` normalized by molecule-wide state totals (`mol`) instead of per-component totals (`mol.comp`), deflating occupancy by `1/k` for proteins with `k` stateful sites (e.g. 100% phosphorylated at two sites reported as `0.5` each).
     - Fixed `stateFractions` to normalize per `Mol.Comp` site and `bondOccupancy` to normalize against total bound + unbound endpoint site abundance (accounting for 2× site usage on homotypic homodimer bonds and multi-bond multiplicity).
  4. **BNG2 Atom-Rule Graph positional component matching, `!+` wildcard misclassification, and bond multiplicity** (`services/visualization/arGraphBuilder.ts`; regression test: `tests/arGraphBuilder.spec.ts`):
     - `extractAtomicPatternsBNG2` paired reactant/product components by array index (`pMol.comps[cIdx]`) instead of component name, silently dropping `ChangeState` edges or corrupting state atoms whenever component order differed between reactants and products.
     - Bound wildcards (`!+`) were ignored in `flattenMols` and misclassified as free component context (`A(b)`), and set-based `rBondKeys`/`pBondKeys` missed `AddBond`/`DeleteBond` whenever another bond of the same type already existed in the rule.
     - Matched components by name (preserving order for duplicate site names), emitted `!+` wildcard atoms into context so `resolveWildcards` expands them to matching concrete bonds (while suppressing `!?`), and compared bond multiplicities for `AddBond`/`DeleteBond`.
- **Probed Clean**:
  - `src/utils/shareUrl.ts` (`tests/shareUrl.spec.ts`, `tests/urlStateCodec.spec.ts` — 27/27 tests passing).
  - `services/exportSBML.ts`, `services/exportSedML.ts`, `services/exportOMEX.ts`, `services/exportNet.ts` BNG3 interchange round-trips (`tests/serialization-sbml-bngl.spec.ts` — 4/4 tests passing).
- **Verification**:
  - `npm run type-check`: PASS (0 errors)
  - `npx eslint` on all 8 modified/added files: PASS (0 errors)
  - `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS
  - `npm run test:fast`: PASS (99/99 files, 947/947 tests)
  - `npm run test:full:safe`: PASS (78/78 files, 841/841 tests)
  - `npm run build:quick` + `npm run build:verify`: PASS (54 dist JS chunks, 7 BNG3 WASM artifacts, 0 legacy WASMs)
  - Independent `BNG2.pl` oracle check on `writeBNGL` output: PASS (parsed & generated network with 0 errors)

---

## 2026-12-20

- **Branch / Base**: `fix/daily-redteam-2026-12-20` (base: `main`, previous stacked PR: none)
- **Hunted Lanes**:
  1. **Lane 4 — Tool-Init Contracts & Static Model Validation** (`scripts/tool_init_safety_check.mjs`, `services/bngl/UnreachableRules.ts`, `services/bnglLinter.ts`, `services/modelValidation.ts`, `services/analysis/pkpd/PKTemplates.ts`)
  2. **Lane 3 — Interactive Analysis Panels & Behavioral Verification** (`components/tabs/VerificationTab.tsx`, `components/tabs/BifurcationTab.tsx`, `services/analysis/bpsl.ts`)
- **Verified Fixes (4)**:
  1. **Bidirectional rule reachability false positives, duplicate-name masking, and multi-pattern observable linting** (`services/bngl/UnreachableRules.ts`, `services/bnglLinter.ts`; regression tests: `tests/services/unreachableRules.spec.ts`, `tests/bnglLinter.spec.ts`):
     - Both `findUnreachableRules` (used by `validateBNGLModel`) and `lintBNGL`'s `checkReachability` ignored the reverse direction of bidirectional (`<->`) rules, falsely flagging reversible rules and all downstream rules as unreachable whenever only product molecules were seeded. `UnreachableRules.ts` also keyed reachability by `rule.name` instead of rule index, allowing a reachable rule to mask an unreachable rule with the same name.
     - `bnglLinter.ts`'s `parsePattern` and `collectCompartments` failed to split whitespace/comma-separated multi-pattern observables (e.g. `Molecules Both @c1:A(x~u) @c2:B(badComp)`), silently dropping all patterns after the first and skipping secondary `@comp:` prefix compartments.
     - Propagated reachability across active reverse directions of bidirectional rules (skipping explicit zero reverse rates), indexed reachability per rule, filtered sink tokens consistently, and split top-level observable patterns and compartment annotations.
  2. **Broken `Initial(X)` cross-observable lookup, `NaN` tolerance breakage, loose value parsing, and duplicate constraint IDs in `VerificationTab`** (`components/tabs/VerificationTab.tsx`; regression test: `tests/ui/VerificationTab.spec.tsx`):
     - `Initial(X)` checked only `constraint.value.startsWith('Initial(')` and always compared against the constraint row's own `values[0]` instead of looking up observable `X`, silently ignoring the referenced observable (and accepting unknown observable names).
     - Clearing the Tolerance input stored `NaN` via `parseFloat('')`, bypassing `?? 0.01` and causing every `==` and `constant` constraint to fail unconditionally; `constant` also still validated the disabled Value field, `parseFloat` accepted trailing garbage (`"200abc"`), and `Date.now()` IDs collided on rapid additions.
     - Parsed `Initial(<obs>)` strictly against `results.headers` and `results.data[0][obs]`, skipped Value parsing for `constant`, handled cleared/invalid tolerance cleanly, enforced strict finite numeric parsing, and added a monotonic ID counter.
  3. **Species/observable Y-axis mismatch, unaborted Cancel button, and model-switch race in `BifurcationTab`** (`components/tabs/BifurcationTab.tsx`; regression test: `tests/ui/BifurcationTab.spec.tsx`):
     - The Y-axis selector listed seed species patterns (`model.species`) instead of `model.observables`, whereas `bnglService.parameterScan` returns values keyed by `observableNames`; `scanRes.observableNames.includes(selectedSpecies1)` therefore failed on nearly all models, silently plotting `observableNames[0]` under the user-selected species label.
     - Clicking Cancel invoked `onCancelSimulation` without aborting `BifurcationTab`'s own `bnglService.analyze`/`parameterScan` worker calls, and switching models mid-run allowed stale responses to overwrite the new model's state.
     - Populated the Y-axis selector from `model.observables` (falling back to `model.species`), stored the plotted `observableName` on continuation results, wired an `AbortController` + run-generation guard for Cancel/model-switch/unmount, and validated finite distinct parameter bounds.
  4. **Silent `satisfied: true` on malformed/missing BPSL arguments, inline `#` comment corruption, off-by-one window bounds, and empty-trajectory crashes** (`services/analysis/bpsl.ts`; regression test: `tests/services/bpsl.spec.ts`):
     - Missing or non-numeric BPSL arguments parsed to `NaN` (including omitted optional arguments on `oscillates`/`overshoot` that defeated `?? 2` / `?? 1.2` defaults), causing `<`/`>` comparisons with `NaN` to return `false` and silently report `satisfied: true` with `0` penalty.
     - Inline `#` comments were tokenized as numeric arguments, `steady_state` and `monotone_*` included intervals straddling outside the requested time window (`time[i - 1] < tStart`), `ratio` fabricated `1e6` on zero denominator, and empty trajectories threw `TypeError` in `final_value`.
     - Stripped inline `#` comments, preserved omitted optional args for defaults, validated required finite arguments and bounds, fixed interval boundary checks, reported zero-denominator ratios as unsatisfied with finite penalty, and guarded empty trajectories cleanly.
- **Probed Clean**:
  - `npm run test:tool-init` live browser BNG3 runtime safety check (`ode`, `ssa`, `nf` all initialized and ran with 0 runtime errors).
  - `services/analysis/pkpd/PKTemplates.ts`: all 7 generated PK templates (`one_compartment_iv`, `one_compartment_oral`, `two_compartment_iv`, `two_compartment_oral`, `three_compartment`, `tmdd`, `pbpk_minimal`) passed independent `BNG2.pl` oracle parse + network generation with 0 errors.
- **Verification**:
  - `npm run type-check`: PASS (0 errors)
  - `npx eslint` on all 10 modified/added files: PASS (0 errors)
  - `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS
  - `npm run test:fast`: PASS (108/108 files, 1000/1000 tests)
  - `npm run build:quick` + `npm run build:verify`: PASS (58 dist JS chunks, 7 BNG3 WASM artifacts, 0 legacy WASMs)
  - `npm run test:tool-init`: PASS (`ode`, `ssa`, `nf` OK, 0 runtime console errors)

---

## 2026-12-21

Branch `fix/daily-redteam-2026-12-21` targets `main` at `341cc5db`. No preceding open red-team PR. Lane 1 covered WebWorker model selection, cancellation, and recovery.

### Reproductions and fixes

1. An explicit slider solve for model B left its overrides attributed to source A, including after a worker restart. The service now retains the explicit model and source together with its overrides. See `tests/services/BnglServiceCache.spec.ts`.
2. After simulating a model seeded with 100 and parsing a new one seeded with 37, the real worker returned 100 for both the expanded network and the initial observable. The service now checks the active model and revision through `prepareModel` before using the cached transfer. Native BNG3 gave 37 initially and 30.29303653 at t = 1 with k = 0.2. BNG2 generated A() with A0 = 37. See `tests/services/workerSourcePropagation.spec.ts` and `tests/services/BnglServiceCache.spec.ts`.
3. Aborting a sweep discarded another pending simulation on the same worker. Replacement now rejects all outstanding requests before dropping the worker, preserving the original failure reason where available.
4. Both sweeps and ensembles hung when aborted while waiting for `cache_model` or `release_model`. Both operations now propagate cancellation through preparation and cleanup. The blocked-worker tests in `tests/services/workerPoolAbortAndCache.spec.ts` check cancellation, concurrent settlement and successful reuse of the pool.

### Verification

- Type-check, fast suite (1,048 tests), full safe suite (899 tests), quick build, dist verification, Chromium WASM smoke and tool initialization (ODE, SSA, NF) passed.
- Changed-file ESLint reported zero errors. Full lint reported 179 errors and 541 warnings on both base and candidate. The raw Knip report lists unused items. The dead-code and suppression ratchets passed.
- [CI run 50766233153](https://github.com/akutuva21/julesplayground/actions/runs/50766233153) stalled before the summary twice after 111 green file results. [An earlier run](https://github.com/akutuva21/julesplayground/actions/runs/50749970626) showed the same fork-pool stall. Switched the fast suite to isolated threads. A verbose Node 22 run matched all 111 filenames and per-file test counts from both attempts and exited cleanly. The full suite retains its separate configuration.

---

## 2026-12-22

- **Branch / Base**: `fix/daily-redteam-2026-12-22` (base: `fix/daily-redteam-2026-12-21`, previous stacked PR: `#1200`; deduplicated against open PRs `#1197`–`#1204`)
- **Hunted Lanes**:
  1. **Lane 2 — BNGL Parser, Serialization & SBML/Export Round-Trip** (`services/parseBNGL.ts`, `src/utils/jupyterExport.ts`, `services/bngl/actionParser.ts`, `services/exportODE.ts`, `services/exportSedML.ts`, `services/bngl/petabImport.ts`)
  2. **Lane 5 — Visualization & Graph Components** (`services/visualization/speciesGraphUtils.ts`, `services/visualization/contactMapBuilder.ts`, `services/visualization/regulatoryInsights.ts`, `services/visualization/buildRuleOverlays.ts`, `services/visualization/computeInfluence.ts`, `services/visualization/arGraphExporter.ts`)
- **Verified Fixes (4)**:
  1. **Compartment prefix hijacking and null-synthesis misparsing in `parseBNGL`** (`services/parseBNGL.ts`; regression test: `tests/parser/ruleLabelCompartment.spec.ts`):
     - `labelMatch` matched `^([^:]+):\s*(.*)$`, causing unlabeled compartment-prefixed rules like `@EC:L(r) + @PM:R(l) -> ...` to lose `@EC:` as `ruleName: "@EC"` and rules with a product-side compartment prefix like `0 -> @EC:L(r) 1` or `L(r) -> @EC:L(r) 0.5` to be dropped entirely (`no arrow found`). Leading null synthesis `0 -> A() 1` was also stripped as `ruleName: "0"`.
     - Aligned colon-label and numeric-index matching with `BNG2.pl`'s `RxnRule.pm` so compartment prefixes (`@COMP:`) and null-species tokens (`0 ->`, `0 +`) are preserved while valid rule labels and numeric rule indices remain supported.
  2. **Unescaped Python string literals and trailing quotes in Jupyter notebook export** (`src/utils/jupyterExport.ts`; regression test: `tests/jupyterExport.spec.ts`):
     - `escapeTripleQuoted` did not escape a trailing `"`, producing `""""` (`SyntaxError`) when exported BNGL ended with a double quote; `modelName` was interpolated raw into `model_name = "..."` and `plt.title(f'Session Results: ...')`, causing Python `SyntaxError`/`NameError` when names contained quotes, braces, backslashes, or newlines.
     - Escaped trailing quotes in triple-quoted strings and added Python double-quoted and single-quoted f-string escaping while preserving byte-identical output for standard alphanumeric model names.
  3. **Multi-pattern observable / null-token crashes in `parseSpeciesGraphs` and dropped `ruleIds` on reversed bond order in `buildContactMap`** (`services/visualization/speciesGraphUtils.ts`, `services/visualization/contactMapBuilder.ts`; regression test: `tests/visualization/contactMapAndInsights.spec.ts`):
     - `parseSpeciesGraphs` split only on top-level commas and did not filter null-species `'0'` tokens, crashing `buildRegulatoryInsights` on multi-pattern observables (e.g., `A(y~p) B(y~p)`) and crashing both `buildRegulatoryInsights` and `buildContactMap` on synthesis/degradation rules containing `'0'`.
     - `buildContactMap` keyed `edgeMap` directionally (`A_b->>B_a` vs `B_a->>A_b`), causing the deduplication pass to silently drop the second rule's `ruleIds` and `ruleLabels` whenever two rules wrote the same bond in opposite molecule order.
     - Updated `parseSpeciesGraphs` to split on top-level commas or whitespace and skip `'0'`, and canonicalized undirected bond keys in `buildContactMap` (using unambiguous `::` internal IDs and sanitized molecule names for component state keys).
  4. **Missing state-change inhibition and inverted activation sign in `computeInfluenceGraph`** (`services/visualization/ruleOverlay.ts`, `services/visualization/buildRuleOverlays.ts`, `services/visualization/computeInfluence.ts`; regression test: `tests/visualization/computeInfluence.test.ts`):
     - `RuleOverlay.center` discarded `fromState -> toState` directionality from `detectStateChanges`, and `computeInfluenceGraph` unconditionally emitted `activation` (with zero inhibition) whenever a rule modified a site tested by another rule—falsely reporting activation when a source rule destroyed a target's required state (e.g., `A(y~u) -> A(y~p)` inhibiting `A(y~u) + B(a) -> ...`).
     - Preserved directed `stateTransitions` on `RuleOverlay.center` (reversed in `reverseCenter`) and classified produced states matching `context.testedStates` as definite activation (`1`) and consumed states matching `context.testedStates` as definite inhibition (`1`).
- **Verification**:
  - `npm run type-check`: PASS (0 errors)
  - Changed-file `npx eslint`: PASS (0 errors)
  - `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS
  - `npm run test:fast`: PASS (113/113 files, 1,055/1,055 tests)
  - `npm run test:full:safe`: PASS (86/86 files, 905/905 tests)
  - `npm run build:quick` + `npm run build:verify`: PASS (80 dist JS chunks, 7 BNG3 WASM artifacts, 0 legacy)
  - Python `ast.parse` verification on generated `.ipynb` with quotes/braces/backslashes/newlines: PASS (10/10 code cells)

---

## 2026-12-23

- **Branch / Base**: `fix/daily-redteam-2026-12-23` (base: `fix/daily-redteam-2026-12-22`, previous stacked PR: `#1205`; deduplicated against open PRs `#1197`–`#1208`)
- **Hunted Lanes**:
  1. **Lane 3 — Interactive Analysis Panels & UI State** (`components/tabs/ABCSMCTab.tsx`, `components/tabs/ProfileLikelihoodTab.tsx`, `components/tabs/TemporalAnalysisTab.tsx`, `components/tabs/SteadyStateTab.tsx`)
  2. **Lane 4 — Analysis Services, Optimizers & Tool-Init Contracts** (`services/analysis/optimization/differentialEvolution.ts`, `services/analysis/optimization/nelderMead.ts`, `services/analysis/inference/ABCSMC.ts`, `services/analysis/inference/posteriorAnalysis.ts`, `services/analysis/paramFitter.ts`, `scripts/tool_init_safety_check.mjs`)
- **Verified Fixes (4)**:
  1. **Unevaluated zero-fitness corruption on abort in `differentialEvolution` and `nelderMead`** (`services/analysis/optimization/differentialEvolution.ts`, `services/analysis/optimization/nelderMead.ts`; regression test: `tests/services/optimizerAbortState.spec.ts`):
     - Both optimizers allocated `Float64Array` fitness arrays zero-filled (`0`) and did not guard unevaluated entries when `AbortSignal` fired mid-batch or mid-simplex. Aborting `differentialEvolution` mid-generation left unevaluated `trialFitness` slots at `0`, causing selection to overwrite valid members with unevaluated random trials and return `value: 0`; aborting `nelderMead` during initial simplex construction similarly returned an unevaluated `0` vertex, and `shrink()` ignored `signal?.aborted`.
     - Initialized `fitness`, `trialFitness`, and `fVal` with `Infinity`, added post-batch abort checks in `differentialEvolution`, and propagated `signal` into `nelderMead`'s `shrink()` loop.
  2. **ABC-SMC importance-weight underflow `NaN`, exact-fit rejection, proposal-kernel mismatch, and degenerate `kde()`/`mode`** (`services/analysis/inference/ABCSMC.ts`, `services/analysis/inference/posteriorAnalysis.ts`; regression test: `tests/services/abcSmcNumericalStability.spec.ts`):
     - `abcSMC` computed `Math.exp(logWeight)` directly before normalization (underflowing to `0 / 0 = NaN` when regularized high-dimensional kernels yielded large `logKernelSum`), rejected exact zero-distance fits via `dist >= epsilon` when `epsilon === 0`, perturbed particles with unregularized `cov` instead of the regularized Cholesky factor `L`, and computed out-of-range `mode = minVal + 0.5` when all particles were identical. `kde()` divided by `0` when all samples were identical (`actualH === 0`) or `nPoints === 1`.
     - Normalized particle weights in log-space using `maxLogWeight` shift, changed acceptance to `dist <= epsilon`, passed `L` directly into `perturbParticle`, returned `minVal` as `mode` for constant samples, and added a positive bandwidth floor and `nPoints === 1` guard in `kde()`.
  3. **Sparse/unsorted experimental data and out-of-bounds log-encoding in `fitParameters`** (`services/analysis/paramFitter.ts`; regression test: `tests/services/paramFitterEdgeCases.spec.ts`):
     - `fitParameters` inspected only `experimentalData[0].values` for observable names (silently dropping later-appearing observables in sparse tables), coerced missing per-timepoint values to `0` (`?? 0`) in SSE/`totalPoints`, computed `tEnd` from the last array entry without sorting by time, passed `n_steps = 0` for single-timepoint endpoint data, and passed unclamped `b.initial <= 0` into `Math.log` when `b.min > 0` (`-Infinity`/`NaN`).
     - Sorted a copy of `experimentalData` by ascending `time`, collected observables across all rows, skipped `undefined` observations in SSE/`ssTot`/`totalPoints`, enforced `nSteps >= 1`, and clamped `b.initial` into `[b.min, b.max]` before log-space encoding.
  4. **Unabortable worker analyses, missing Cancel buttons, and stale-run overwrites in `ABCSMCTab`, `ProfileLikelihoodTab`, and `TemporalAnalysisTab`** (`components/tabs/ABCSMCTab.tsx`, `components/tabs/ProfileLikelihoodTab.tsx`, `components/tabs/TemporalAnalysisTab.tsx`; regression test: `tests/ui/AnalysisTabsAbortLifecycle.spec.tsx`):
     - All three tabs lacked ref-tracked `AbortController` + run-generation guards and Cancel buttons for their async worker analysis calls, allowing model/results switches or unmounts to leave worker analyses running unaborted and overwrite the new view's state on late completion.
     - Added ref-tracked `AbortController` + `runGenerationRef` lifecycle cleanup on model/results change and unmount, guarded all post-await state updates, and wired live `Cancel` controls while running.
- **Probed Clean**:
  - `npm run test:tool-init` live browser BNG3 runtime safety check (`ode`, `ssa`, `nf` all initialized cleanly with 0 runtime errors).
  - `services/analysis/AnalyzeResiduals.ts` and `services/analysis/fitDiagnostics.ts`.
- **Verification**:
  - `npm run type-check`: PASS (0 errors)
  - Changed-file `npx eslint`: PASS (0 errors)
  - `npm run check:dead-code` & `node scripts/check-suppression-budget.mjs`: PASS
  - `npm run test:fast`: PASS (117/117 files, 1,069/1,069 tests)
  - `npx vitest run --config vitest.full.config.ts tests/bng3-analysis-interchange-parity.spec.ts tests/ssa-correctness.spec.ts`: PASS (2/2 files, 11/11 tests)
  - `npm run build:quick` + `npm run build:verify`: PASS
  - `npm run test:tool-init`: PASS (`ode`, `ssa`, `nf` OK)
