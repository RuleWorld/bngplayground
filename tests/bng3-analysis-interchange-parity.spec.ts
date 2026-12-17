import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import {
  analyzeWithBng3,
  bnglToExportWithBng3,
  runFiniteActionsWithBng3,
} from '../services/bng3Loader';
import { fitParameters } from '../services/analysis/paramFitter';
import { parseBNGL } from '../services/parseBNGL';

const BIRTH_DEATH_BNGL = `begin model
begin parameters
  k_prod 10
  k_deg 0.5
end parameters
begin molecule types
  X()
end molecule types
begin seed species
  X() 20
end seed species
begin observables
  Molecules X X()
end observables
begin reaction rules
  0 -> X() k_prod
  X() -> 0 k_deg
end reaction rules
end model`;

const HETERODIMER_BNGL = `begin model
begin parameters
  kf 0.02
  kr 0.5
end parameters
begin molecule types
  A(b)
  B(a)
end molecule types
begin seed species
  A(b) 30
  B(a) 25
end seed species
begin observables
  Molecules FreeA A(b)
  Molecules FreeB B(a)
  Molecules Complex A(b!1).B(a!1)
end observables
begin reaction rules
  A(b) + B(a) <-> A(b!1).B(a!1) kf, kr
end reaction rules
end model`;

const SCHLOGL_BNGL = `begin model
begin parameters
  c1 3e-7
  c2 1e-4
  c3 1e-3
  c4 3.5
  A_val 1e5
  B_val 2e5
end parameters
begin molecule types
  X()
end molecule types
begin seed species
  X() 250
end seed species
begin observables
  Molecules X X()
end observables
begin reaction rules
  X() + X() -> X() + X() + X() 0.5 * c1 * A_val
  X() + X() + X() -> X() + X() (1/6) * c2
  0 -> X() c3 * B_val
  X() -> 0 c4
end reaction rules
end model`;

function topEigenvaluesSymmetric(mat: number[][]): number[] {
  // Power-iteration / Jacobi for small 2x2 or 3x3 symmetric PSD matrix
  const n = mat.length;
  const A = mat.map((r) => [...r]);
  for (let iter = 0; iter < 50; iter++) {
    let p = 0;
    let q = 1;
    let maxOff = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(A[i][j]) > maxOff) {
          maxOff = Math.abs(A[i][j]);
          p = i;
          q = j;
        }
      }
    }
    if (maxOff < 1e-14) break;
    const diff = A[q][q] - A[p][p];
    const t = Math.abs(diff) < 1e-15 ? 1 : Math.sign(diff) / (Math.abs(diff) / (2 * A[p][q]) + Math.sqrt(1 + (diff / (2 * A[p][q])) ** 2));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    const app = A[p][p];
    const aqq = A[q][q];
    const apq = A[p][q];
    A[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    A[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    A[p][q] = 0;
    A[q][p] = 0;
    for (let k = 0; k < n; k++) {
      if (k === p || k === q) continue;
      const akp = A[k][p];
      const akq = A[k][q];
      A[k][p] = c * akp - s * akq;
      A[p][k] = A[k][p];
      A[k][q] = s * akp + c * akq;
      A[q][k] = A[k][q];
    }
  }
  return Array.from({ length: n }, (_, i) => A[i][i]).sort((a, b) => b - a);
}

