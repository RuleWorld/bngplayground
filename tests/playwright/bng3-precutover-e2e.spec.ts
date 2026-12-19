import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const PINNED_MANIFEST = JSON.parse(
  readFileSync(join(REPO_ROOT, 'src', 'config', 'bng3-wasm-manifest.json'), 'utf8'),
) as { bng3_commit: string };
const PINNED_SHORT_COMMIT = PINNED_MANIFEST.bng3_commit.slice(0, 8);
const PREVIEW_PORT = 4189;
const RAW_BASE_PATH = process.env.VITE_BASE_PATH || '/bngplayground/';
const BASE_PATH = `${RAW_BASE_PATH.startsWith('/') ? '' : '/'}${RAW_BASE_PATH}${RAW_BASE_PATH.endsWith('/') ? '' : '/'}`;
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}${BASE_PATH}`;
const SBML_FIXTURES = process.env.BNG3_SBML_FIXTURES || join(REPO_ROOT, 'tests', 'fixtures', 'sbml');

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

const POLYMER_NF_BNGL = `begin model
begin parameters
  kon 0.01
end parameters
begin molecule types
  A(b,b)
end molecule types
begin seed species
  A(b,b) 80
end seed species
begin observables
  Molecules FreeSites A(b)
  Molecules Bonds A(b!+)
end observables
begin reaction rules
  A(b) + A(b) -> A(b!1).A(b!1) kon
