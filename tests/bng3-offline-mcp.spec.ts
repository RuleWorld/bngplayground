import { describe, expect, it, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { bng3NodeSimulate } from '../packages/mcp-server/src/bng3NodeClient.js';

const REPO_ROOT = resolve(__dirname, '..');
const OFFLINE_ROOT = '/tmp/bng3-pg-work/offline-mcp-test';
const PINNED_MANIFEST = JSON.parse(
  readFileSync(join(REPO_ROOT, 'src', 'config', 'bng3-wasm-manifest.json'), 'utf8'),
) as { bng3_commit: string };
const PINNED_BNG3_COMMIT = PINNED_MANIFEST.bng3_commit;

const SIMPLE_MODEL = `begin model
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
end model`;

const TRUNCATED_SSA_MODEL = `begin model
begin parameters
  k 1.0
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
end model
begin actions
  generate_network({overwrite=>1})
  simulate({method=>"ssa",t_end=>5,n_steps=>20,seed=>42,max_events=>5})
end actions`;

const SCHLOGL_MODEL = `begin model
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

const PK_MODEL = `begin model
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

describe('Offline Packaged Node Compatibility & Real MCP Stdio Client', () => {
  let client: Client | null = null;

  afterAll(async () => {
    if (client) {
      await client.close();
      client = null;
    }
  });

  it('packs @bngplayground/mcp-server and runs real stdio MCP client offline (zero network, zero Python)', async () => {
    mkdirSync(OFFLINE_ROOT, { recursive: true });
    const unpackDir = join(OFFLINE_ROOT, 'unpacked');
    rmSync(unpackDir, { recursive: true, force: true });
    mkdirSync(unpackDir, { recursive: true });

    // Pack the workspace tarball cleanly
    const tgzName = execFileSync(
      'npm',
      ['pack', '--workspace=@bngplayground/mcp-server', '--pack-destination', OFFLINE_ROOT],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
      .trim()
      .split(/\r?\n/)
      .pop()!;
    const tgzPath = join(OFFLINE_ROOT, tgzName);
    expect(existsSync(tgzPath)).toBe(true);

    // Extract tarball into isolated directory with zero network and link offline node_modules
    execFileSync('tar', ['-xzf', tgzPath, '-C', unpackDir]);
    const pkgRoot = join(unpackDir, 'package');
    expect(existsSync(join(pkgRoot, 'wasm', 'bng3-wasm-manifest.json'))).toBe(true);
    expect(existsSync(join(pkgRoot, 'dist', 'apps', 'bng-results.html'))).toBe(true);

    const nmDir = join(unpackDir, 'node_modules');
    mkdirSync(nmDir, { recursive: true });
    // Link offline dependency packages from repo node_modules (zero network fetch)
    const { readdirSync } = await import('node:fs');
    for (const entry of readdirSync(join(REPO_ROOT, 'node_modules'))) {
      if (entry === '@bngplayground' || entry === '.bin') continue;
      symlinkSync(join(REPO_ROOT, 'node_modules', entry), join(nmDir, entry));
    }
    // Also provide compiled @bngplayground/engine & @bngplayground/rulehub from the packed tarball's own dist/
    const bngScopeDir = join(nmDir, '@bngplayground');
    rmSync(bngScopeDir, { recursive: true, force: true });
    mkdirSync(bngScopeDir, { recursive: true });
    const engPkg = join(bngScopeDir, 'engine');
    const rhPkg = join(bngScopeDir, 'rulehub');
    mkdirSync(engPkg, { recursive: true });
    mkdirSync(rhPkg, { recursive: true });
    execFileSync('ln', ['-s', join(pkgRoot, 'dist', 'packages', 'engine', 'src'), join(engPkg, 'dist')]);
    execFileSync('ln', ['-s', join(pkgRoot, 'dist', 'packages', 'rulehub', 'src'), join(rhPkg, 'dist')]);
    execFileSync('cp', [join(REPO_ROOT, 'packages', 'engine', 'package.json'), join(engPkg, 'package.json')]);
    execFileSync('cp', [join(REPO_ROOT, 'packages', 'rulehub', 'package.json'), join(rhPkg, 'package.json')]);

    // Launch real .bin/ruleworld-mcp symlink over stdio without MCP_SERVER_RUN=true and with no python3 on PATH
    const binDir = join(nmDir, '.bin');
    mkdirSync(binDir, { recursive: true });
    const binTarget = join(pkgRoot, 'dist', 'packages', 'mcp-server', 'src', 'index.js');
    chmodSync(binTarget, 0o755);
    const binSymlink = join(binDir, 'ruleworld-mcp');
    symlinkSync(binTarget, binSymlink);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binSymlink],
      env: {
        PATH: '/bin',
        BNG_MCP_PROFILE: 'full',
        NODE_PATH: nmDir,
      },
      stderr: 'pipe',
    });

    client = new Client({ name: 'bng3-precutover-offline-client', version: '1.0.0' });
    await client.connect(transport);

    const toolsRes = await client.listTools();
    const toolNames = new Set(toolsRes.tools.map((t) => t.name));
    for (const required of [
      'parse_bngl',
      'simulate',
      'parameter_scan',
      'compute_fim',
      'lna_analysis',
      'bifurcation_analysis',
      'export_sbml',
      'export_sedml',
      'export_omex',
      'pkpd',
      'check_hysteresis',
      'optimal_experiment',
    ]) {
      expect(toolNames.has(required)).toBe(true);
    }

    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client!.callTool({ name, arguments: args });
      return res as { isError?: boolean; structuredContent?: Record<string, any>; content?: Array<{ text?: string }> };
    };

    // 1. parse_bngl
    const parsed = await call('parse_bngl', { code: SIMPLE_MODEL });
    expect(parsed.isError).not.toBe(true);

    // 2. simulate: ODE
    const simOde = await call('simulate', { code: SIMPLE_MODEL, method: 'ode', t_end: 5, n_steps: 10 });
    expect(simOde.isError).not.toBe(true);
    expect((simOde.structuredContent?.data as any[]).length).toBe(11);
    expect(simOde.structuredContent?.provenance?.bng3_commit).toBe(PINNED_BNG3_COMMIT);

    // 3. simulate: SSA via MCP stdio + PR #300 max_events cap via bng3NodeSimulate authoredActions
    const simSsa = await call('simulate', { code: SIMPLE_MODEL, method: 'ssa', t_end: 2, n_steps: 10, seed: 42 });
    expect(simSsa.isError).not.toBe(true);
    expect((simSsa.structuredContent?.data as any[]).length).toBe(11);
    expect(simSsa.structuredContent?.provenance?.engine_core).toBe('ssa');

    const authoredCap = await bng3NodeSimulate(TRUNCATED_SSA_MODEL, { authoredActions: true });
    expect(authoredCap.truncated).toBe(true);
    expect(authoredCap.truncationReason).toBe('maxEvents');
    expect(authoredCap.lastValidTime).toBeLessThan(5);
    expect(authoredCap.data.at(-1)?.B).toBe(5);

    // 4. simulate: NFsim (network_free: true)
    const simNf = await call('simulate', { code: SIMPLE_MODEL, method: 'nf', t_end: 1, n_steps: 5, seed: 7 });
    expect(simNf.isError).not.toBe(true);
    expect(simNf.structuredContent?.provenance?.network_free).toBe(true);
    expect(simNf.structuredContent?.provenance?.xml_bypassed).toBe(true);

    // 5. Legacy solver explicit rejections (rosenbrock23 / rk45 / webgpu_rk4)
    for (const badSolver of ['rosenbrock23', 'rk45', 'webgpu_rk4']) {
      const rej = await call('simulate', { code: SIMPLE_MODEL, method: 'ode', solver: badSolver, t_end: 1, n_steps: 2 });
      expect(rej.isError).toBe(true);
      expect(JSON.stringify(rej)).toContain('UNSUPPORTED_LEGACY_SOLVER');
    }

    // 6. parameter_scan
    const scan = await call('parameter_scan', { code: SIMPLE_MODEL, parameter: 'kf', start: 0.05, end: 0.2, steps: 3, t_end: 2, n_steps: 4 });
    expect(scan.isError).not.toBe(true);

    // 7. compute_fim
    const fim = await call('compute_fim', { code: SIMPLE_MODEL, parameters: ['kf', 'kr'], t_end: 5, n_steps: 10 });
    expect(fim.isError).not.toBe(true);
    expect((fim.structuredContent?.fim?.eigenvalues as number[]).length).toBe(2);

    // 8. lna_analysis (steady_state + time_course)
    const lnaSs = await call('lna_analysis', { code: SIMPLE_MODEL, mode: 'steady_state' });
    expect(lnaSs.isError).not.toBe(true);
    const lnaTc = await call('lna_analysis', { code: SIMPLE_MODEL, mode: 'time_course', t_end: 5, n_steps: 10 });
    expect(lnaTc.isError).not.toBe(true);

    // 9. bifurcation_analysis + check_hysteresis
    const bif = await call('bifurcation_analysis', { code: SCHLOGL_MODEL, parameter: 'c4', start_value: 1.5, end_value: 5.0, max_steps: 15 });
    expect(bif.isError).not.toBe(true);
    const hyst = await call('check_hysteresis', { code: SCHLOGL_MODEL, parameter: 'c4', sweep_range: [1.5, 5.0], steps: 10, t_end: 20 });
    expect(hyst.isError).not.toBe(true);

    // 10. export_sbml, export_sedml, export_omex
    const expSbml = await call('export_sbml', { code: SIMPLE_MODEL });
    expect(expSbml.structuredContent?.xml).toContain('<sbml');
    const expSedml = await call('export_sedml', { code: SIMPLE_MODEL, method: 'ode', t_end: 5, n_steps: 10 });
    expect(expSedml.structuredContent?.sedml).toContain('KISAO:0000019');
    const expOmex = await call('export_omex', { code: SIMPLE_MODEL, model_name: 'offline_omex' });
    expect(expOmex.structuredContent?.contents).toContain('manifest.xml');

    // 11. pkpd + optimal_experiment
    const pkpdRes = await call('pkpd', { action: 'compute_metrics', code: PK_MODEL, observable: 'Drug', dose: 100 });
    expect(pkpdRes.isError).not.toBe(true);
    expect(pkpdRes.structuredContent?.metrics?.Cmax).toBeCloseTo(100, 1);

    const oed = await call('optimal_experiment', { code: SIMPLE_MODEL, candidate_times: [1, 2, 4, 8], t_end: 10, n_samples: 5 });
    expect(oed.isError).not.toBe(true);
  }, 60000);
});
