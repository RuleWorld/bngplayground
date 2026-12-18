# Simulation Solvers

BioNetGen Playground runs all parsing, network generation, simulation, and model interchange inside pinned upstream **RuleWorld/BNG3 WebAssembly** modules (`public/bng3/`, verified at runtime via `src/config/bng3-wasm-manifest.json` and `services/bng3Loader.ts`) inside a Web Worker (`services/bnglWorker.ts`) to keep the UI responsive.

## BNG3 WASM Modules (`public/bng3/`)

| Module | Uncompressed / Gzip Size | Role |
| --- | --- | --- |
| `bng3_finite.wasm` | `2,300,915 B` / `858,986 B` | Session management, network generation (with integrated Nauty symmetry reduction), deterministic ODE integration (SUNDIALS `v7.6.0` CVODE, RK4, Euler), SSA/PLA/PSA, and parameter scans |
| `bng3_nf.wasm` | `2,075,033 B` / `782,843 B` | Network-free stochastic simulation (`nf_run` with `nfcore` / `nfnext`) |
| `bng3_interchange.wasm` | `4,886,917 B` / `1,793,705 B` | Unified C++20 SBML atomizer (`sbml_to_bngl`), model exports (`bngl_to_export`), and structural/sensitivity analyses (`analyze`) |

---

## Detailed Solver Overview

### 1. Deterministic ODE Solvers (`bng3_finite.wasm`)
**Primary Choice for Network-Based Continuous Systems**

BioNetGen Playground executes ODE simulations inside `bng3_finite.wasm` backed by **SUNDIALS `v7.6.0` CVODE** and native BNG3 integrators.

In the Host ABI contract (`services/bng3/HostContract.ts`), `FinitePhaseOptions.solver` accepts five canonical values:

- `auto` — Default adaptive selection (selects `cvode_sparse` automatically when `sparse: true`)
- `cvode` — Dense SUNDIALS CVODE BDF stiff solver with adaptive time-stepping
- `cvode_sparse` — Sparse SUNDIALS CVODE solver for large reaction networks
- `rk4` — Explicit 4th-order Runge-Kutta fixed-step solver
- `euler` — Explicit forward Euler fixed-step solver

**Solver Alias Normalization:**

In the web app (`services/legacySolverGuard.ts`), legacy-named CVODE options normalize onto the canonical BNG3 Host ABI solvers:

- `cvode_auto`, `cvode_jac` → `cvode`
- `cvode_spgmr` → `cvode_sparse` (in `resolveSupportedFiniteSolver`)

### 2. Stochastic & Hybrid Network Solvers (`bng3_finite.wasm`)
**For Molecular Noise & Multi-Scale Copy Numbers**

Configured via `FinitePhaseOptions.method`:

- `ssa` — Gillespie Stochastic Simulation Algorithm (exact discrete trajectories, with optional reaction firing-log capture)
- `pla` — Partitioned Leaping Algorithm (accelerated tau-leaping stochastic simulation)
- `psa` — Partitioned Stochastic Algorithm (hybrid ODE/SSA adaptive partitioning between high- and low-copy species)

### 3. Network-Free Simulator (`bng3_nf.wasm`)
**For Combinatorially Complex or Infinite State Spaces**

When explicit reaction network generation is impractical, `bng3_nf.wasm` executes `nf_run` directly from BNGL rules without generating the reaction network:

- **Engines**: `nfcore` (default) and `nfnext`
- **Cross-Module Coordination**: Multi-phase BNGL action scripts mixing `ode`/`ssa` and `nf` phases coordinate via `ActionYield` (`YIELD_NF_PHASE` / `session_resume`).

---

## Symmetry Reduction

Reaction network generation and canonical species labeling in `bng3_finite.wasm` use BNG3's integrated C++ Nauty symmetry reduction natively—there is no separate `nauty.wasm` module.

---

## Retired Legacy Solvers (`UNSUPPORTED_LEGACY_SOLVER`)

Legacy JavaScript/WebGPU solvers and standalone legacy WASMs (`cvode.wasm`, `nfsim.wasm`, `spatial.wasm`, `nauty.wasm`, `igraph.wasm`, `libbng.wasm`, `libsbml.wasm`) have been removed.

Retired ODE solvers are **never** silently mapped to `cvode`. Requesting any of the following in the web app (`services/legacySolverGuard.ts`) fails explicitly with `code: "UNSUPPORTED_LEGACY_SOLVER"`:

- `rosenbrock23` (use `cvode` or `auto`)
- `rk45` (use `cvode`, `rk4`, or `auto`)
- `webgpu_rk4` (use `cvode`, `cvode_sparse`, `rk4`, `euler`, or `auto`)

Experimental Spatial particle simulation (`spatial.wasm`) is likewise removed; compartmental models should use cBNGL with `ode`, `ssa`, or `nf`.
