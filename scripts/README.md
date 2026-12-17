# Scripts Directory

Utility scripts for building, verifying, testing, and benchmarking BNG Playground v2 (BNG3 WASM direct engine).

## Active Scripts

### Test, Verification & CI Helpers
- `run_full_tests.mjs` - Hang-safe Vitest wrapper used by `npm run test:fast` and `npm run test:full:safe`
- `build/check_dist.js` - Verifies `dist/` and BNG3 WASM bundle integrity with zero legacy engine/WASM artifacts (`npm run build:verify`)
- `check-suppression-budget.mjs` - TypeScript suppression ratchet gate (`services/` and `packages/mcp-server/src`)
- `tool_init_safety_check.mjs` - Real browser check that ODE, SSA, and NFsim BNG3 runtimes initialize cleanly (`npm run test:tool-init`)
- `sync-gallery.ts` - Syncs gallery metadata from RuleHub (`npm run sync-gallery`)
- `normalize-esm.mjs` - Normalizes ESM relative imports in compiled `@bngplayground/mcp-server` output

### MCP Conformance & Smoke
- `run-mcp-conformance.mjs` / `mcp-conformance-server.mjs` / `conformance-fixtures.mjs` (`npm run test:mcp-conformance`)
- `mcp-inspector-smoke.mjs` (`npm run test:mcp-inspector`)

### Browser & Benchmark Utilities
- `benchmark_bng3_migration.mjs` - BNG3 WASM migration benchmark suite
- `benchmark-browser-worker-transport.mjs` / `benchmark-browser-prepared-lifecycle.mjs` - Worker transport benchmarks
- `playwright_share_link_test.mjs` (`npm run test:share-link`)
- `generate_web_output_playwright.mjs` (`npm run generate:web-output`)

## Active npm Scripts

```bash
npm run sync-gallery
npm run build:full
npm run build:verify
npm run type-check
npm run test:fast
npm run test:full:safe
npm run test:tool-init
npm run test:mcp-conformance
npm run test:mcp-inspector
```
