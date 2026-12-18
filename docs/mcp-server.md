# MCP Server

The BioNetGen MCP server has moved directly into upstream **[RuleWorld/BNG3](https://github.com/RuleWorld/BNG3)** as a native Python server (`python/bionetgen/mcp/`, invoked via `bionetgen mcp [--profile stable|full]`).

It runs directly on BNG3's C++20 engine with zero TypeScript or WebAssembly overhead, and includes:

- full tool coverage for BNGL parsing, validation, network generation, ODE/SSA/PLA/PSA/NFsim simulation, SBML atomization (`from_sbml`), PEtab import (`import_petab`), sensitivity/FIM/identifiability/Bayesian/bifurcation/LNA/CRNT/QSSA/PKPD analyses, Pathway Commons lookup, and RuleHub discovery (`search_models` + `rulehub://model/{id}` resources); and
- the interactive MCP App result views (`ui://bngplayground/*`) for trajectories, contact maps, model structure, parameter scans, and validation reports.

See the `RuleWorld/BNG3` repository documentation for installation and MCP client configuration.
