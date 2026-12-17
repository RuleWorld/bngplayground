# `@bngplayground/mcp-server` Migration Guide (`v1` / BNG3 Cutover `PR-P5`)

## Summary

`@bngplayground/mcp-server` now executes simulations, network generation, validations, structural graph exports, and BNG3 analyses 100% offline in Node.js via pinned BNG3 WebAssembly modules (`packages/mcp-server/wasm/bng3_{finite,nf,interchange}.{mjs,wasm}`), with zero dependency on `@bngplayground/engine`, `antlr4ts`, `libsbmljs_stable`, Python, or a running HTTP server.

## Retired Legacy Tools (`UNSUPPORTED_LEGACY_TOOL`)

Calling these retired handlers returns `isError: true` with `code: "UNSUPPORTED_LEGACY_TOOL"` and replacement guidance. They are removed from both `stable` and `full` tool registry profiles:

| Retired Tool | Former Profile | Replacement / Migration Path |
| --- | --- | --- |
| `verify_model` | `stable` | Use `validate_model` for static/engine compatibility and `simulate` for trajectory checks |
| `qssa_reduction` | `stable` | Use `simulate` (`method: "ode"`, CVODE) or `diagnose_model` (BNG3 stiffness analysis) |
| `reduce_model` | `stable` | Use `fit_parameters`, `identifiability_analysis`, and `edit_model` |
| `search_structure` | `stable` | Use `edit_model` + `fit_parameters` / `bayesian_inference`, or `search_models` (RuleHub) |
| `multiscale_simulation` | `stable` | Retired; use `simulate` for compartmental ODE/SSA/NFsim models |
| `compose_model` | `full` | Write BNGL directly or use `edit_model` (supports `action: "add_statement"`) |
| `suggest_fix` | `full` | Use `diagnose_model` (`include_fix_suggestions: true`) or `validate_model` |
| `diagnose` | `full` | Use `diagnose_model` (`mode: "quick"`) |
| `analyze_residuals` | `full` | Use `diagnose_model` (`include_residuals: true`) |
| `assess_model_maturity` | `full` | Use `diagnose_model` (`include_maturity: true`) |
| `suggest_annotations` | `full` | Use `export_model` (`format: "annotations"`) |

## Retired Legacy ODE Solvers (`UNSUPPORTED_LEGACY_SOLVER`)

The following legacy TypeScript/WebGPU ODE solvers are explicitly rejected everywhere (`simulate`, `parameter_scan`, `compute_fim`, `sobol_sensitivity`, `perturbation_screen`, etc.) instead of silently aliasing to CVODE:

- `rosenbrock23` -> use `cvode` or `auto`
- `rk45` -> use `cvode`, `rk4`, or `auto`
- `webgpu_rk4` -> use `cvode`, `cvode_sparse`, `rk4`, `euler`, or `auto`

## Supported Tools (`stable`: 31, `full`: 34)

- **Stable (31)**: `parse_bngl`, `generate_network`, `simulate`, `parameter_scan`, `validate_model`, `get_contact_map`, `fit_parameters`, `import_petab`, `sobol_sensitivity`, `identifiability_analysis`, `bayesian_inference`, `optimal_experiment`, `compute_fim`, `edit_model`, `diagnose_model`, `explain_model`, `bifurcation_analysis`, `temporal_analysis`, `symbolic_steady_state`, `compare_models`, `check_hysteresis`, `check_phase_handoff`, `pkpd`, `perturbation_screen`, `dose_response`, `first_passage_time`, `lna_analysis`, `reaction_information_flow`, `export_model`, `query_pathway_commons`, `search_models`.
- **Full-only export aliases (+3)**: `export_omex`, `export_sbml`, `export_sedml` (prefer `export_model`).
