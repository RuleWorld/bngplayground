# BioNetGen Playground

<img src="public/logo.png" alt="BioNetGen Logo" width="200">

**BioNetGen Playground** is a browser-native modeling and simulation environment for BioNetGen (BNGL): edit BNGL, parse, generate networks, run simulations, analyze results, and reproducibly share rule-based models from a URL — no installation, no server.

**Live demo:** <https://ruleworld.github.io/bngplayground>

## Features

- **BNGL Editor & IDE Workspace**: Monaco editor, ANTLR4-based BNGL parsing/linting (`services/parseBNGL.ts`), and an IDE workspace navigator (`components/workspace/`, `src/hooks/useWorkspace.ts`)
- **BNG3 WebAssembly Engine**: Network generation, simulation, SBML interchange, and structural analysis running in Web Workers (`services/bnglWorker.ts`) over pinned upstream **RuleWorld/BNG3** WASM modules (`public/bng3/`: `bng3_finite.wasm`, `bng3_nf.wasm`, `bng3_interchange.wasm`)
- **ODE Solvers**: SUNDIALS `v7.6.0` CVODE (`cvode`, `cvode_sparse`, `auto`) plus `rk4` and `euler` (retired legacy `rosenbrock23`, `rk45`, and `webgpu_rk4` solvers fail explicitly with `UNSUPPORTED_LEGACY_SOLVER`)
- **Stochastic & Hybrid Solvers**: Gillespie `ssa`, `pla` (partitioned leaping), and `psa` (hybrid ODE/SSA)
- **Network-Free Simulation**: Integrated **NFsim** (`bng3_nf.wasm`, `nfcore`/`nfnext`) for efficient simulation directly from rules without network generation
- **Large Network Support**: Symmetry reduction using BNG3's integrated C++ Nauty canonical labeling inside `bng3_finite.wasm`
- **Unified C++20 SBML Atomizer & Interchange**: `bng3_interchange.wasm` supports `sbml_to_bngl` (`comp`, `multi`, linear `algebraicRule`, `delay()` / events, `render` metadata) and exports (`sbml`, `sbml_multi`, `sedml`, `omex`, `ode`, `net`)
- **Multi-Compartment Support (cBNGL)**: Full support for compartmentalized models with molecule transport
- **Visual Designer**: Construct models using a structured visual interface
- **What-If Comparison Mode**: Run baseline vs modified-parameter simulations and compare trajectories in real-time
- **Enhanced Example Gallery**: 482 curated RuleHub models with client-side semantic search across 426 embedded models (powered by `@xenova/transformers` and `Xenova/all-MiniLM-L6-v2`)
- **Interactive Charts & Analysis Modules**: Parameter scan (1D/2D), dose-response, perturbation screen, linear noise approximation, first passage time, identifiability (FIM), profile likelihood, Sobol sensitivity, steady state, bifurcation analysis, parameter estimation, flux/CRNT analysis, verification, PK/PD, and temporal information theory
- **Bayesian Inference**: ABC-SMC parameter estimation with posterior predictive simulation and credible bands
- **Provenance Recording**: BNG3 execution provenance (`bng3_commit`, `abi_version`), PROV-O JSON-LD export, and RO-Crate / OMEX packaging for reproducible workflows
- **URL State Sharing**: Compressed model sharing via `pako`-compressed URLs
- **Publication Figure Pipeline**: Export figures with PLOS/Nature/Cell presets at 300 DPI
- **Dynamic Contact Map**: Interactive overlays with rule highlighting and animated simulations
- **MCP Server**: Maintained natively in Python inside upstream [`RuleWorld/BNG3`](https://github.com/RuleWorld/BNG3) (`bionetgen mcp`, including the interactive MCP App result views)

## Quick Start

```bash
npm install
npm run build:quick
npm run build:verify
npm run dev
```

Then open `http://localhost:3000/bngplayground/` (configured by `base: process.env.VITE_BASE_PATH || '/bngplayground/'` in `vite.config.ts`). Use `npm run build` instead of `npm run build:quick` when you also want to regenerate `public/model-embeddings.json`.

## MCP Server

The BioNetGen MCP server has moved upstream into [`RuleWorld/BNG3`](https://github.com/RuleWorld/BNG3) as a native Python server (`bionetgen mcp [--profile stable|full]`) backed directly by the C++20 BNG3 engine, including RuleHub search and the interactive MCP App result views. See [docs/mcp-server.md](docs/mcp-server.md) for details.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Sync RuleHub gallery and start the Vite dev server |
| `npm run build` | Production build (syncs gallery, regenerates semantic-search embeddings, runs `vite build`) |
| `npm run build:quick` | Fast production build without gallery sync or embedding regeneration |
| `npm run build:verify` | Verify `dist/bng3/` SHA-256 digests and zero legacy artifacts against `src/config/bng3-wasm-manifest.json` |
| `npm run build:full` | Full production build followed by `build:verify` |
| `npm run preview` | Preview the production build locally |
| `npm run type-check` | Run TypeScript type checking (`tsc --noEmit`) |
| `npm run lint` | Run ESLint across the repository |
| `npm run test` | Run Vitest once (`vitest.config.ts`) |
| `npm run test:fast` | Hang-safe narrow unit test gate |
| `npm run test:full:safe` | Hang-safe full scientific test suite (`vitest.full.config.ts`) |
| `npm run test:tool-init` | Playwright browser tool-initialization and BNG3 ODE/SSA/NFsim smoke check |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run sync-gallery` | Sync RuleHub gallery manifest and examples |
| `npm run generate:gdat` | Regenerate GDAT reference fixtures |
| `npm run generate:embeddings` | Generate `public/model-embeddings.json` for semantic search |

### BNG3 WASM Provenance & Verification

The browser app loads pinned **RuleWorld/BNG3** WebAssembly modules from `public/bng3/`:

- `bng3_finite.wasm` (`2,274,907 B` / `839,527 B` gzip) — session management, network generation with integrated Nauty symmetry reduction, SUNDIALS `v7.6.0` CVODE / RK4 / Euler, SSA / PLA / PSA, and parameter scans
- `bng3_nf.wasm` (`2,038,272 B` / `761,070 B` gzip) — network-free NFsim (`nfcore` / `nfnext`)
- `bng3_interchange.wasm` (`4,826,754 B` / `1,762,846 B` gzip) — unified C++20 SBML atomizer (`sbml_to_bngl`), interchange exports (`bngl_to_export`), and structural/sensitivity analyses (`analyze`)

Every artifact is pinned by SHA-256 digest, `abi_version` (`65536`), and `bng3_commit` in `src/config/bng3-wasm-manifest.json` and verified at runtime by `services/bng3Loader.ts`, and at build time by `npm run build:verify`.

## Workflow

1. Pick a model from the Example Gallery (or paste your own BNGL).
2. Edit BNGL in the editor (or manage multi-file workspaces in the IDE Workspace Navigator).
3. Click **Parse** to (re)parse the model.
4. Run a simulation (ODE, SSA, PLA, PSA, or NFsim) and explore results in the tabs.

## Example Gallery + Semantic Search

The Example Gallery features a curated library of **482 BioNetGen models** synced from [RuleHub](https://github.com/ruleworld/rulehub) (with semantic search embeddings across **426 models**), organized into biological and technical categories:

- **Cancer Biology**: Oncogenic signaling, tumor suppression, and DNA repair pathways.
- **Immunology**: TCR/BCR signaling, FcεRI degranulation, innate immunity, and cytokine networks.
- **Neuroscience**: Synaptic plasticity, ion channels (CaMKII), and neurotransmitter release.
- **Cell Cycle & Death**: Mitosis, apoptosis, and cell cycle checkpoints.
- **Metabolism**: Metabolic pathways, enzyme kinetics, and glucose homeostasis.
- **Developmental Biology**: Morphogens, differentiation, and tissue patterning.
- **Ecology & Evolution**: Predator-prey dynamics, food webs, infectious disease, and spatial niche models.
- **Mathematics & Physics**: Strange attractors (Lorenz), N-body gravity, wave equations, bouncing balls, and quantum-inspired circuits.
- **Computer Science & Algorithms**: Encryption, Huffman coding, Regex engines, PID controllers, and even a BNGL-in-BNGL interpreter.
- **Machine Learning & Signal Processing**: Bio-inspired implementations of K-means, SVMs, Q-learning, Hopfield networks, Fourier synthesizers, and Kalman filters.
- **Synthetic Biology**: Molecular logic gates, pulse generators, counters, and edge detectors.
- **RuleWorld Tutorials**: Official BioNetGen tutorials and comprehensive grammar examples.
- **Example Models**: Curated baseline models covering advanced BNGL features and edge cases.

### Performance & Parity

We maintain high fidelity with canonical BioNetGen (`BNG2.pl` and the upstream C++ `RuleWorld/BNG3` core) and provide native-speed WASM simulation capabilities:

- **High Precision**: Integrated **SUNDIALS `v7.6.0` CVODE** solver inside `bng3_finite.wasm` handles stiff ODE systems with adaptive time-stepping.
- **Scalability**: Accelerated by BNG3's integrated **Nauty** symmetry reduction and canonical labeling in large reaction networks.
- **Network-Free**: Native **NFsim** (`bng3_nf.wasm`) support for simulating models that are too large for network expansion.
- **Multi-Compartment**: Full support for **cBNGL** (Compartmental BioNetGen) across both ODE and stochastic solvers.
- **Hybrid Simulation**: PSA (Partitioned Stochastic Algorithm) adaptively partitions species between ODE and SSA based on copy number.

Search capabilities include:

- **Keyword search**: Fast text matching across model names and descriptions.
- **Semantic search**: Natural-language queries (e.g., "MAPK pathway with feedback") using precomputed embeddings in `public/model-embeddings.json` and client-side inference via `@xenova/transformers` (`Xenova/all-MiniLM-L6-v2`).

- `npm run build` regenerates embeddings automatically.
- Use `npm run build:quick` to skip embedding generation during rapid iteration.

## Tabs

The UI exposes a small set of core tabs by default, with additional analysis tabs behind **More →**.

### Core tabs (always visible)

- **Time Courses**
  - Plots observables vs time.
  - Interactive legend: click to toggle series, double-click to isolate/restore.
  - Drag-to-zoom and double-click to reset view.
  - Optional custom expressions (derived observables) via the Expression panel.

- **Parameter Scan**
  - **1D scan**: sweep a parameter range and plot an observable vs parameter value (drag-to-zoom supported).
  - **2D scan**: heatmap of an observable across two parameters (hover tooltip, click-to-pin, and it scales to fill the panel).

- **Regulatory Graph**
  - Graph view of how rules influence molecular states.
  - Supports time-course overlay for selected influences.

### Advanced tabs (shown via **More →**)

- **What-If Compare**: run a baseline vs modified-parameter simulation and compare trajectories (interactive legend).
- **Contact Map**: molecule-type interaction map; click edges to jump to representative rules.
- **Rule Cartoons**: compact visualizations of reaction rules (cartoon + compact view).
- **Identifiability (FIM)**: Fisher Information Matrix analysis, eigen/sensitivity views, and heatmaps.
- **Steady State**: run an extended ODE sweep and detect steady state (result appears as the final point in Time Courses).
- **Parameter Estimation**: fit parameters to experimental time-series data (includes priors and convergence diagnostics).
- **Flux Analysis**: compute and visualize reaction flux and CRNT structural analysis from the expanded reaction network.
- **Verification**: define constraints over observables (inequalities, equality, conservation) and check against simulation results.
- Additional analysis tabs in `components/tabs/` include **Bifurcation**, **Sobol Sensitivity**, **Profile Likelihood**, **ABC-SMC**, **PK/PD**, **Temporal Analysis**, **Trajectory Explorer**, **Network Analysis**, and **Version History**.

## Architecture

```mermaid
graph TD
    UI["React Frontend (App.tsx, components/)"]
    AppSvc["Worker & Analysis Services (services/)"]
    Worker["Web Worker (services/bnglWorker.ts)"]
    Bridge["BNG3 Host ABI v1 Bridge (services/bng3Loader.ts)"]
    WASM["BNG3 WASM Modules\n(bng3_finite · bng3_nf · bng3_interchange)"]

    UI --> AppSvc
    AppSvc --> Worker
    Worker --> Bridge
    Bridge --> WASM
```

## Directory Structure & Codebase Overview

```text
julesplayground/
├── App.tsx / index.tsx              # React entry points
├── types.ts                         # Shared app-level type definitions
├── components/                      # React UI components, tabs/, and workspace/ IDE navigator
├── hooks/                           # Root UI hooks (useTheme.ts)
├── src/
│   ├── config/
│   │   └── bng3-wasm-manifest.json  # Pinned BNG3 commit, ABI version, and SHA-256 digests
│   ├── hooks/
│   │   └── useWorkspace.ts          # IDE Workspace Navigator state
│   ├── generated/                   # Synced RuleHub gallery data
│   └── utils/                       # Browser helpers, share URL, transformers loader
├── services/                        # Web Worker orchestration, BNG3 bridge, analyses, visualization
│   ├── bng3/HostContract.ts         # Strictly typed BNG3 Host C ABI v1 contract
│   ├── bng3Loader.ts                # WASM loader, SHA-256 manifest verifier, result mapper
│   ├── bnglService.ts               # Main-thread worker RPC client
│   ├── bnglWorker.ts                # Web Worker dispatch to BNG3 WASM & analysis handlers
│   ├── legacySolverGuard.ts         # Explicit UNSUPPORTED_LEGACY_SOLVER guard & alias mapping
│   ├── parseBNGL.ts                 # ANTLR-based BNGL parser wrapper
│   ├── semanticSearch.ts            # @xenova/transformers semantic search
│   ├── analysis/                    # Sensitivity, FIM, flux, inference, steady-state, etc.
│   ├── visualization/               # Contact map, regulatory graph, rule cartoons
│   └── workspace/                   # File workspace providers
├── packages/
│   └── rulehub/                     # @bngplayground/rulehub — manifest, model loading, search
├── public/
│   ├── bng3/                        # Pinned BNG3 WASM bundle (bng3_finite, bng3_nf, bng3_interchange)
│   └── model-embeddings.json        # Semantic search vector index (426 embedded RuleHub models)
├── tools/                           # Build (embeddings, GDAT) and BNG2.pl validation scripts
├── scripts/                         # Build verification (check_dist.js), gallery sync, CI scripts
└── tests/                           # Vitest and Playwright test suites
```

## Monorepo Summary

BNG Playground uses a monorepo architecture powered by upstream **BNG3 WASM**:

- **App & Services** (`App.tsx`, `components/`, `services/`, `src/`): React 19 UI, IDE workspace navigator, Web Worker orchestration, and BNG3 Host ABI v1 bridge (`services/bng3Loader.ts`).
- **RuleHub** (`packages/rulehub`): Manifest, model loading, and search primitives across 482 curated models.
- **3 BNG3 WASM Modules** (`public/bng3/`): `bng3_finite.wasm`, `bng3_nf.wasm`, and `bng3_interchange.wasm`.

## License

MIT