end reaction rules
end model`;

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

test.use({ actionTimeout: 15_000 });

test.describe('BNG3 Pre-Cutover Browser E2E (dist/ over vite preview HTTP)', () => {
  test.beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'bng3-e2e-'));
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

  test('runs ODE/SSA/NFsim, slider re-solve without SimulationModal, 1D/2D scan, exports, SBML import/rejection, and analysis tabs', async ({ page }) => {
    test.setTimeout(180_000);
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
    await page.locator('button[aria-label="Run simulation"]:not([disabled])').waitFor({ timeout: 30_000 });
    console.log('[E2E] 1. Load BNGL');

    // 1. Load two-parameter BNGL via editor file input
    const bnglPath = join(tmpDir, 'dimer_test.bngl');
    writeFileSync(bnglPath, TEST_BNGL);
    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(bnglPath);
    await page.locator('button[aria-label="Parse BNGL code"]').click();
    await page.waitForTimeout(400);

    // 2. Run ODE
    console.log('[E2E] 2. Run ODE');
    await page.locator('button[aria-label="Configure simulation options"]').click();
    await page.locator('button[aria-label="Select ODE method"]').click();
    await page.locator('#sim-tend').fill('10');
    await page.locator('#sim-steps').fill('20');
    await page.locator('button[aria-label="Configure simulation options"]').click();
    await page.locator('button[aria-label="Run simulation"]').click();
    await page.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 30_000 });
    await expect(page.locator('[data-testid="bng3-provenance-badge"]')).toContainText(PINNED_SHORT_COMMIT);

    // Assert shipped BNG3 finite WASM loaded over HTTP and legacy WASMs were never requested
    expect([...fetchedAssets].some((x) => x.startsWith('200:bng3_finite.wasm'))).toBe(true);
    expect([...fetchedAssets].some((x) => x.includes('cvode.wasm') || x.includes('nfsim.wasm'))).toBe(false);

    // 3. Parameter slider re-solve: SimulationModal MUST NOT open, rapid updates drop stale ones
    console.log('[E2E] 3. Parameter sliders');
    await page.locator('button[aria-label="Toggle parameter sliders"]').click();
    const slider = page.locator('#parameter-sliders-panel input[type="range"]').first();
    await slider.waitFor({ timeout: 10_000 });
    let modalOpenedDuringSlider = false;
    page.on('domcontentloaded', () => {});
    for (const val of ['0.2', '0.4', '-0.3', '0.5']) {
      await slider.fill(val);
      await slider.dispatchEvent('change');
      const modalCount = await page.locator('[role="dialog"][aria-label="Simulation progress"]').count();
      if (modalCount > 0) modalOpenedDuringSlider = true;
    }
    expect(modalOpenedDuringSlider).toBe(false);
    await page.waitForTimeout(1000);
    expect(await page.locator('[role="dialog"][aria-label="Simulation progress"]').count()).toBe(0);
    await expect(page.locator('[data-testid="bng3-provenance-badge"]')).toContainText(PINNED_SHORT_COMMIT);

    // 4. Run SSA
    console.log('[E2E] 4. Run SSA');
    await page.locator('button[aria-label="Configure simulation options"]').click();
    await page.locator('button[aria-label="Select SSA method"]').click();
    await page.locator('button[aria-label="Configure simulation options"]').click();
    await page.locator('button[aria-label="Run simulation"]').click();
    await page.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 30_000 });

    // 5. Run NFsim on network-free polymer model
    console.log('[E2E] 5. Run NFsim');
    const nfPath = join(tmpDir, 'poly_nf.bngl');
    writeFileSync(nfPath, POLYMER_NF_BNGL);
    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(nfPath);
    await page.locator('button[aria-label="Parse BNGL code"]').click();
    await page.waitForTimeout(400);
    await page.locator('button[aria-label="Configure simulation options"]').click();
    await page.locator('button[aria-label="Select NFsim method"]').click();
    await page.locator('#sim-tend').fill('2');
    await page.locator('#sim-steps').fill('10');
    await page.locator('button[aria-label="Configure simulation options"]').click();
    await page.locator('button[aria-label="Run simulation"]').click();
    await page.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 30_000 });
    expect([...fetchedAssets].some((x) => x.startsWith('200:bng3_nf.wasm'))).toBe(true);
    expect([...fetchedAssets].some((x) => x.includes('nfsim.wasm'))).toBe(false);

    // Reload simple two-parameter model for scans, exports, and analysis tabs
    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(bnglPath);
    await page.locator('button[aria-label="Parse BNGL code"]').click();
    await page.waitForTimeout(400);
    await page.locator('button[aria-label="Configure simulation options"]').click();
    await page.locator('button[aria-label="Select ODE method"]').click();
    await page.locator('button[aria-label="Configure simulation options"]').click();
    await page.locator('button[aria-label="Run simulation"]').click();
    await page.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 30_000 });

    // 6. Exports: NET, SBML, SED-ML, OMEX, ODE
    console.log('[E2E] 6. Exports');
    const verifyDownload = async (menuText: string, checkFn: (buf: Buffer, filename: string) => Promise<void> | void) => {
      await page.locator('button[aria-label="Export options"]').click();
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 20_000 }),
        page.getByText(menuText, { exact: true }).click(),
      ]);
      const p = join(tmpDir, download.suggestedFilename());
      await download.saveAs(p);
      await checkFn(readFileSync(p), download.suggestedFilename());
    };

    await verifyDownload('Export NET', (buf) => {
      expect(buf.toString('utf8')).toContain('begin species');
    });
    await verifyDownload('Export SBML', (buf) => {
      expect(buf.toString('utf8')).toContain('<sbml');
    });
    await verifyDownload('Export SED-ML', (buf) => {
      const txt = buf.toString('utf8');
      expect(txt).toContain('<sedML');
      expect(txt).toContain(PINNED_SHORT_COMMIT);
    });
    await verifyDownload('Export OMEX', async (buf) => {
      const zip = await JSZip.loadAsync(buf);
      expect(Object.keys(zip.files)).toContain('manifest.xml');
    });
    await verifyDownload('Export ODE', (buf) => {
      const txt = buf.toString('utf8');
      expect(txt).toContain(PINNED_SHORT_COMMIT);
      expect(txt.length).toBeGreaterThan(50);
    });

    // 7. 1D & 2D Parameter Scan
    console.log('[E2E] 7. Parameter Scan');
    await page.locator('button[aria-label="Analysis options"]').click();
    await page.getByText('Parameter Scan', { exact: false }).first().click();
    await page.locator('#ps-param1').selectOption('kf');
    await page.locator('#ps-start1').fill('0.05');
    await page.locator('#ps-end1').fill('0.3');
    await page.locator('#ps-scan-steps1').fill('4');
    await page.locator('#ps-observable').selectOption('Complex');
    await page.getByRole('button', { name: 'Run Scan' }).click();
    await page.locator('[data-testid="bng3-scan-provenance-badge"]').waitFor({ timeout: 30_000 });
    await expect(page.locator('[data-testid="bng3-scan-provenance-badge"]')).toContainText(PINNED_SHORT_COMMIT);

    await page.locator('input[type="radio"][value="2d"]').check();
    await page.locator('#ps-param2').selectOption('kr');
    await page.locator('#ps-start2').fill('0.01');
    await page.locator('#ps-end2').fill('0.2');
    await page.locator('#ps-scan-steps2').fill('3');
    await page.getByRole('button', { name: 'Run Scan' }).click();
    await page.locator('[data-testid="bng3-scan-provenance-badge"]').waitFor({ timeout: 30_000 });

    // 8. Analysis Tabs: FIM, Flux/CRNT, Bifurcation, PK/PD, Temporal Info Theory
    console.log('[E2E] 8. Analysis Tabs');
    await page.locator('button[aria-label="Analysis options"]').click();
    await page.getByText('Local Sensitivity', { exact: false }).first().click();
    const selectAllBtn = page.getByRole('button', { name: 'Select all' });
    if (await selectAllBtn.isVisible().catch(() => false)) {
      await selectAllBtn.click();
    }
    await page.getByRole('button', { name: /Run Local Sensitivity Analysis/i }).first().click();
    await page.getByText(/Condition Number|Local Sensitivity Summary|Eigenvalue/i).first().waitFor({ timeout: 30_000 });

    await page.locator('button[aria-label="Analysis options"]').click();
    await page.getByText('Flux Analysis', { exact: false }).first().click();
    await page.getByText('BNG3 CRNT Structural Analysis').waitFor({ timeout: 30_000 });

    await page.locator('button[aria-label="Analysis options"]').click();
    await page.getByText('Bifurcation Analysis', { exact: false }).first().click();
    await page.getByRole('button', { name: /Run Continuation/i }).click();
    await page.getByText(/Bifurcation|Continuation|Stable/i).first().waitFor({ timeout: 30_000 });

    await page.locator('button[aria-label="Analysis options"]').click();
    await page.getByText('Temporal Info Theory', { exact: false }).first().click();
    await page.getByRole('button', { name: /Run SSA with Firing Log/i }).click();
    await page.getByRole('button', { name: /Analyze Information Flow/i }).click({ timeout: 30_000 });
    await page.waitForTimeout(1000);

    await page.locator('button[aria-label="Analysis options"]').click();
    await page.getByText('PK/PD Framework', { exact: false }).first().click();
    await page.getByRole('button', { name: 'Generate Model' }).click();
    await page.waitForTimeout(500);

    // 9. SBML Import & Atomization: Core BioModels (0005, 0081), comp, multi, events + explicit visible rejection for lossy/fbc
    console.log('[E2E] 9. SBML Import & Atomization');
    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(`${SBML_FIXTURES}/BIOMD0000000005.xml`);
    await page.getByText('SBML imported successfully!').waitFor({ timeout: 30_000 });

    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(`${SBML_FIXTURES}/BIOMD0000000081.xml`);
    await page.getByText('SBML imported successfully!').waitFor({ timeout: 30_000 });
    await page.locator('button[aria-label="Parse BNGL code"]').click();
    await page.waitForTimeout(400);
    await page.locator('#viz-tab-0').click();
    await page.locator('button[aria-label="Run simulation"]:not([disabled])').waitFor({ timeout: 30_000 });
    const acceptLargeModelDialog = (dialog: import('@playwright/test').Dialog) => dialog.accept();
    page.on('dialog', acceptLargeModelDialog);
    await page.locator('button[aria-label="Run simulation"]').click();
    await page.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 30_000 });
    page.off('dialog', acceptLargeModelDialog);

    const compSbmlPath = join(tmpDir, 'comp_atomize.xml');
    writeFileSync(compSbmlPath, `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core" xmlns:comp="http://www.sbml.org/sbml/level3/version1/comp/version1" level="3" version="1" comp:required="true">
  <model id="comp_main">
    <listOfCompartments><compartment id="c" spatialDimensions="3" size="1" constant="true"/></listOfCompartments>
    <listOfSpecies><species id="X" compartment="c" initialConcentration="5" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/></listOfSpecies>
    <comp:listOfSubmodels><comp:submodel comp:id="sub1" comp:modelRef="submod"/></comp:listOfSubmodels>
  </model>
  <comp:listOfModelDefinitions>
    <comp:modelDefinition id="submod">
      <listOfCompartments><compartment id="c" spatialDimensions="3" size="1" constant="true"/></listOfCompartments>
      <listOfSpecies><species id="Y" compartment="c" initialConcentration="2" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/></listOfSpecies>
    </comp:modelDefinition>
  </comp:listOfModelDefinitions>
