import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const IGNORED_EXTERNAL_CONSOLE_ERRORS = [
  /Failed trying to load default language strings.*monaco-editor/i,
  /cdn\.jsdelivr\.net\/npm\/monaco-editor@.*simpleWorker\.nls\.js/i,
  /^\[console\.error\] line \d+:\d+ (?:mismatched input|no viable alternative(?:\s+at input)?|extraneous input|missing|token recognition error)(?:\s+at:?)?\s+(?:'(?:\\.|[^'\\])*'|<EOF>)(?:\s+at\s+(?:'(?:\\.|[^'\\])*'|<EOF>))?\s+expecting \{[^}]*'nfsim_exec'[^}]*\}\s*$/,
];

export const RUNTIME_CONSOLE_ERROR_PATTERN =
  /import|runtime|WASM|nfsim|bng3_(?:finite|nf|interchange)|module|importScripts|worker.error/i;

export function isRuntimeConsoleError(message) {
  if (typeof message !== 'string') return false;
  return (
    RUNTIME_CONSOLE_ERROR_PATTERN.test(message) &&
    !IGNORED_EXTERNAL_CONSOLE_ERRORS.some((pat) => pat.test(message))
  );
}

export function filterRuntimeConsoleErrors(errors) {
  if (!Array.isArray(errors)) return [];
  return errors.filter((e) => isRuntimeConsoleError(e));
}

const PORT = Number(process.env.TOOL_INIT_PORT || 3000);
const RAW_BASE_PATH = process.env.VITE_BASE_PATH || '/bngplayground/';
const BASE_PATH = `${RAW_BASE_PATH.startsWith('/') ? '' : '/'}${RAW_BASE_PATH}${RAW_BASE_PATH.endsWith('/') ? '' : '/'}`;
const BASE_URL = `http://localhost:${PORT}${BASE_PATH}`;

const MINIMAL_BNGL = `begin model
begin parameters
  kf 0.15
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
end model`;

async function waitForHttpOk(url, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await globalThis.fetch(url);
      if (res.ok) return;
    } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function killProcessTree(pid) {
  if (!pid) return;
  const isWin = process.platform === 'win32';
  if (isWin) {
    await new Promise((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' });
      killer.on('exit', () => resolve());
      killer.on('error', () => resolve());
    });
    return;
  }
  try { process.kill(pid, 'SIGTERM'); } catch { /* ignore */ }
}

async function waitForChildExit(child, timeoutMs = 5_000) {
  if (!child || child.exitCode !== null) return;
  await Promise.race([
    once(child, 'exit').catch(() => undefined),
    new Promise((r) => setTimeout(r, timeoutMs)),
  ]);
}

async function main() {
  let devServer = null;
  const existing = await waitForHttpOk(BASE_URL, 2_000).then(() => true).catch(() => false);

  if (!existing) {
    console.log('[tool-init] Starting Vite dev server...');
    devServer = spawn('npm', ['run', 'dev', '--', '--port', String(PORT), '--strictPort'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, BROWSER: 'none' },
    });
    devServer.stdout.on('data', (d) => process.stdout.write(d));
    devServer.stderr.on('data', (d) => process.stderr.write(d));
    await waitForHttpOk(BASE_URL, 90_000);
    console.log('[tool-init] Dev server ready.');
  } else {
    console.log('[tool-init] Reusing existing dev server.');
  }

  let exitCode = 0;
  let tmpDir = '';
  try {
    tmpDir = mkdtempSync(join(tmpdir(), 'tool-init-'));
    const bnglPath = join(tmpDir, 'safety.bngl');
    writeFileSync(bnglPath, MINIMAL_BNGL);

    const browser = await chromium.launch({ headless: true });

    const allErrors = [];
    const fetchedWasms = new Set();
    const page = await browser.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') allErrors.push(`[console.error] ${msg.text()}`);
    });
    page.on('pageerror', (err) => allErrors.push(`[page error] ${err.message}`));
    page.on('response', (resp) => {
      const u = resp.url();
      if (u.endsWith('.wasm') && resp.status() === 200) {
        fetchedWasms.add(u.split('/').pop());
      }
    });

    console.log('[tool-init] Loading app...');
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.locator('button[aria-label="Run simulation"]:not([disabled])').waitFor({ timeout: 45_000 });

    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(bnglPath);
    await page.locator('button[aria-label="Parse BNGL code"]').click();
    await page.locator('button[aria-label="Run simulation"]:not([disabled])').waitFor({ timeout: 30_000 });

    console.log('[tool-init] App loaded, running BNG3 runtime safety checks (ODE, SSA, NFsim)...');
    const results = {};
    const methodConfigs = [
      { key: 'ode', ariaLabel: 'Select ODE method' },
      { key: 'ssa', ariaLabel: 'Select SSA method' },
      { key: 'nf', ariaLabel: 'Select NFsim method' },
    ];

    for (const { key, ariaLabel } of methodConfigs) {
      try {
        await page.locator('button[aria-label="Configure simulation options"]').click();
        await page.locator(`button[aria-label="${ariaLabel}"]`).click();
        await page.locator('#sim-tend').fill('1');
        await page.locator('#sim-steps').fill('5');
        await page.locator('button[aria-label="Configure simulation options"]').click();
        await page.locator('button[aria-label="Run simulation"]').click();
        await page.locator('button[aria-label="Run simulation"]:not([disabled])').waitFor({ timeout: 30_000 });
        await page.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 30_000 });
        results[key] = { success: true };
      } catch (err) {
        results[key] = { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    if (!fetchedWasms.has('bng3_finite.wasm') || !fetchedWasms.has('bng3_nf.wasm')) {
      results.wasm_load = {
        success: false,
        error: `Expected bng3_finite.wasm and bng3_nf.wasm, saw: ${[...fetchedWasms].join(', ') || '(none)'}`,
      };
    }

    console.log('\n========== Tool Initialization Safety Check ==========\n');
    for (const [tool, result] of Object.entries(results)) {
      if (result.success) {
        console.log(`  ✅ ${tool}: OK`);
      } else {
        console.error(`  ❌ ${tool}: FAILED - ${result.error}`);
      }
    }
    console.log('');

    const runtimeErrors = filterRuntimeConsoleErrors(allErrors);
    if (runtimeErrors.length > 0) {
      console.error('Runtime/import errors detected in console:');
      for (const err of runtimeErrors) console.error(`  - ${err}`);
      console.log('');
    }

    const failed = Object.entries(results).filter(([, r]) => !r.success);
    if (failed.length > 0 || runtimeErrors.length > 0) {
      const reasons = [];
      if (failed.length > 0) reasons.push(`${failed.length} tool(s) failed`);
      if (runtimeErrors.length > 0) reasons.push(`${runtimeErrors.length} runtime error(s)`);
      console.error(`❌ Tool safety check FAILED: ${reasons.join(', ')}`);
      exitCode = 1;
    } else {
      console.log('✅ All tools initialized successfully - no import or runtime errors.');
    }

    await browser.close();
  } catch (err) {
    console.error('[tool-init] Fatal error:', err);
    exitCode = 1;
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    if (devServer) {
      try { devServer.kill(); } catch { /* ignore */ }
      await waitForChildExit(devServer);
      await killProcessTree(devServer.pid);
    }
  }

  process.exit(exitCode);
}

const isMainEntry =
  Boolean(process.argv[1]) &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (isMainEntry) {
  main();
}
