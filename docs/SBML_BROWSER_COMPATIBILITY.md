# SBML Browser Compatibility (BNG3 `bng3_interchange.wasm`)

Pinned BNG3 release commit: `4c0ff1fe9ca882ef3f7c8975ea4983dc65c131eb` (`bng3_version=3.0.0a1`, `abi_version=65536`, `emsdk=6.0.10`, `sundials=v7.6.0`, `antlr4=4.13.2`).

## Overview

Browser SBML import (`sbml_to_bngl`) and export (`bngl_to_export: sbml` / `sbml_multi` / `sedml` / `omex` / `ode` / `net`) execute inside `public/bng3/bng3_interchange.wasm` (`4,826,754 B`; `1,762,846 B` gzip) using the unified C++20 atomizer (`cpp/atomizer/` / `bng_atomizer`), without `libsbml.wasm`, `libsbmljs_stable`, or legacy TypeScript Atomizer fallbacks.

`sbml_to_bngl` exposes the native atomizer options in `services/bng3/HostContract.ts` and `services/bng3Loader.ts`:

- `atomize` (rule-based atomization)
- `allow_lossy` (`allowLossy` in JS/worker callers, defaults to `false` for fail-closed import)
- `bng2_dialect`, `use_id`, `annotation`, `t_end`, `n_steps`, `actions`, `replace_loc_params`, `source_name`

In accordance with BNG3 semantic integrity rules, unsupported SBML packages (such as `fbc`) and lossy constructs under `allowLossy=false` fail closed (`status: "unsupported"`, `Bng3UnsupportedSbmlError`, codes `UNSUPPORTED_SBML_PACKAGE` / `UNSUPPORTED_SBML_FEATURE`) with `native_route_hint: "bionetgen.from_sbml()"` instead of silently stripping packages or fabricating approximations.

## Legacy TS Atomizer vs. BNG3 Browser WASM Comparison

| Capability / Behavior | Legacy TS Atomizer (`libsbml.wasm`) | BNG3 Browser WASM (`bng3_interchange.wasm`) |
| --- | --- | --- |
| Core SBML & rule atomization | Best-effort JS regex/MathML lowering | Native C++20 `bng_atomizer` (`sbml_to_bngl`) |
| SBML Level 3 `comp` & `multi` | Often silently stripped or approximated | Supported (`comp` submodel flattening and `sbml-multi` import/export) |
| SBML `render`, linear `algebraicRule`, `delay()` / events | Dropped or unsupported | Preserves `@sbml-metadata` (`render`), converts linear `algebraicRule`, and imports `delay()` / events |
| Lossy constructs (`allowLossy=false` default) | Silent degradation or synthetic `rate=1` | Explicitly rejected (`UNSUPPORTED_SBML_FEATURE` / `Bng3UnsupportedSbmlError`) with `bionetgen.from_sbml()` hint |
| Unsupported packages (e.g. `fbc`) | Partial / silent strip | Explicitly rejected fail-closed (`UNSUPPORTED_SBML_PACKAGE`, `native_route_hint: "bionetgen.from_sbml()"`) |
| Export formats (`sbml`, `sbml_multi`, `sedml`, `omex`, `ode`, `net`) | Independent JS writers | Native C++ BNG3 interchange writers |
| Offline WASM footprint | `libsbml.wasm` (~15 MB+) + JS atomizer | `bng3_interchange.wasm` (`4,826,754 B`; gzip `1,762,846 B`) |

## Conversion (`bng3_interchange.wasm`) vs. ODE Execution (`bng3_finite.wasm`)

SBML compatibility has two distinct stages in the browser:

1. **SBML-to-BNGL Conversion (`bng3_interchange.wasm` `sbml_to_bngl`)**:
   - **Default (`allowLossy=false`)**: Imports non-lossy models including `comp` flattening, `multi`, linear `algebraicRule`, and `render` metadata; rejects lossy event/translation constructs (`UNSUPPORTED_SBML_FEATURE`, e.g., `BIOMD0000000956.xml`) and `fbc` (`UNSUPPORTED_SBML_PACKAGE`, `BIOMD0000001046.xml`) fail-closed with `native_route_hint: "bionetgen.from_sbml()"`.
   - **Permissive import (`allowLossy=true`) across the 25 vendored BioModels (`tests/fixtures/sbml/BIOMD*.xml`)**:
     - **24 / 25** convert cleanly to valid BNGL (`begin model ...`), including `BIOMD0000000081.xml` and `BIOMD0000000956.xml` (verified in `tests/bng3-adversarial.spec.ts` and `tests/playwright/bng3-precutover-e2e.spec.ts`).
     - **1 / 25** (`BIOMD0000001046.xml`) is still rejected fail-closed with `UNSUPPORTED_SBML_PACKAGE` (`fbc`).

2. **ODE Execution (`bng3_finite.wasm` `session_open` + `session_run_actions`)**:
   - **>= 19 / 24** of the converted BioModels execute ODE simulation cleanly end-to-end in `bng3_finite.wasm`.
   - Models whose converted BNGL emits `begin bng3_events` (such as `BIOMD0000000001.xml`) or unsupported DAE constructs are skipped or rejected at `bng3_finite.wasm` ODE execution, even though `bng3_interchange.wasm` converts them to BNGL.
   - **0 / 25** silent miscompilations or unguarded failures.