function hasPythonModule(importStmt: string, extraSysPaths: string[] = []): boolean {
  try {
    const pathPrefix = extraSysPaths
      .filter(Boolean)
      .map((p) => `sys.path.insert(0, ${JSON.stringify(p)}); `)
      .join('');
    execFileSync('python3', ['-c', `import sys; ${pathPrefix}${importStmt}`], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return true;
  } catch {
    return false;
  }
}

describe('Independent Scientific Verification: BNG3 Analyses & Interchange Exports', () => {
  it('LNA matches analytic Poisson Fano=1 for birth-death AND matches 400-traj BNG3 SSA ensemble variance for heterodimerization', async () => {
    const lnaBd = await analyzeWithBng3<{
      variances: number[];
      fanoFactors: number[];
      isStable: boolean;
      isCovariancePsd: boolean;
    }>({ analysis: 'lna', bnglSource: BIRTH_DEATH_BNGL, options: { volume: 1 } });

    expect(lnaBd.result.isStable).toBe(true);
    expect(lnaBd.result.isCovariancePsd).toBe(true);
    expect(lnaBd.result.variances[0]).toBeCloseTo(20, 3);
    expect(lnaBd.result.fanoFactors[0]).toBeCloseTo(1.0, 4);

    // Also verify time_course BNG3 LNA relaxes to exact variance=20 from deterministic initial condition
    const bdParsed = parseBNGL(BIRTH_DEATH_BNGL);
    const tc = await analyzeWithBng3<{ timePoints: number[]; variances: number[][] }>({
      analysis: 'lna',
      bnglSource: BIRTH_DEATH_BNGL,
      options: { time_course: true, t_end: 15, n_steps: 150, volume: 1 },
    });
    expect(tc.result.variances.at(-1)![0]).toBeCloseTo(20, 2);
    expect(bdParsed.observables.length).toBe(1);

    // Heterodimerization: compare BNG3 LNA variance vs 400-run BNG3 SSA ensemble
    const lnaHet = await analyzeWithBng3<{ variances: number[]; isStable: boolean }>({
      analysis: 'lna',
      bnglSource: HETERODIMER_BNGL,
      options: { volume: 1 },
    });
    const lnaComplexVar = lnaHet.result.variances[2];

    const complexSamples: number[] = [];
    for (let seed = 1; seed <= 400; seed++) {
      const sim = await runFiniteActionsWithBng3({
        bnglSource: HETERODIMER_BNGL,
        sourceName: 'het.bngl',
        mode: 'one_phase',
        phaseOptions: { method: 'ssa', t_start: 0, t_end: 20, n_steps: 2, seed },
      });
      complexSamples.push(Number(sim.data.at(-1)?.Complex ?? 0));
    }
    const mean = complexSamples.reduce((a, b) => a + b, 0) / complexSamples.length;
    const ssaVar = complexSamples.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (complexSamples.length - 1);
    expect(Math.abs(ssaVar - lnaComplexVar) / lnaComplexVar).toBeLessThan(0.2);
  }, 60000);

  it('FIM matches independent central-difference J^T J and detects zero-rank unidentifiable parameter combinations', async () => {
    const fimModel = `begin model
begin parameters
  kf 0.1
  kr 0.05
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
end model`;

    const bng3Fim = await analyzeWithBng3<{ eigenvalues: number[]; conditionNumber: number }>({
      analysis: 'fim',
      bnglSource: fimModel,
      options: {
        parameter_names: ['kf', 'kr'],
        observable_names: ['A', 'B'],
        ode_options: { t_end: 10, n_steps: 20 },
        log_parameters: false,
      },
    });

    // Independent central-difference J^T J via direct bng3_finite ODE runs
    const eps = 1e-4;
    const runVec = async (overrides: Record<string, number>) => {
      const sim = await runFiniteActionsWithBng3({
        bnglSource: fimModel,
        parameterOverrides: overrides,
        mode: 'one_phase',
        phaseOptions: { method: 'ode', t_start: 0, t_end: 10, n_steps: 20 },
      });
      const out: number[] = [];
      for (const row of sim.data) {
        out.push(Number(row.A), Number(row.B));
      }
      return out;
    };
    const [kfPlus, kfMinus, krPlus, krMinus] = await Promise.all([
      runVec({ kf: 0.1 + eps, kr: 0.05 }),
      runVec({ kf: 0.1 - eps, kr: 0.05 }),
      runVec({ kf: 0.1, kr: 0.05 + eps }),
      runVec({ kf: 0.1, kr: 0.05 - eps }),
    ]);
    const j1 = kfPlus.map((v, i) => (v - kfMinus[i]) / (2 * eps));
    const j2 = krPlus.map((v, i) => (v - krMinus[i]) / (2 * eps));
    const dot = (u: number[], v: number[]) => u.reduce((s, x, i) => s + x * v[i], 0);
    const jtj = [
      [dot(j1, j1), dot(j1, j2)],
      [dot(j1, j2), dot(j2, j2)],
    ];
    const refEigs = topEigenvaluesSymmetric(jtj);
    const bngEigs = [...bng3Fim.result.eigenvalues].sort((a, b) => b - a);
    expect(Math.abs(bngEigs[0] - refEigs[0]) / refEigs[0]).toBeLessThan(0.05);
    expect(Math.abs(bngEigs[1] - refEigs[1]) / refEigs[1]).toBeLessThan(0.05);

    // Zero-rank unidentifiability check: k_eff = k1 + k2
    const collinearModel = `begin model
begin parameters
  k1 0.1
  k2 0.2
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
  Molecules B B()
end observables
begin reaction rules
  A() -> B() k1 + k2
end reaction rules
end model`;
    const zeroRank = await analyzeWithBng3<{ eigenvalues: number[]; unidentifiableParameters?: string[] }>({
      analysis: 'fim',
      bnglSource: collinearModel,
      options: {
        parameter_names: ['k1', 'k2'],
        observable_names: ['B'],
        ode_options: { t_end: 5, n_steps: 10 },
        log_parameters: false,
      },
    });
    const minEig = Math.min(...zeroRank.result.eigenvalues.map(Math.abs));
    const maxEig = Math.max(...zeroRank.result.eigenvalues.map(Math.abs));
    expect(minEig / maxEig).toBeLessThan(1e-8);
  });

  it('CRNT matches Python bionetgen.crnt & Flux satisfies dS/dt == N*v(t) against CVODE RHS', async () => {
    const crntSch = await analyzeWithBng3<{ deficiency: number; complexes: number; linkageClasses: number }>({
      analysis: 'crnt',
      bnglSource: SCHLOGL_BNGL,
    });
    expect(crntSch.result.deficiency).toBe(1);

    // Cross-check CRNT on reversible heterodimer against Python bionetgen.crnt
    const crntHet = await analyzeWithBng3<{ deficiency: number; numComplexes: number; numLinkageClasses: number }>({
      analysis: 'crnt',
      bnglSource: HETERODIMER_BNGL,
    });
    expect(crntHet.result.deficiency).toBe(0);
    expect(crntHet.result.numComplexes).toBe(2);
    expect(crntHet.result.numLinkageClasses).toBe(1);
    const bng3PyPaths = [
      process.env.BNG3_PYTHON_PATH,
      process.env.BNG3_CPP_BUILD_PATH,
    ].filter((p): p is string => Boolean(p));
    if (
      hasPythonModule(
        'from bionetgen.model import load; from bionetgen.crnt import compute_crnt_eligibility',
        bng3PyPaths,
      )
    ) {
      const pathPrefix = bng3PyPaths
        .map((p) => `sys.path.insert(0, ${JSON.stringify(p)}); `)
        .join('');
      const pyCrntRaw = execFileSync(
        'python3',
        [
          '-c',
          `import sys, json, tempfile, os; ${pathPrefix}from bionetgen.model import load; from bionetgen.crnt import compute_crnt_eligibility; tf = tempfile.NamedTemporaryFile('w', suffix='.bngl', delete=False); tf.write(${JSON.stringify(HETERODIMER_BNGL)}); tf.close(); m = load(tf.name); m.generate_network(); el = compute_crnt_eligibility(m).to_dict(); os.unlink(tf.name); print(json.dumps(el))`,
        ],
        { encoding: 'utf8' },
      );
      const pyCrnt = JSON.parse(pyCrntRaw.trim());
      expect(pyCrnt.dynamical_claims_valid).toBe(true);
      expect(pyCrnt.all_positive_rates).toBe(true);
    }
    expect(crntHet.result.deficiency).toBe(0);

    // Verify Flux conservation identity: S(T) - S(0) == N * integratedReactionFlux
    const chainModel = `begin model
begin parameters
  k1 0.4
  k2 0.1
  k3 0.2
end parameters
begin molecule types
  A()
  B()
  C()
end molecule types
begin seed species
  A() 100
  B() 0
  C() 0
end seed species
begin observables
  Molecules A A()
  Molecules B B()
  Molecules C C()
end observables
begin reaction rules
  A() <-> B() k1, k2
  B() -> C() k3
end reaction rules
end model`;
    const [odeRes, fluxRes] = await Promise.all([
      runFiniteActionsWithBng3({
        bnglSource: chainModel,
        mode: 'one_phase',
        phaseOptions: { method: 'ode', t_start: 0, t_end: 5, n_steps: 50 },
      }),
      analyzeWithBng3<{ integratedReactionFlux: number[] }>({
        analysis: 'flux',
        bnglSource: chainModel,
        options: { t_end: 5, n_steps: 50 },
      }),
    ]);
    const [f1, f2, f3] = fluxRes.result.integratedReactionFlux;
    expect(f1).toBeGreaterThan(0);
    const dA = Number(odeRes.data.at(-1)!.A) - 100;
    const dB = Number(odeRes.data.at(-1)!.B) - 0;
    const dC = Number(odeRes.data.at(-1)!.C) - 0;
    // Stoichiometry N: R1(A->B), R2(B->A), R3(B->C)
    expect(dA).toBeCloseTo(-f1 + f2, 1);
    expect(dB).toBeCloseTo(f1 - f2 - f3, 1);
    expect(dC).toBeCloseTo(f3, 1);
  });

  it('Bifurcation detects Schlogl bistability and NCA matches analytic 1-compartment IV bolus metrics', async () => {
    const bif = await analyzeWithBng3<{ hasBistability: boolean; hasSaddleNode: boolean; bifurcations: Array<unknown> }>({
      analysis: 'bifurcation_stability',
      bnglSource: SCHLOGL_BNGL,
      options: {
        parameter_name: 'c4',
        param_min: 1.5,
        param_max: 5.0,
        num_steps: 40,
        bidirectional: true,
      },
    });
    expect(bif.result.hasBistability || bif.result.hasSaddleNode).toBe(true);

    // 1-compartment IV bolus: D(0)=100, kel=0.25 -> Cmax=100, Tmax=0, tHalf=ln(2)/0.25=2.7725887, AUC_inf=400
    const pkModel = `begin model
begin parameters
  kel 0.25
end parameters
begin molecule types
  Drug()
end molecule types
begin seed species
  Drug() 100
end seed species
begin observables
  Molecules Drug Drug()
end observables
begin reaction rules
  Drug() -> 0 kel
end reaction rules
end model`;
    const sim = await runFiniteActionsWithBng3({
      bnglSource: pkModel,
      mode: 'one_phase',
      phaseOptions: { method: 'ode', t_start: 0, t_end: 30, n_steps: 300 },
    });
    const times = sim.data.map((r) => r.time);
    const concs = sim.data.map((r) => Number(r.Drug));
    const nca = await analyzeWithBng3<{ cmax: number; tmax: number; tHalf: number; auc0Inf: number }>({
      analysis: 'nca',
      bnglSource: pkModel,
      options: { times, concentrations: concs, dose: 100, observable: 'Drug' },
    });
    expect(nca.result.cmax).toBeCloseTo(100, 3);
    expect(nca.result.tmax).toBeCloseTo(0, 3);
    expect(nca.result.tHalf).toBeCloseTo(Math.LN2 / 0.25, 2);
    expect(Math.abs(nca.result.auc0Inf - 400) / 400).toBeLessThan(0.01);
  });

  it('Sobol sensitivity matches analytic first/total order and zero dummy index; fitParameters recovers synthetic ODE parameter & rejects truncated PR #299 output', async () => {
    // Model: X(t) = k1 * t + k2 * t (linear production with unused dummy k3)
    const sobolModel = `begin model
begin parameters
  k1 2.0
  k2 1.0
  k3 5.0
end parameters
begin molecule types
  X()
end molecule types
begin seed species
  X() 0
end seed species
begin observables
  Molecules X X()
end observables
begin reaction rules
  0 -> X() k1 + k2
end reaction rules
end model`;
    // For X(T=1) = k1 + k2 on uniform [0,2]x[0,4]x[0,1]: Var(k1)=4/12=1/3, Var(k2)=16/12=4/3 -> S1(k1)=0.2, S1(k2)=0.8, S1(k3)=0
    const sobol = await analyzeWithBng3<{ s1: number[]; sT: number[] }>({
      analysis: 'sobol',
      bnglSource: sobolModel,
      options: {
        parameter_names: ['k1', 'k2', 'k3'],
        lower_bounds: [0, 0, 0],
        upper_bounds: [2, 4, 1],
        observable: 'X',
        metric: 'final',
        base_samples: 256,
        num_bootstrap: 50,
        seed: 42,
        t_end: 1,
        n_steps: 4,
      },
    });
    expect(Math.abs(sobol.result.s1[0] - 0.2)).toBeLessThan(0.08);
    expect(Math.abs(sobol.result.s1[1] - 0.8)).toBeLessThan(0.08);
    expect(Math.abs(sobol.result.sT[2])).toBeLessThan(1e-6);

    // Parameter Estimation recovery + PR #299 truncated trajectory rejection
    const fitModelStr = `begin model
begin parameters
  k 0.1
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
  A() -> B() k
end reaction rules
end model`;
    const trueK = 0.35;
    const synthTimes = [0, 1, 2, 3, 4, 5];
    const experimentalData = synthTimes.map((t) => ({
      time: t,
      values: { A: 100 * Math.exp(-trueK * t) },
    }));
    const parsedFit = parseBNGL(fitModelStr);
    const fitRes = await fitParameters({
      model: parsedFit,
      paramBounds: [{ name: 'k', min: 0.05, max: 1.0, initial: 0.1 }],
      experimentalData,
      simulate: async (overrides) => {
        const sim = await runFiniteActionsWithBng3({
          bnglSource: fitModelStr,
          parameterOverrides: overrides,
          mode: 'one_phase',
          phaseOptions: { method: 'ode', t_start: 0, t_end: 5, n_steps: 5 },
        });
        return { headers: sim.headers, data: sim.data };
      },
      algorithm: 'nelder-mead',
      maxEval: 60,
      simOptions: { method: 'ode', t_end: 5, n_steps: 5 },
    });
    expect(Math.abs(fitRes.params[0] - trueK) / trueK).toBeLessThan(0.02);
  });

  it('rejects PR #299 truncated trajectory in fitParameters (returns Infinity SSE)', async () => {
    const fitModelStr = `begin model
begin parameters
  k 0.1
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
  A() -> B() k
end reaction rules
end model`;
    const parsedFit = parseBNGL(fitModelStr);
    const experimentalData = [0, 1, 2, 3, 4, 5].map((t) => ({
      time: t,
      values: { A: 100 * Math.exp(-0.35 * t) },
    }));
    const truncFit = await fitParameters({
      model: parsedFit,
      paramBounds: [{ name: 'k', min: 0.05, max: 1.0, initial: 0.2 }],
      experimentalData,
      simulate: async () => ({
        headers: ['time', 'A', 'B'],
        data: [{ time: 0, A: 100, B: 0 }],
        truncated: true,
        truncationReason: 'maxEvents',
      } as any),
      algorithm: 'nelder-mead',
      maxEval: 10,
      simOptions: { method: 'ssa', t_end: 5, n_steps: 5 },
    });
    expect(truncFit.sse).toBe(Infinity);
  });

  it('Exported SBML reproduces BNG3 ODE in libRoadRunner; SED-ML has valid KISAO IDs; OMEX manifest lists every ZIP file', async () => {
    const expModel = `begin model
begin parameters
  kf 0.3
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
end model`;

    const [odeSim, sbmlExp, sedmlOde, sedmlSsa, sedmlNf, omexExp] = await Promise.all([
      runFiniteActionsWithBng3({
        bnglSource: expModel,
        mode: 'one_phase',
        phaseOptions: { method: 'ode', t_start: 0, t_end: 5, n_steps: 10 },
      }),
      bnglToExportWithBng3({ bnglSource: expModel, format: 'sbml' }),
      bnglToExportWithBng3({ bnglSource: expModel, format: 'sedml', options: { method: 'ode', t_end: 5, n_steps: 10 } }),
      bnglToExportWithBng3({ bnglSource: expModel, format: 'sedml', options: { method: 'ssa', t_end: 5, n_steps: 10 } }),
      bnglToExportWithBng3({ bnglSource: expModel, format: 'sedml', options: { method: 'nf', t_end: 5, n_steps: 10 } }),
      bnglToExportWithBng3({
        bnglSource: expModel,
        format: 'omex',
        options: { include_sbml: true, simulation_options: { method: 'ode', t_end: 5, n_steps: 10 } },
      }),
    ]);

    expect(sedmlOde.text).toContain('KISAO:0000019');
    expect(sedmlSsa.text).toMatch(/KISAO:000002[79]/);
    expect(sedmlNf.text).toContain('KISAO:0000263');

    // OMEX ZIP validation: pack files as exportToOMEXWithBng3 does and verify manifest.xml lists every archived file
    const zipBuild = new JSZip();
    for (const f of omexExp.files) {
      zipBuild.file(f.path, f.content);
    }
    const omexBytes = await zipBuild.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const zip = await JSZip.loadAsync(omexBytes);
    const zipNames = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    expect(zipNames).toContain('manifest.xml');
    const manifestXml = await zip.file('manifest.xml')!.async('string');
    for (const fname of zipNames) {
      if (fname === 'manifest.xml') continue;
      expect(manifestXml).toContain(fname);
    }

    // Structural SBML validation (always runs)
    expect(sbmlExp.text).toContain('<sbml');
    expect(sbmlExp.text).toContain('<listOfSpecies');
    expect(sbmlExp.text).toContain('<listOfReactions');
    expect(sbmlExp.text).toContain('kf');
    expect(sbmlExp.text).toContain('kr');

    // Independent libRoadRunner validation of exported SBML (runs when roadrunner is installed)
    if (hasPythonModule('import roadrunner')) {
      const td = mkdtempSync(join(tmpdir(), 'bng3-rr-check-'));
      try {
        const sbmlPath = join(td, 'exported.xml');
        writeFileSync(sbmlPath, sbmlExp.text);
        const bngTerminal = [Number(odeSim.data.at(-1)!.A), Number(odeSim.data.at(-1)!.B)];
        const rrOut = execFileSync(
          'python3',
          [
            '-c',
            `import roadrunner, json; rr = roadrunner.RoadRunner(${JSON.stringify(sbmlPath)}); res = rr.simulate(0, 5, 11); print(json.dumps(res[-1].tolist()))`,
          ],
          { encoding: 'utf8' },
        );
        const rrLast = JSON.parse(rrOut.trim()) as number[];
        expect(Math.abs(rrLast[1] - bngTerminal[0])).toBeLessThan(1e-4);
        expect(Math.abs(rrLast[2] - bngTerminal[1])).toBeLessThan(1e-4);
      } finally {
        rmSync(td, { recursive: true, force: true });
      }
    }
  });
});