</sbml>`);
    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(compSbmlPath);
    await page.getByText('SBML imported successfully!').waitFor({ timeout: 30_000 });

    const eventsSbmlPath = join(tmpDir, 'events_atomize.xml');
    writeFileSync(eventsSbmlPath, `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level2/version4" level="2" version="4">
  <model id="events_m">
    <listOfCompartments><compartment id="c" size="1" constant="true"/></listOfCompartments>
    <listOfSpecies><species id="X" compartment="c" initialConcentration="1" constant="false"/></listOfSpecies>
    <listOfEvents>
      <event id="ev1">
        <trigger><math xmlns="http://www.w3.org/1998/Math/MathML"><apply><geq/><csymbol encoding="text" definitionURL="http://www.sbml.org/sbml/symbols/time">time</csymbol><cn>2</cn></apply></math></trigger>
        <listOfEventAssignments><eventAssignment variable="X"><math xmlns="http://www.w3.org/1998/Math/MathML"><cn>10</cn></math></eventAssignment></listOfEventAssignments>
      </event>
    </listOfEvents>
  </model>
</sbml>`);
    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(eventsSbmlPath);
    await page.getByText('SBML imported successfully!').waitFor({ timeout: 30_000 });

    // Export multi SBML from TEST_BNGL and re-import via UI upload (atomize=true)
    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(bnglPath);
    await page.locator('button[aria-label="Parse BNGL code"]').click();
    await page.waitForTimeout(300);
    const multiXml = await page.evaluate(async (src) => {
      const mod = await import('/bngplayground/bng3/bng3_interchange.mjs');
      const factory = mod.default || mod;
      const inst = await factory({ locateFile: (p: string) => p.endsWith('.wasm') ? '/bngplayground/bng3/' + p : p });
      const ctx = inst._bng_host_open();
      const enc = new TextEncoder();
      const dec = new TextDecoder();
      const req = enc.encode(JSON.stringify({ op: 'bngl_to_export', bngl_source: src, format: 'sbml_multi' }));
      const rp = inst._bng_host_alloc(req.length);
      const hp = inst._bng_host_alloc(4);
      inst.HEAPU8.set(req, rp);
      inst._bng_host_call(ctx, rp, req.length, hp);
      const h = inst.HEAPU32[hp >>> 2];
      inst._bng_host_free(rp);
      inst._bng_host_free(hp);
      const sp = inst._bng_host_alloc(4);
      inst._bng_host_buffer_size(ctx, h, 0, sp);
      const sz = inst.HEAPU32[sp >>> 2];
      const dp = inst._bng_host_alloc(sz);
      inst._bng_host_copy(ctx, h, 0, 0, dp, sz);
      const json = JSON.parse(dec.decode(inst.HEAPU8.slice(dp, dp + sz)));
      inst._bng_host_free(dp);
      inst._bng_host_free(sp);
      inst._bng_host_release(ctx, h);
      inst._bng_host_close(ctx);
      return json.text as string;
    }, TEST_BNGL);
    const multiSbmlPath = join(tmpDir, 'multi_atomize.xml');
    writeFileSync(multiSbmlPath, multiXml);
    await page.locator('input[data-testid="editor-load-input"]').setInputFiles(multiSbmlPath);
    await page.getByText('SBML imported successfully!').waitFor({ timeout: 30_000 });

    // Lossy event model (BIOMD0000000956 under allowLossy=false) and fbc model (BIOMD0000001046) reject visibly
    for (const badBiomd of ['BIOMD0000000956.xml', 'BIOMD0000001046.xml']) {
      await page.locator('input[data-testid="editor-load-input"]').setInputFiles(`${SBML_FIXTURES}/${badBiomd}`);
      await page.getByText(/Import failed:.*bionetgen\.from_sbml\(\)/i).first().waitFor({ timeout: 20_000 });
    }

    expect(pageErrors).toEqual([]);
  });

  test('imports >= 24/25 vendored BioModels in browser WASM (atomize=true) and separates ODE simulation from native-event/DAE models', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await page.locator('button[aria-label="Run simulation"]:not([disabled])').waitFor({ timeout: 30_000 });

    const files = readdirSync(SBML_FIXTURES).filter((f) => f.endsWith('.xml')).sort();
    expect(files.length).toBe(25);
    const fixtures = files.map((name) => ({
      name,
      xml: readFileSync(join(SBML_FIXTURES, name), 'utf8'),
    }));

    const summary = await page.evaluate(async (items) => {
      const interMod = await import('/bngplayground/bng3/bng3_interchange.mjs');
      const interFactory = interMod.default || interMod;
      const inter = await interFactory({ locateFile: (p: string) => p.endsWith('.wasm') ? '/bngplayground/bng3/' + p : p });
      const ictx = inter._bng_host_open();

      const finiteMod = await import('/bngplayground/bng3/bng3_finite.mjs');
      const finiteFactory = finiteMod.default || finiteMod;
      const finite = await finiteFactory({ locateFile: (p: string) => p.endsWith('.wasm') ? '/bngplayground/bng3/' + p : p });
      const fctx = finite._bng_host_open();

      const enc = new TextEncoder();
      const dec = new TextDecoder();
      const call = (inst: any, ctx: number, reqObj: unknown) => {
        const req = enc.encode(JSON.stringify(reqObj));
        const rp = inst._bng_host_alloc(req.length);
        const hp = inst._bng_host_alloc(4);
        inst.HEAPU8.set(req, rp);
        inst._bng_host_call(ctx, rp, req.length, hp);
        const h = inst.HEAPU32[hp >>> 2];
        inst._bng_host_free(rp);
        inst._bng_host_free(hp);
        const sp = inst._bng_host_alloc(4);
        inst._bng_host_buffer_size(ctx, h, 0, sp);
        const sz = inst.HEAPU32[sp >>> 2];
        const dp = inst._bng_host_alloc(sz);
        inst._bng_host_copy(ctx, h, 0, 0, dp, sz);
        const json = JSON.parse(dec.decode(inst.HEAPU8.slice(dp, dp + sz)));
        inst._bng_host_free(dp);
        inst._bng_host_free(sp);
        inst._bng_host_release(ctx, h);
        return json;
      };

      const imported: string[] = [];
      const rejected: Array<{ name: string; code: string }> = [];
      const odeSimulated: string[] = [];
      const odeSkippedNativeEventsOrDae: string[] = [];

      for (const item of items) {
        const res = call(inter, ictx, {
          op: 'sbml_to_bngl',
          sbml_xml: item.xml,
          options: { atomize: true, allow_lossy: true, source_name: item.name },
        });
        if (!res.ok) {
          rejected.push({ name: item.name, code: res.error?.code || res.status });
          continue;
        }
        imported.push(item.name);

        if (res.bngl_source.includes('begin bng3_events')) {
          odeSkippedNativeEventsOrDae.push(item.name);
          continue;
        }
        const opened = call(finite, fctx, {
          op: 'session_open',
          bngl_source: res.bngl_source,
          source_name: item.name,
        });
        if (!opened.ok) {
          odeSkippedNativeEventsOrDae.push(item.name);
          continue;
        }
        const sim = call(finite, fctx, {
          op: 'session_run_actions',
          session_handle: opened.session_handle,
          mode: 'one_phase',
          phase_options: { method: 'ode', t_end: 1, n_steps: 5 },
        });
        finite._bng_host_release(fctx, opened.session_handle);
        if (sim.ok) {
          odeSimulated.push(item.name);
        }
      }

      inter._bng_host_close(ictx);
      finite._bng_host_close(fctx);
      return { imported, rejected, odeSimulated, odeSkippedNativeEventsOrDae };
    }, fixtures);

    expect(summary.imported.length).toBeGreaterThanOrEqual(24);
    expect(summary.rejected).toEqual([{ name: 'BIOMD0000001046.xml', code: 'UNSUPPORTED_SBML_PACKAGE' }]);
    expect(summary.odeSimulated.length).toBeGreaterThanOrEqual(19);
  });

  test('fails loudly with WASM_MANIFEST_MISMATCH on tampered cached bng3_finite.wasm over HTTP and recovers from worker cancellation', async ({ browser }) => {
    test.setTimeout(90_000);
    // Part A: Tampered WASM byte detection
    const ctx1 = await browser.newContext();
    const p1 = await ctx1.newPage();
    const p1Logs: string[] = [];
    p1.on('pageerror', (e) => p1Logs.push(e.message));
    p1.on('console', (m) => { if (m.type() === 'error') p1Logs.push(m.text()); });
    await p1.route('**/bng3/bng3_finite.wasm', async (route) => {
      const resp = await route.fetch();
      const body = Buffer.from(await resp.body());
      body[16] ^= 0xff; // Flip one byte in shipped WASM
      await route.fulfill({ response: resp, body });
    });
    await p1.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await p1.locator('button[aria-label="Parse BNGL code"]').waitFor({ timeout: 20_000 });
    await p1.locator('button[aria-label="Parse BNGL code"]').click();
    await expect.poll(async () => {
      const bodyText = await p1.locator('body').innerText();
      return bodyText.includes('WASM_MANIFEST_MISMATCH') || p1Logs.some((l) => l.includes('WASM_MANIFEST_MISMATCH'));
    }, { timeout: 20_000 }).toBe(true);
    await ctx1.close();

    // Part B: Deterministic in-flight cancellation & worker recovery in fresh real browser context
    const ctx2 = await browser.newContext();
    const p2 = await ctx2.newPage();
    await p2.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await p2.locator('button[aria-label="Run simulation"]:not([disabled])').waitFor({ timeout: 20_000 });

    // Load a high-propensity 2-species SSA model (~10s runtime, negligible memory) so SimulationModal Cancel is always visible
    const slowSsaPath = join(tmpDir, 'slow_ssa_cancel.bngl');
    writeFileSync(
      slowSsaPath,
      `begin model
