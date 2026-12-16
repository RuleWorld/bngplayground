import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import {
  parseGdat,
  gdatFromResults,
  escapeXml,
  createVersionDAG,
  recordVersion,
  getHistory,
  createBranch,
  computeSemanticDiff,
  serializeDAG,
  deserializeDAG,
  ProvenanceRecorder,
  serializeProvDocument,
  parseProvDocument,
  buildROCrate,
  sha256Normalized,
} from '../../services/historical';
import {
  assertSupportedSolver,
  isRetiredLegacySolver,
  LegacySolverError,
  RETIRED_LEGACY_SOLVERS,
} from '../../services/legacySolverGuard';

describe('services/historical standalone readers & provenance', () => {
  it('round-trips SimulationResults through gdatFromResults and parseGdat', () => {
    const gdat = gdatFromResults({
      headers: ['time', 'A', 'B'],
      data: [
        { time: 0, A: 100, B: 0 },
        { time: 1.5, A: 42.5, B: 57.5 },
      ],
    });
    const parsed = parseGdat(gdat);
    expect(parsed.headers).toEqual(['time', 'A', 'B']);
    expect(parsed.data).toHaveLength(2);
    expect(parsed.data[1]).toEqual({ time: 1.5, A: 42.5, B: 57.5 });
  });

  it('escapes XML special characters cleanly', () => {
    expect(escapeXml(`<tag attr="a&b">'x'</tag>`)).toBe(
      '&lt;tag attr=&quot;a&amp;b&quot;&gt;&apos;x&apos;&lt;/tag&gt;'
    );
  });

  it('tracks BNGL version DAG, branching, semantic diff, and JSON serialization', () => {
    const v1 = `begin model
begin parameters
  kf 0.1
end parameters
begin species
  A() 100
end species
end model`;
    const v2 = v1.replace('kf 0.1', 'kf 0.5');

    let dag = createVersionDAG(v1, 'initial');
    dag = recordVersion(dag, v2, { label: 'bump kf' });
    const history = getHistory(dag);
    expect(history.length).toBe(2);

    const diff = computeSemanticDiff(v1, v2);
    expect(diff.changes.some((c) => c.section === 'parameters' && c.name === 'kf')).toBe(true);

    const branched = createBranch(dag, 'exp');
    expect(branched.branches.get('exp')).toBe(dag.headId);

    const restored = deserializeDAG(serializeDAG(dag));
    expect(restored.headId).toBe(dag.headId);
    expect(restored.versions.size).toBe(2);
  });

  it('records PROV-O JSON-LD and packages RO-Crate 1.1 without engine deps', async () => {
    const bnglSource = 'begin model\nbegin parameters\n  kf 0.1\nend parameters\nend model\n';
    const recorder = new ProvenanceRecorder();
    const modelEntity = recorder.recordParse(bnglSource, 'demo');
    const { entity: netEntity } = recorder.recordNetworkGen(modelEntity['@id'], {
      nSpecies: 2,
      nReactions: 1,
    });
    recorder.recordSimulation({
      modelEntityId: modelEntity['@id'],
      networkEntityId: netEntity['@id'],
      solver: 'cvode',
      solverConfig: { rtol: 1e-8, atol: 1e-10 },
      parameterVector: { kf: 0.1 },
      tSpan: [0, 10],
      nSteps: 10,
    });
    recorder.markComplete({ elapsedMs: 5, nSteps: 10 });
    const doc = recorder.finalize();

    const parsedDoc = parseProvDocument(serializeProvDocument(doc));
    expect(parsedDoc['@graph'].length).toBe(doc['@graph'].length);

    const h1 = await sha256Normalized('begin model\n  kf  0.1\nend model');
    const h2 = await sha256Normalized('begin model kf 0.1 end model');
    expect(h1).toBe(h2);

    const crateBytes = await buildROCrate({
      provDocument: doc,
      bnglSource,
      results: {
        headers: ['time', 'A'],
        data: [{ time: 0, A: 10 }, { time: 10, A: 2 }],
      },
    });
    const zip = await JSZip.loadAsync(crateBytes);
    expect(zip.file('ro-crate-metadata.json')).toBeTruthy();
    expect(zip.file('prov.jsonld')).toBeTruthy();
    expect(zip.file('model.bngl')).toBeTruthy();
    expect(zip.file('results.gdat')).toBeTruthy();
  });
});

describe('services/legacySolverGuard', () => {
  it('rejects retired solvers explicitly without silent CVODE mapping', () => {
    for (const retired of RETIRED_LEGACY_SOLVERS) {
      expect(isRetiredLegacySolver(retired)).toBe(true);
      expect(() => assertSupportedSolver(retired)).toThrowError(LegacySolverError);
      try {
        assertSupportedSolver(retired);
      } catch (err) {
        expect((err as LegacySolverError).code).toBe('UNSUPPORTED_LEGACY_SOLVER');
        expect((err as Error).message).toContain(retired);
      }
    }
  });

  it('allows supported BNG3 solvers', () => {
    for (const ok of ['cvode', 'cvode_sparse', 'rk4', 'auto', undefined, null]) {
      expect(isRetiredLegacySolver(ok)).toBe(false);
      expect(() => assertSupportedSolver(ok)).not.toThrow();
    }
  });
});
