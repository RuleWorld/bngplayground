# BioNetGen Playground Documentation

Welcome to the official documentation for the **BioNetGen Playground**, a browser-native modeling and simulation environment for BioNetGen (BNGL).

```{image} ../public/logo.png
:alt: BioNetGen Logo
:width: 200px
:align: center
```

## Introduction

BioNetGen Playground allows you to edit BNGL models, parse them, generate reaction networks, run simulations, and analyze results—all within your browser.

## Core Features

- **BNGL Editor & Workspace**: Smart Monaco editor with real-time validation and an IDE workspace navigator.
- **BNG3 WASM Engine (`public/bng3/`)**: Powered by Web Workers and pinned upstream RuleWorld/BNG3 WebAssembly modules (`bng3_finite.wasm`, `bng3_nf.wasm`, `bng3_interchange.wasm`):
  - **CVODE (SUNDIALS `v7.6.0`) + RK4/Euler**: Adaptive stiff ODE integration (`cvode`, `cvode_sparse`) and fixed-step solvers, with integrated BNG3 Nauty symmetry reduction.
  - **Stochastic & Hybrid**: Exact Gillespie `ssa`, `pla`, and hybrid `psa` solvers.
  - **NFsim (`bng3_nf.wasm`)**: Network-free stochastic simulator (`nfcore` / `nfnext`) directly from BNGL rules.
  - **Unified C++20 SBML Atomizer (`bng3_interchange.wasm`)**: Native SBML import (`sbml_to_bngl`) and export (`sbml`, `sbml_multi`, `sedml`, `omex`, `ode`, `net`).
- **Multicompartment Support**: Modeling transport and reactions in cBNGL.
- **Visualization**: Interactive 2D charts, regulatory graphs, and contact maps.

## Contents

```{toctree}
:maxdepth: 2
:caption: User Guide

quickstart
solvers
mcp-server
```

```{toctree}
:maxdepth: 2
:caption: Engineering Notes

engineering/bng2-reference-behaviours
engineering/bng2-stat-factor-derivation
engineering/stat-factor-finding
engineering/rate-field-and-fixture-integrity
engineering/nfsim-executable-resolution
engineering/results-export-audit
```

---

The BioNetGen Playground is open-source and released under the **MIT License**.
Join us on [GitHub](https://github.com/ruleworld/bngplayground)!