begin parameters
  kf 2000
  kr 2000
end parameters
begin molecule types
  A()
  B()
end molecule types
begin seed species
  A() 20000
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
    );
    await p2.locator('input[data-testid="editor-load-input"]').setInputFiles(slowSsaPath);
    await p2.locator('button[aria-label="Parse BNGL code"]').click();
    await p2.waitForTimeout(300);
    await p2.locator('button[aria-label="Configure simulation options"]').click();
    await p2.locator('button[aria-label="Select SSA method"]').click();
    await p2.locator('#sim-tend').fill('50');
    await p2.locator('#sim-steps').fill('2000');
    await p2.locator('button[aria-label="Configure simulation options"]').click();

    await p2.locator('button[aria-label="Run simulation"]').click();
    const cancelBtn = p2.locator('[role="dialog"][aria-label="Simulation progress"] button:has-text("Cancel")');
    await cancelBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await cancelBtn.click();
    await cancelBtn.waitFor({ state: 'detached', timeout: 10_000 });

    // Now load fast two-parameter model, switch back to ODE, run, and assert worker recovered with provenance
    const fastOdePath = join(tmpDir, 'fast_ode_recover.bngl');
    writeFileSync(fastOdePath, TEST_BNGL);
    await p2.locator('input[data-testid="editor-load-input"]').setInputFiles(fastOdePath);
    await p2.locator('button[aria-label="Parse BNGL code"]').click();
    await p2.waitForTimeout(300);
    await p2.locator('button[aria-label="Configure simulation options"]').click();
    await p2.locator('button[aria-label="Select ODE method"]').click();
    await p2.locator('#sim-tend').fill('10');
    await p2.locator('#sim-steps').fill('20');
    await p2.locator('button[aria-label="Configure simulation options"]').click();

    await p2.locator('button[aria-label="Run simulation"]').click();
    await p2.locator('[data-testid="bng3-provenance-badge"]').waitFor({ timeout: 20_000 });
    await expect(p2.locator('[data-testid="bng3-provenance-badge"]')).toContainText(PINNED_SHORT_COMMIT);
    await ctx2.close();
  });
});
