import { test, expect, chromium, firefox, webkit } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const PINNED_MANIFEST = JSON.parse(
  readFileSync(join(REPO_ROOT, 'src', 'config', 'bng3-wasm-manifest.json'), 'utf8'),
) as { bng3_commit: string };
const PINNED_SHORT_COMMIT = PINNED_MANIFEST.bng3_commit.slice(0, 8);
const PREVIEW_PORT = Number(process.env.BNG3_SMOKE_PORT || 4191);
const RAW_BASE_PATH = process.env.VITE_BASE_PATH || '/bngplayground/';
const BASE_PATH = `${RAW_BASE_PATH.startsWith('/') ? '' : '/'}${RAW_BASE_PATH}${RAW_BASE_PATH.endsWith('/') ? '' : '/'}`;
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}${BASE_PATH}`;
const TARGET_BROWSER = (process.env.BNG3_PLAYWRIGHT_BROWSER || 'chromium').toLowerCase();

const TEST_BNGL = `begin model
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

const UNSUPPORTED_FBC_SBML = `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core"
      xmlns:fbc="http://www.sbml.org/sbml/level3/version1/fbc/version2"
      level="3" version="1" fbc:required="false">
  <model id="fbc_test" fbc:strict="true">
    <listOfCompartments>
      <compartment id="c" spatialDimensions="3" size="1" constant="true"/>
    </listOfCompartments>
    <listOfSpecies>
      <species id="X" compartment="c" initialConcentration="1" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/>
    </listOfSpecies>
    <fbc:listOfObjectives fbc:activeObjective="obj">
      <fbc:objective fbc:id="obj" fbc:type="maximize"/>
    </fbc:listOfObjectives>
  </model>
</sbml>`;

let previewProc: ChildProcess | null = null;
let tmpDir = '';

async function waitForServer(url: string, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for vite preview at ${url}`);
}

test.describe(`BNG3 Cross-Browser Smoke (${TARGET_BROWSER})`, () => {
  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'bng3-smoke-'));
    previewProc = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'], {
      cwd: REPO_ROOT,
      stdio: 'ignore',
    });
    await waitForServer(BASE_URL);
  });

  test.afterAll(async () => {
    if (previewProc) {
      previewProc.kill('SIGTERM');
      previewProc = null;
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  test('executes BNG3 ODE, NFsim, and SBML rejection over dist/ HTTP with zero legacy WASMs', async () => {
    test.setTimeout(120_000);
    const launcher = TARGET_BROWSER === 'firefox' ? firefox : TARGET_BROWSER === 'webkit' ? webkit : chromium;
    const browser = await launcher.launch({ headless: true });
    try {
      const context = await browser.newContext({ acceptDownloads: true });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      const fetchedAssets = new Set<string>();
      page.on('response', (resp) => {
        const u = resp.url();
        if (u.includes('/bng3/') || u.endsWith('.wasm') || u.endsWith('.mjs')) {
          fetchedAssets.add(`${resp.status()}:${u.split('/').pop()}`);
        }
      });

      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await page.locator('button[aria-label="Run simulation"]:not([disabled])').waitFor({ timeout: 45_000 });

      const bnglPath = join(tmpDir, 'smoke.bngl');
      writeFileSync(bnglPath, TEST_BNGL);
      await page.locator('input[data-testid="editor-load-input"]').setInputFiles(bnglPath);
      await page.locator('button[aria-label="Parse BNGL code"]').click();
      await page.waitForTimeout(400);

      await page.locator('button[aria-label="Run simulation"]').click();
      await page.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 30_000 });
      await expect(page.locator('[data-testid="bng3-provenance-badge"]')).toContainText(PINNED_SHORT_COMMIT);

      // Assert BNG3 finite WASM fetched and zero legacy WASMs fetched
      expect([...fetchedAssets].some((x) => x.startsWith('200:bng3_finite.wasm'))).toBe(true);
      expect([...fetchedAssets].some((x) => /(?:^|:)(cvode|nfsim|nauty|igraph|libbng|libsbml|spatial)\.wasm$/i.test(x))).toBe(false);

      // Switch to NFsim method and verify bng3_nf.wasm executes cleanly
      const nfWasmPromise = page.waitForResponse(
        (resp) => resp.url().includes('bng3_nf.wasm') && resp.status() === 200,
        { timeout: 30_000 },
      );
      await page.locator('button[aria-label="Configure simulation options"]').click();
      await page.locator('button[aria-label="Select NFsim method"]').click();
      await page.locator('#sim-tend').fill('2');
      await page.locator('#sim-steps').fill('10');
      await page.locator('button[aria-label="Configure simulation options"]').click();
      await page.locator('button[aria-label="Run simulation"]').click();
      await nfWasmPromise;
      await page.locator('button[aria-label="Run simulation"]:not([disabled])').waitFor({ timeout: 30_000 });
      await page.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 30_000 });
      expect([...fetchedAssets].some((x) => x.startsWith('200:bng3_nf.wasm'))).toBe(true);
      expect([...fetchedAssets].some((x) => /(?:^|:)nfsim\.wasm$/i.test(x))).toBe(false);

      // Assert unsupported SBML fails loudly with native Python hint
      const sbmlPath = join(tmpDir, 'unsupported_fbc.xml');
      writeFileSync(sbmlPath, UNSUPPORTED_FBC_SBML);
      await page.locator('input[data-testid="editor-load-input"]').setInputFiles(sbmlPath);
      await page.getByText(/Import failed:.*bionetgen\.from_sbml\(\)/i).first().waitFor({ timeout: 25_000 });

      expect(pageErrors).toEqual([]);
      await context.close();
    } finally {
      await browser.close();
    }
  });
});
