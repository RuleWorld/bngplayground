import { describe, expect, it } from 'vitest';
import {
  assertSupportedMcpSolver,
  bng3NodeAnalyze,
  bng3NodeInterchangeExport,
  bng3NodeSimulate,
  loadPinnedMcpManifest,
} from '../src/bng3NodeClient.js';
import { handleSimulate } from '../src/handlers/simulate.js';
import { handleParameterScan } from '../src/handlers/parameterScan.js';
import { handleExportOmex } from '../src/handlers/exportOmex.js';

const SIMPLE_MODEL = `begin model
begin parameters
  kf 0.1
  kr 0.01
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

describe('bng3NodeClient offline WASM compat layer', () => {
  it('loads and verifies pinned bng3-wasm-manifest.json in Node', async () => {
    const manifest = await loadPinnedMcpManifest();
    expect(manifest.modules.bng3_finite?.js.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.modules.bng3_nf?.wasm.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.modules.bng3_interchange?.wasm.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects retired legacy solvers explicitly in simulate and parameter_scan', async () => {
    expect(() => assertSupportedMcpSolver('rosenbrock23')).toThrow('UNSUPPORTED_LEGACY_SOLVER');
    expect(() => assertSupportedMcpSolver('rk45')).toThrow('UNSUPPORTED_LEGACY_SOLVER');
    expect(() => assertSupportedMcpSolver('webgpu_rk4')).toThrow('UNSUPPORTED_LEGACY_SOLVER');

    const scanRes = await handleParameterScan({
      code: SIMPLE_MODEL,
      parameter: 'kf',
      start: 0.05,
      end: 0.2,
      steps: 3,
      solver: 'rk45',
    });
    expect((scanRes.structuredContent as { code: string }).code).toBe('UNSUPPORTED_LEGACY_SOLVER');
  });

  it('runs method="nf" directly through bng3_nf without SSA fallback', async () => {
    const res = await handleSimulate({
      code: SIMPLE_MODEL,
      method: 'nf',
      t_end: 0.5,
      n_steps: 5,
      seed: 123,
    });
    expect(res.isError).not.toBe(true);
    const body = res.structuredContent as {
      data: Array<Record<string, number>>;
      provenance: { network_free: boolean; xml_bypassed: boolean; fallback_used: boolean };
    };
    expect(body.data).toHaveLength(6);
    expect(body.provenance.network_free).toBe(true);
    expect(body.provenance.xml_bypassed).toBe(true);
    expect(body.provenance.fallback_used).toBe(false);
  });

  it('exports OMEX archives and runs CRNT analysis offline via bng3_interchange', async () => {
    const omex = await handleExportOmex({ code: SIMPLE_MODEL, model_name: 'test_omex' });
    const omexBody = omex.structuredContent as { archive_base64: string; contents: string[] };
    expect(omexBody.archive_base64.length).toBeGreaterThan(100);
    expect(omexBody.contents).toContain('experiment.sedml');

    const sbml = await bng3NodeInterchangeExport(SIMPLE_MODEL, 'sbml');
    expect(sbml.text).toContain('<sbml');

    const crnt = await bng3NodeAnalyze('crnt', SIMPLE_MODEL);
    expect(crnt.deficiency).toBe(0);

    const ode = await bng3NodeSimulate(SIMPLE_MODEL, { method: 'ode', t_end: 1, n_steps: 5 });
    expect(ode.data).toHaveLength(6);
  });
});
