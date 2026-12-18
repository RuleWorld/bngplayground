#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const DIST_BNG3 = join(REPO_ROOT, 'dist', 'bng3');
const REPORT_OUT = process.env.R4_BENCHMARK_OUT
  || join(REPO_ROOT, 'artifacts', 'R4_BENCHMARK_REPORT.json');

const MODELS = {
  small_ode: `begin model
begin parameters
  kf 0.1
  kr 0.05
end parameters
begin molecule types
  A(b)
  B(a)
end molecule types
begin seed species
  A(b) 100
  B(a) 50
end seed species
begin observables
  Molecules FreeA A(b)
  Molecules Complex A(b!1).B(a!1)
end observables
begin reaction rules
  A(b) + B(a) <-> A(b!1).B(a!1) kf, kr
end reaction rules
end model`,

  stiff_ode: `begin model
begin parameters
  k1 0.04
  k2 1e4
  k3 3e7
end parameters
begin molecule types
  Y1()
  Y2()
  Y3()
end molecule types
begin seed species
  Y1() 1.0
  Y2() 0.0
  Y3() 0.0
end seed species
begin observables
  Molecules Y1 Y1()
  Molecules Y2 Y2()
  Molecules Y3 Y3()
end observables
begin reaction rules
  R1: Y1() -> Y2() k1
  R2: Y2() + Y3() -> Y1() + Y3() k2
  R3: Y2() + Y2() -> Y2() + Y3() 0.5*k3
end reaction rules
end model`,

  ssa: `begin model
begin parameters
  kf 0.2
  kr 0.1
end parameters
begin molecule types
  A()
  B()
end molecule types
begin seed species
  A() 100
  B() 0
end seed species
begin observables
  Molecules A A()
  Molecules B B()
end observables
begin reaction rules
  A() <-> B() kf, kr
end reaction rules
end model`,

  large_nf: `begin model
begin parameters
  kon 0.01
end parameters
begin molecule types
  A(b,b)
end molecule types
begin seed species
  A(b,b) 200
end seed species
begin observables
  Molecules FreeSites A(b)
  Molecules Bonds A(b!+)
end observables
begin reaction rules
  A(b) + A(b) -> A(b!1).A(b!1) kon
end reaction rules
end model`,
};

async function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server did not respond at ${url}`);
}

async function run() {
  const manifest = JSON.parse(readFileSync(join(DIST_BNG3, 'bng3-wasm-manifest.json'), 'utf8'));

  // 1. Asset raw + gzip byte measurements from shipped dist/bng3/
  const assets = {};
  for (const [mod, entry] of Object.entries(manifest.modules)) {
    const jsPath = join(DIST_BNG3, entry.js.path);
    const wasmPath = join(DIST_BNG3, entry.wasm.path);
    const jsBuf = readFileSync(jsPath);
    const wasmBuf = readFileSync(wasmPath);
    assets[mod] = {
      js_raw_bytes: statSync(jsPath).size,
      js_gzip_bytes: gzipSync(jsBuf).length,
      wasm_raw_bytes: statSync(wasmPath).size,
      wasm_gzip_bytes: gzipSync(wasmBuf).length,
      wasm_sha256: createHash('sha256').update(wasmBuf).digest('hex'),
    };
  }

  // 2. Node.js cold startup & workloads via services/bng3Loader.ts
  const nodeMod = await import('../services/bng3Loader.ts');
  const tNode0 = performance.now();
  await nodeMod.getBng3Client('bng3_finite');
  const tFiniteInitMs = performance.now() - tNode0;

  const tNf0 = performance.now();
  await nodeMod.getBng3Client('bng3_nf');
  const tNfInitMs = performance.now() - tNf0;

  const tInt0 = performance.now();
  await nodeMod.getBng3Client('bng3_interchange');
  const tInterchangeInitMs = performance.now() - tInt0;

  const nodeWorkloads = {};
  for (const [key, spec] of [
    ['small_ode', { code: MODELS.small_ode, opts: { method: 'ode', t_end: 10, n_steps: 100 } }],
    ['stiff_ode', { code: MODELS.stiff_ode, opts: { method: 'ode', t_end: 1000, n_steps: 100, atol: 1e-12, rtol: 1e-8 } }],
    ['ssa', { code: MODELS.ssa, opts: { method: 'ssa', t_end: 5, n_steps: 50, seed: 42 } }],
    ['large_nf', { code: MODELS.large_nf, opts: { method: 'nf', t_end: 5, n_steps: 25, seed: 77 } }],
  ]) {
    const t0 = performance.now();
    const res = spec.opts.method === 'nf'
      ? await nodeMod.runNfWithBng3({ bnglSource: spec.code, options: spec.opts })
      : await nodeMod.runFiniteActionsWithBng3({ bnglSource: spec.code, mode: 'one_phase', phaseOptions: spec.opts });
    const ms = performance.now() - t0;
    const mem = process.memoryUsage();
    nodeWorkloads[key] = {
      wall_ms: Number(ms.toFixed(2)),
      rows: res.data.length,
      rss_mb: Number((mem.rss / 1048576).toFixed(2)),
      heap_used_mb: Number((mem.heapUsed / 1048576).toFixed(2)),
    };
  }

  // 3. Browser (Chromium over vite preview) cold startup, WASM fetch+init, and peak memory
  const port = 4191;
  const rawBase = process.env.VITE_BASE_PATH || '/bngplayground/';
  const basePath = `${rawBase.startsWith('/') ? '' : '/'}${rawBase}${rawBase.endsWith('/') ? '' : '/'}`;
  const previewUrl = `http://127.0.0.1:${port}${basePath}`;
  const proc = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: REPO_ROOT,
    stdio: 'ignore',
  });
  let browserMetrics = {};
  try {
    await waitForServer(previewUrl);
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const tPage0 = performance.now();
    await page.goto(previewUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('button[aria-label="Run simulation"]').waitFor({ timeout: 30000 });
    const uiReadyMs = performance.now() - tPage0;

    const tRun0 = performance.now();
    await page.locator('button[aria-label="Run simulation"]').click();
    await page.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 30000 });
    const firstBrowserSimMs = performance.now() - tRun0;

    const perfMem = await page.evaluate(() => {
      const m = performance.memory;
      return m ? {
        used_js_heap_mb: Number((m.usedJSHeapSize / 1048576).toFixed(2)),
        total_js_heap_mb: Number((m.totalJSHeapSize / 1048576).toFixed(2)),
      } : null;
    });
    browserMetrics = {
      browser: 'chromium',
      ui_ready_ms: Number(uiReadyMs.toFixed(2)),
      first_wasm_fetch_and_ode_sim_ms: Number(firstBrowserSimMs.toFixed(2)),
      js_memory: perfMem,
    };
    await browser.close();
  } finally {
    proc.kill('SIGTERM');
  }

  const report = {
    generated_at: new Date().toISOString(),
    bng3_commit: manifest.bng3_commit,
    abi_version: manifest.abi_version,
    assets,
    node: {
      node_version: process.version,
      startup_ms: {
        bng3_finite: Number(tFiniteInitMs.toFixed(2)),
        bng3_nf: Number(tNfInitMs.toFixed(2)),
        bng3_interchange: Number(tInterchangeInitMs.toFixed(2)),
      },
      workloads: nodeWorkloads,
    },
    browser: browserMetrics,
  };

  writeFileSync(REPORT_OUT, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
