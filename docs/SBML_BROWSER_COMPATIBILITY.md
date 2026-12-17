# SBML Browser Compatibility (BNG3 `bng3_interchange.wasm`)

Pinned BNG3 release commit: `c4fe50860e4deff3cd42c031ff6391ba3a953872` (`abi_version=65536`, `emsdk=4.0.4`).

## Overview

Browser SBML import (`sbml_to_bngl`) and export (`bngl_to_export: sbml` / `sbml_multi`) execute inside `public/bng3/bng3_interchange.wasm` without `libsbmljs_stable` or legacy TypeScript Atomizer fallback.

In accordance with BNG3 semantic integrity rules, SBML constructs and packages that cannot be represented and executed with preserved semantics in the browser finite-network / NFsim WASMs are **explicitly rejected** (`status: "unsupported"`, `Bng3UnsupportedSbmlError`) with `native_route_hint: "bionetgen.from_sbml()"` instead of silently stripping packages or fabricating `rate=1` approximations.

For models using SBML Level 3 `comp`, `multi`, `fbc`, `render`, or SBML Events (`<listOfEvents>`), use the native Python API (`pip install bionetgen` / `bionetgen.from_sbml()`).

## Legacy TS Atomizer vs. BNG3 Browser WASM Comparison

| Capability / Behavior | Legacy TS Atomizer (`libsbml.wasm`) | BNG3 Browser WASM (`bng3_interchange.wasm`) |
| --- | --- | --- |
| Core SBML ODE kinetic import | Best-effort JS regex/MathML lowering | Native C++ BNG3 `SbmlReader` |
| Unsupported SBML packages (`comp`, `multi`, `fbc`, `render`) | Often silently stripped or approximated | Explicitly rejected (`UNSUPPORTED_SBML_PACKAGE`) with `bionetgen.from_sbml()` hint |
| SBML Events (`<listOfEvents>`) | Emitted partial metadata / fallback | Explicitly rejected in browser (`UNSUPPORTED_SBML_FEATURE`) unless supported end-to-end |
| Missing/ambiguous kinetic laws | Could fall back to synthetic `rate=1` | Explicitly rejected (`no kineticLaw` or unsupported expression) |
| Export formats (`sbml`, `sbml_multi`, `sedml`, `omex`, `ode`, `net`) | Independent JS writers | Native C++ BNG3 interchange writers |
| Offline WASM footprint | `libsbml.wasm` (~15 MB+) + JS atomizer | `bng3_interchange.wasm` (5,548,061 B; gzip 1,652,592 B) |

## 25-BioModels Benchmark Fixture Summary (`BIOMD*.xml`)

Tested against the 25 curated BioModels XML fixtures (`tests/fixtures/sbml/BIOMD*.xml`, commit `c4fe50860e4deff3cd42c031ff6391ba3a953872`):

- **22 / 25** converted cleanly via `bng3_interchange` `sbml_to_bngl`
- **21 / 22** opened cleanly in `bng3_finite` `session_open` (including `BIOMD0000000872.xml`: 18 rules, 7 species)
  - **1 / 22** (`BIOMD0000000001.xml`): `sbml_to_bngl` emits `bng3_events`, which `bng3_finite` `session_open` explicitly rejects in the browser WASM (`BNG3 native event execution is not implemented for this consumer or construct`)
- **3 / 25** explicitly rejected by `sbml_to_bngl` with `status: "unsupported"` and `native_route_hint: "bionetgen.from_sbml()"`:
  - `BIOMD0000000081.xml`: `UNSUPPORTED_SBML_PACKAGE` (`render`)
  - `BIOMD0000000956.xml`: `UNSUPPORTED_SBML_FEATURE` (`SBML events`)
  - `BIOMD0000001046.xml`: `UNSUPPORTED_SBML_PACKAGE` (`fbc`)
- **0 / 25** silent miscompilations or unexpected failures.
