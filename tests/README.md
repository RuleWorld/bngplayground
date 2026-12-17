# Tests Directory

This directory contains the Vitest and Playwright test suites for BNG Playground v2 (BNG3 WASM direct engine).

## Running Tests

```bash
# Hang-safe fast unit & BNG3 WASM gate
npm run test:fast

# Hang-safe full Vitest suite
npm run test:full:safe

# Cross-browser BNG3 WASM Playwright smoke test
npx playwright test tests/playwright/bng3-browser-smoke.spec.ts

# MCP server package tests
npm --prefix packages/mcp-server test

# Run a specific test file
npx vitest run tests/bng3-analysis-interchange-parity.spec.ts
```

## Key Test Suites

- **BNG3 WASM Qualification & Parity**:
  - `tests/bng3-analysis-interchange-parity.spec.ts` - C++ analyzer, ODE/SSA/NFsim, SBML/OMEX/SED-ML/NET/XPP interchange parity
  - `tests/bng3-adversarial.spec.ts` - Adversarial edge cases and solver/NFsim regression coverage
  - `tests/bng3-offline-mcp.spec.ts` - Offline standalone `@bngplayground/mcp-server` tarball & stdio verification
  - `tests/bng3-reliability.spec.ts` - Manifest verification, loader resilience, and worker fault handling
- **Browser E2E (`tests/playwright/`)**:
  - `tests/playwright/bng3-browser-smoke.spec.ts` - Chromium, Firefox, and WebKit BNG3 WASM smoke
  - `tests/playwright/bng3-precutover-e2e.spec.ts` - Full end-to-end UI workflow checks
- **Workspace & UI**:
  - `tests/workspace/` - IDE workspace manager, auto-save controller, and file navigator tests
  - `tests/ui/`, `tests/hooks/`, `tests/visualization/` - React component and hook tests
- **MCP Server**:
  - `packages/mcp-server/tests/` - Protocol, tool registration, and MCP App tests

Upstream BNG2/NFsim engine parity and C++ unit suites live in `RuleWorld/BNG3`.
