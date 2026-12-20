# Scientific correctness audit

The review traced measurements, parameter overrides, analysis options, worker responses, plots and downloads in the Playground. The initial checkout was `7b852d99`. The final comparison uses `2b48074a` with BNG3 WASM `0995e171`. The engine binaries are unchanged.

## Findings affecting numerical results

| Path | Counterexample or failure | Correction |
| --- | --- | --- |
| Profile likelihood | For 100 exp(−0.7(t−2)) at times 2, 2.013, 2.5 and 5, passing a nominal rate of 0.2 as the optimum gave baseline SSE above 1,000. | Fit with bounded Nelder–Mead first. Require convergence and agreement between the fitted and profiled costs. The same fixture recovers 0.7 and SSE below 0.00001. |
| Fit replay | A uniform replay starting at zero and nearest-row lookup disagreed with the objective on irregular and shifted grids. Specifying three steps alongside those four times returned 2, 3, 4 and 5. | Use a single ODE phase starting at the first measurement. Supply explicit sample times alone, or one step for two endpoints. Check the returned time grid and reject incomplete predictions. |
| Fit metrics | Clipping negative R² to zero hid bad fits. Constant measurements always scored one. A shared mean across different observables rewarded offsets. | Compute 1 − SSE / TSS with each series centered separately. Keep negative scores and report undefined for zero TSS. Measurements 2, 3, 2 versus predictions 1, 1, 1 give −8. |
| Solver controls | Three algorithm choices silently ran Nelder–Mead. The host ignored the differential evolution evaluation limit, prior widths, regularization and qualitative constraints. | Offer the two implemented optimizers. Allocate complete generations of 20 after the initial differential evolution population. Show actual evaluations and convergence. |
| CSV and PEtab | Short rows became zero observations. Duplicate names overwrote columns. Numeric prefixes were accepted. Zero bounds and nominal values became fallback values. Replicates and distinct conditions were averaged together. | Require finite decimal values, unique columns and ordered CSV times. Validate dense matched observations. Preserve zeros. Reject ambiguous pooling, unsupported transformations, inconsistent fixed parameters and condition overrides. |
| Overlay and residuals | Missing cells in different rows could shift error bars. Residuals assumed a uniform grid from zero, ignored later observables and filled absent measurements with zeros. | Attach errors by row. Interpolate on the simulation time column, use each observable's measured times, and reject missing or out-of-domain predictions. |
| Scan axes and endpoints | Six decimal places collapsed a 1e−10 rate sweep to zeros. Negative parameters defaulted to [0, 0]. A failed point could appear as a completed endpoint. | Preserve small bounds and exact endpoints. Bracket signed parameters, check integer counts before allocating, validate buffer sizes and reject incomplete results. |
| Worker state | After a slider value of 2, a cached sweep ending at 42 leaked 42 into a later analysis. Another source could inherit the override as well. | Keep transient scan points out of the retained override map. Scope implicit overrides to their source and replay the fit with its fixed overrides. |
| Sobol | A model-specific horizon was omitted, leaving the host default of 10. The log-uniform switch never changed the sampling distribution. Constant responses produced apparent zero sensitivities. | Send the model horizon, expose uniform sampling and flag variance at or below the pinned host cutoff of 1e−30 as unresolved. |

## Findings affecting interpretation and exported data

- Two parallel first-order decay rules depend on the sum of their rates. The packaged engine returns rank one and an empty zero-sensitivity list. The FIM tab previously inferred both rates were identifiable. It now distinguishes zero sensitivity from unresolved dependencies and withholds unsupported standard errors. Log sensitivities require positive nominal values.
- The profile host returns a summary for each parameter. The previous export repeated the baseline score at three invented grid points. The replacement exports one row per parameter and reserves bounded intervals for interior crossings. A flat scan alone cannot prove structural non-identifiability.
- The fit tab created identical lower and upper limits for an alleged Hessian interval and plotted one final score as a history. Sobol copied point estimates into both confidence bounds. ABC substituted prior midpoints for absent means and plotted signed uniform priors on a log axis. These paths now use the supplied statistics, validate responses and capture settings with the result.
- The separate TypeScript FIM helper doubled the one-degree critical value for two degrees of freedom at 95%, giving about 7.68 instead of 5.99146. It now shares the analysis math implementation, with an exact two-degree exponential quantile. The Jacobi helper normalizes by matrix scale and signals non-convergence. A matrix with all four entries equal to 1e−18 has eigenvalues 0 and 2e−18. These helper fixes do not change the C++ eigensolver.

## Reproduction and scope

Run the targeted checks from the repository root.

```sh
node scripts/run_full_tests.mjs tests/analysis/scientificInputs.spec.ts tests/analysis/workerMath.spec.ts tests/analysis/FIM.spec.ts tests/analysis/ParameterScan.spec.ts tests/ui/AnalysisTabsModelSwitch.spec.tsx tests/services/BnglServiceCache.spec.ts tests/utils/experimentalData.spec.ts
```

Fourteen input and helper cases failed before correction on the initial checkout. The decay and confounding examples call the bundled WASM. Component tests use controlled service replies to check mapping, invalid results and option dispatch. The Chromium smoke covers ODE, NFsim and unsupported SBML handling.

On the rebased tree with lockfile dependencies, the fast suite passed 1,021 tests and the full configuration passed 886. The configurations overlap. Type checking, suppression and Knip budgets, quick build, bundle verification and Chromium smoke passed. Full ESLint reported 183 errors both on the base and with the fixes. Comparing file, rule and first message line showed no added errors. The standalone Knip inventory still lists existing unused items.

This is a targeted Playground audit. The browser fitter handles direct observables, one condition, linear parameter scales and unweighted dense measurements. It initializes the model at the first supplied time. Profile thresholds assume independent unit-variance Gaussian residuals and a local optimum. The ABI omits per-grid optimizer convergence and individual profile scores. The audit does not establish global optimality, qualify all models or solvers, or independently validate the upstream ABC particle weights.
