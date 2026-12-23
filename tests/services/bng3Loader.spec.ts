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
  sbmlToBnglWithBng3,
  bnglToExportWithBng3,
  analyzeWithBng3,
  Bng3UnsupportedSbmlError,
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
    setBng3ModuleFactoryOverride('bng3_interchange', null);
    setBng3Manifest(null);
    resetBng3Loaders();
  });

  it('verifies pinned manifest commit, emsdk pin, abi_version, and file SHA-256 digests for bng3_finite and bng3_nf', async () => {
    const manifest = getPinnedBng3Manifest();
    expect(manifest.bng3_commit).toMatch(/^[0-9a-f]{40}$/);
    expect(manifest.ci_emsdk_pin).toBe('6.0.10');
    if (process.env.CI) {
      expect(manifest.emsdk_version.replace(/-git$/, '')).toBe(manifest.ci_emsdk_pin);
    } else {
      expect(manifest.emsdk_version).toBeTruthy();
    }
    expect(manifest.abi_version).toBe(BNG_HOST_ABI_VERSION);
    expect(manifest.modules.bng3_finite?.wasm.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.modules.bng3_nf?.wasm.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.modules.bng3_interchange?.wasm.sha256).toMatch(/^[0-9a-f]{64}$/);

    const finite = await getBng3Client('bng3_finite');
    const nf = await getBng3Client('bng3_nf');
    const interchange = await getBng3Client('bng3_interchange');
    expect(finite.hello().bng3_commit).toBe(manifest.bng3_commit);
    expect(nf.hello().bng3_commit).toBe(manifest.bng3_commit);
    expect(interchange.hello().bng3_commit).toBe(manifest.bng3_commit);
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
    expect(scan2d.provenance.bng3_commit).toBe(getPinnedBng3Manifest().bng3_commit);

    const nf = await runNfWithBng3({
      bngl_source: SIMPLE_BNGL,
      t_end: 0.5,
      n_steps: 5,
      seed: 42,
    });
    expect(nf.data).toHaveLength(6);
    expect(nf.provenance?.bng3_commit).toBe(getPinnedBng3Manifest().bng3_commit);
    expect(nf.provenance?.abi_version).toBe(BNG_HOST_ABI_VERSION);
    expect(nf.provenance?.network_free).toBe(true);
    expect(nf.provenance?.xml_bypassed).toBe(true);
    expect(nf.provenance?.fallback_used).toBe(false);
  });

  it('verifies bng3_interchange manifest + executes export, SBML round-trip, unsupported SBML refusal, JSON graphs, and analyze ops', async () => {
    const manifest = getPinnedBng3Manifest();
    expect(manifest.modules.bng3_interchange?.js.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.modules.bng3_interchange?.wasm.sha256).toMatch(/^[0-9a-f]{64}$/);

    const cmJson = await exportTextWithBng3({
      bnglSource: SIMPLE_BNGL,
      format: 'contactmap',
      outputFormat: 'json',
    });
    const cm = JSON.parse(cmJson);
    expect(Array.isArray(cm.nodes)).toBe(true);
    expect(Array.isArray(cm.edges)).toBe(true);

    const sbmlExport = await bnglToExportWithBng3({ bnglSource: SIMPLE_BNGL, format: 'sbml' });
    expect(sbmlExport.text).toContain('<sbml');
    expect(sbmlExport.provenance.bng3_commit).toBe(manifest.bng3_commit);

    const omexExport = await bnglToExportWithBng3({ bnglSource: SIMPLE_BNGL, format: 'omex' });
    expect(omexExport.files.map((f) => f.path)).toEqual(
      expect.arrayContaining(['manifest.xml', 'model.bngl', 'experiment.sedml']),
    );

    const imported = await sbmlToBnglWithBng3({ sbmlXml: sbmlExport.text, atomize: false });
    expect(imported.bnglSource).toContain('begin model');
    expect(imported.bnglSource).toContain('begin reaction rules');

    const importedAtomized = await sbmlToBnglWithBng3({
      sbmlXml: sbmlExport.text,
      atomize: true,
      sourceName: 'simple_atomized.sbml',
      bng2Dialect: false,
      replaceLocParams: true,
    });
    expect(importedAtomized.bnglSource).toContain('begin molecule types');
    expect(importedAtomized.bnglSource).toContain('begin reaction rules');

    const compSbml = `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core" xmlns:comp="http://www.sbml.org/sbml/level3/version1/comp/version1" level="3" version="1" comp:required="true">
  <model id="main">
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
</sbml>`;
    const compImported = await sbmlToBnglWithBng3({ sbmlXml: compSbml, atomize: true });
    expect(compImported.bnglSource).toContain('begin model');
    expect(compImported.bnglSource).toContain('sub1__Y');

    const multiExport = await bnglToExportWithBng3({ bnglSource: SIMPLE_BNGL, format: 'sbml_multi' });
    const multiImported = await sbmlToBnglWithBng3({ sbmlXml: multiExport.text, atomize: true });
    expect(multiImported.bnglSource).toContain('begin molecule types');
    expect(multiImported.bnglSource).toContain('begin reaction rules');

    const fbcSbml = `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level3/version1/core"
      xmlns:fbc="http://www.sbml.org/sbml/level3/version1/fbc/version2"
      level="3" version="1" fbc:required="false">
  <model id="fbc_m" fbc:strict="true">
    <listOfCompartments><compartment id="c" spatialDimensions="3" size="1" constant="true"/></listOfCompartments>
    <listOfSpecies><species id="X" compartment="c" initialConcentration="1" hasOnlySubstanceUnits="false" boundaryCondition="false" constant="false"/></listOfSpecies>
    <fbc:listOfObjectives fbc:activeObjective="obj">
      <fbc:objective fbc:id="obj" fbc:type="maximize"/>
    </fbc:listOfObjectives>
  </model>
</sbml>`;
    await expect(sbmlToBnglWithBng3({ sbmlXml: fbcSbml })).rejects.toMatchObject({
      name: 'Bng3UnsupportedSbmlError',
      code: 'UNSUPPORTED_SBML_PACKAGE',
      nativeRouteHint: 'bionetgen.from_sbml()',
      unsupportedPackages: ['fbc'],
    });
    expect(Bng3UnsupportedSbmlError).toBeTypeOf('function');

    const crnt = await analyzeWithBng3({ analysis: 'crnt', bnglSource: SIMPLE_BNGL });
    expect(crnt.result.deficiency).toBe(0);
    expect(crnt.provenance.bng3_commit).toBe(manifest.bng3_commit);

    const metrics = await analyzeWithBng3({ analysis: 'network_metrics', bnglSource: SIMPLE_BNGL });
    expect(metrics.result.numNodes).toBeGreaterThanOrEqual(3);

    const nca = await analyzeWithBng3({
      analysis: 'nca',
      options: { times: [0, 1, 2, 4, 8], concentrations: [10, 8, 5, 2, 0.5], dose: 10 },
    });
    expect(nca.result.cmax).toBe(10);
  });

  it('executes upstream ODE zero-start rootfinder and NFsim symmetric FunctionProduct regressions in emsdk 6.0.10 WASM', async () => {
    const odeZeroStart = `begin model
begin parameters
  offset 50
end parameters
begin molecule types
  Voice()
  Cos()
  Clock()
end molecule types
begin seed species
  Voice() 50
  Cos() 75
  Clock() 0
end seed species
begin observables
  Molecules Voice1 Voice()
  Molecules V1c Cos()
  Molecules ObsTime Clock()
end observables
begin functions
  freq1() = if(ObsTime < 1.0, 2.0, 4.0)
  dv1() = freq1() * (V1c - offset)
  dc1() = -freq1() * (Voice1 - offset)
end functions
begin reaction rules
  0 -> Clock() 1
  0 -> Voice() dv1()
  0 -> Cos() dc1()
end reaction rules
end model`;
    const odeRes = await runFiniteActionsWithBng3({
      bnglSource: odeZeroStart,
      mode: 'one_phase',
      phaseOptions: { method: 'ode', t_end: 2.0, n_steps: 20, atol: 1e-8, rtol: 1e-8 },
    });
    expect(odeRes.data.length).toBe(21);
    expect(odeRes.data[20].time).toBeCloseTo(2.0, 6);
    // Analytic: phi(2) = 2*1 + 4*1 = 6 rad => Voice1 = 50 + 25*sin(6)
    expect(odeRes.data[20].Voice1).toBeCloseTo(50 + 25 * Math.sin(6), 3);

    const nfSymFuncProd = `begin model
begin parameters
  kpx 0.05
  km 0.1
end parameters
begin molecule types
  L(s,s)
  R(s,s)
end molecule types
begin seed species
  L(s,s) 40
  R(s,s) 40
end seed species
begin observables
  Molecules Bonds L(s!1).R(s!1)
end observables
begin functions
  mob(x) = 1 / (1 + Bonds)
end functions
begin reaction rules
  %x:L(s) + %y:R(s) -> %x:L(s!1).%y:R(s!1) FunctionProduct("kpx*mob(x)", "(0.5+0.5*mob(y))")
  L(s!1).R(s!1) -> L(s) + R(s) km
end reaction rules
end model`;
    const nfRes = await runNfWithBng3({
      bngl_source: nfSymFuncProd,
      t_end: 1.0,
      n_steps: 10,
      seed: 42,
    });
    expect(nfRes.provenance?.network_free).toBe(true);
    expect(nfRes.provenance?.engine_core).toBe('nfcore');
    expect(nfRes.data.length).toBe(11);
    expect(nfRes.data[10].Bonds).toBeGreaterThan(0);
  });

  it('executes network-free simulation via NFnext in bng3_nf WASM (explicit and auto)', async () => {
    const satModel = `begin model
begin parameters
  kcat 2.0
  Km 25.0
end parameters
begin molecule types
  S()
  P()
end molecule types
begin seed species
  S() 100
  P() 0
end seed species
begin observables
  Molecules St S()
  Molecules Pt P()
end observables
begin reaction rules
  S() -> P() Sat(kcat, Km)
end reaction rules
end model`;
    const nfnextRes = await runNfWithBng3({
      bngl_source: satModel,
      engine: 'nfnext',
      t_end: 2.0,
      n_steps: 4,
      seed: 42,
      equil: 0.2,
    });
    expect(nfnextRes.provenance?.network_free).toBe(true);
    expect(nfnextRes.provenance?.engine_core).toBe('nfnext');
    expect(nfnextRes.data.length).toBe(5);
    for (const row of nfnextRes.data) {
      expect(row.St + row.Pt).toBe(100);
    }

    const autoRes = await runNfWithBng3({
      bngl_source: satModel,
      engine: 'auto',
      t_end: 1.0,
      n_steps: 2,
      seed: 7,
    });
    expect(autoRes.provenance?.engine_core).toBe('nfnext');
    expect(autoRes.data.length).toBe(3);
  });
});
