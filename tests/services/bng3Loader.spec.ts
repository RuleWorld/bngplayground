import { afterEach, describe, expect, it } from 'vitest';
import {
  BNG_HOST_ABI_VERSION,
  getPinnedBng3Manifest,
  resetBng3Loaders,
  setBng3Manifest,
  setBng3ModuleFactoryOverride,
  getBng3Client,
  inspectAndValidateWithBng3,
  generateNetworkWithBng3,
  runFiniteActionsWithBng3,
  evalObservableWithBng3,
  parameterScanWithBng3,
  exportTextWithBng3,
  runNfWithBng3,
} from '../../services/bng3Loader';

const SIMPLE_BNGL = `begin model
begin parameters
  kf 0.1
  kr 0.01
  A0 100
end parameters
begin molecule types
  A(b)
  B(a)
end molecule types
begin species
  A(b) A0
  B(a) 50
end species
begin observables
  Molecules FreeA A(b)
  Molecules Complex A(b!1).B(a!1)
end observables
begin reaction rules
  A(b) + B(a) <-> A(b!1).B(a!1) kf, kr
end reaction rules
end model`;

describe('services/bng3Loader (PR-P1 real WASM + manifest verification)', () => {
  afterEach(() => {
    setBng3ModuleFactoryOverride('bng3_finite', null);
    setBng3ModuleFactoryOverride('bng3_nf', null);
    setBng3Manifest(null);
    resetBng3Loaders();
  });

  it('verifies pinned manifest commit, abi_version, and file SHA-256 digests for bng3_finite and bng3_nf', async () => {
    const manifest = getPinnedBng3Manifest();
    expect(manifest.abi_version).toBe(BNG_HOST_ABI_VERSION);
    expect(manifest.modules.bng3_finite?.wasm.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.modules.bng3_nf?.wasm.sha256).toMatch(/^[0-9a-f]{64}$/);

    const finite = await getBng3Client('bng3_finite');
    const nf = await getBng3Client('bng3_nf');
    expect(finite.hello().bng3_commit).toBe(manifest.bng3_commit);
    expect(nf.hello().bng3_commit).toBe(manifest.bng3_commit);
  });

  it('fails loudly with WASM_MANIFEST_MISMATCH on mismatched commit or artifact digest', async () => {
    const pinned = getPinnedBng3Manifest();

    await expect(
      getBng3Client('bng3_finite', {
        manifest: {
          ...pinned,
          bng3_commit: 'deadbeef00000000000000000000000000000000',
        },
      }),
    ).rejects.toThrow(/WASM_MANIFEST_MISMATCH/);

    await expect(
      getBng3Client('bng3_finite', {
        manifest: {
          ...pinned,
          modules: {
            ...pinned.modules,
            bng3_finite: {
              ...pinned.modules.bng3_finite!,
              wasm: {
                ...pinned.modules.bng3_finite!.wasm,
                sha256: '0'.repeat(64),
              },
            },
          },
        },
      }),
    ).rejects.toThrow(/WASM_MANIFEST_MISMATCH/);
  });

  it('runs session_open, session_validate, session_generate_network, session_eval_observable, and session_export_text on real bng3_finite', async () => {
    const { open, validate } = await inspectAndValidateWithBng3(SIMPLE_BNGL, 'simple.bngl');
    expect(open.valid).toBe(true);
    expect(open.parameters?.map((p) => p.name)).toContain('kf');
    expect(validate.network_backend_supported).toBe(true);
    expect(validate.nf_backend_supported).toBe(true);

    const net = await generateNetworkWithBng3({ bnglSource: SIMPLE_BNGL });
    expect(net.species_count).toBe(3);
    expect(net.reaction_count).toBe(2);

    const evalRes = await evalObservableWithBng3({
      bnglSource: SIMPLE_BNGL,
      pattern: 'A(b)',
      observableType: 'Molecules',
    });
    expect(evalRes.value).toBe(100);
    expect(evalRes.matching_species_count).toBe(1);
    expect(evalRes.matching_species_weights).toEqual([1]);

    const cm = await exportTextWithBng3({ bnglSource: SIMPLE_BNGL, format: 'contactmap' });
    expect(cm.length).toBeGreaterThan(20);
  });

  it('runs ODE, SSA (with binary firing_log), 1D/2D parameter scans, and NFsim on real WASMs', async () => {
    const ode = await runFiniteActionsWithBng3({
      bnglSource: SIMPLE_BNGL,
      mode: 'one_phase',
      phaseOptions: { method: 'ode', solver: 'cvode', t_end: 1, n_steps: 10 },
      includeSpeciesData: true,
    });
    expect(ode.data).toHaveLength(11);
    expect(ode.speciesData).toHaveLength(11);
    expect(ode.provenance?.fallback_used).toBe(false);

    const ssa = await runFiniteActionsWithBng3({
      bnglSource: SIMPLE_BNGL,
      mode: 'one_phase',
      phaseOptions: { method: 'ssa', t_end: 0.5, n_steps: 5, seed: 42 },
      recordFirings: true,
      maxFiringEvents: 5000,
    });
    expect(ssa.data).toHaveLength(6);
    expect(ssa.firingLog && ssa.firingLog.length).toBeGreaterThan(0);

    const scan1d = await parameterScanWithBng3({
      bnglSource: SIMPLE_BNGL,
      parameters: [{ name: 'kf', values: [0.05, 0.1, 0.2] }],
      mode: 'one_phase',
      phaseOptions: { method: 'ode', solver: 'cvode', t_end: 1, n_steps: 10 },
    });
    expect(scan1d.dimensions).toBe(1);
    expect(scan1d.oneD?.values).toHaveLength(3);

    const scan2d = await parameterScanWithBng3({
      bnglSource: SIMPLE_BNGL,
      parameters: [
        { name: 'kf', values: [0.05, 0.1] },
        { name: 'kr', values: [0.01, 0.02] },
      ],
      mode: 'one_phase',
      phaseOptions: { method: 'ode', solver: 'cvode', t_end: 1, n_steps: 10 },
    });
    expect(scan2d.dimensions).toBe(2);
    expect(scan2d.twoD?.grid.Complex).toHaveLength(2);
    expect(scan2d.twoD?.grid.Complex[0]).toHaveLength(2);

    const nf = await runNfWithBng3({
      bngl_source: SIMPLE_BNGL,
      t_end: 0.5,
      n_steps: 5,
      seed: 42,
    });
    expect(nf.data).toHaveLength(6);
    expect(nf.provenance?.network_free).toBe(true);
    expect(nf.provenance?.xml_bypassed).toBe(true);
    expect(nf.provenance?.fallback_used).toBe(false);
  });
});
