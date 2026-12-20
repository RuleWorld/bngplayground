import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import type { SimulationOptions, SimulationResults } from '../../types';
import type { SpatialSimulationResult } from '../../services/resultsExport';
import {
  buildResultExport,
  createSimulationResultsExportDescriptor,
  createSpatialResultsExportDescriptor,
  createTrajectoryResultsExportDescriptor,
} from '../../services/resultsExport';

async function readZipEntry(blob: Blob, name: string): Promise<string> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const entry = zip.file(name);
  if (!entry) throw new Error(`Missing ZIP entry: ${name}`);
  return entry.async('string');
}

describe('result export serialization', () => {
  it('loads rich species trajectories only when the complete export is built', async () => {
    const leanResults: SimulationResults = {
      headers: ['time', 'A_total'],
      data: [{ time: 0, A_total: 2 }],
      dataBySuffix: { __default__: [{ time: 0, A_total: 2 }] },
    };
    const richResults: SimulationResults = {
      ...leanResults,
      speciesHeaders: ['A(x)'],
      speciesData: [{ time: 0, 'A(x)': 2 }],
      speciesDataBySuffix: { __default__: [{ time: 0, 'A(x)': 2 }] },
    };
    let requested = 0;
    const descriptor = createSimulationResultsExportDescriptor({
      results: leanResults,
      requestFullSpeciesData: async () => {
        requested += 1;
        return richResults;
      },
    });
    expect(requested).toBe(0);
    const artifact = descriptor.fullResult!.artifacts.find((item) => item.id === 'simulation-data')!;
    const exported = await buildResultExport(descriptor, 'full', [{ artifact, format: artifact.defaultFormat }]);
    const root = exported.filename.replace(/\.zip$/, '');
    expect(requested).toBe(1);
    expect(await readZipEntry(exported.blob, `${root}/data/species.csv`)).toContain('A(x)');
  });

  it('keeps current-view filters separate from complete simulation data', async () => {
    const results: SimulationResults = {
      headers: ['time', 'A', 'B'],
      data: [
        { time: 0, A: 10, B: 2 },
        { time: 1, A: 5, B: 7 },
      ],
    };
    const options = {
      method: 'ode',
      t_end: 1,
      n_steps: 2,
      seed: 999888777,
      softwareVersion: 'must-not-export',
    } as SimulationOptions & Record<string, unknown>;
    const descriptor = createSimulationResultsExportDescriptor({
      results,
      modelSource: 'begin model\nend model\n',
      simulationOptions: options,
      currentHeaders: ['time', 'A'],
      currentRows: [{ time: 1, A: 5 }],
    });

    const currentArtifact = descriptor.currentView?.artifacts.find((artifact) => artifact.id === 'current-view-data');
    expect(currentArtifact).toBeDefined();
    const current = await buildResultExport(descriptor, 'current', [{
      artifact: currentArtifact!,
      format: 'csv',
    }]);
    expect(current.isBundle).toBe(false);
    expect(await current.blob.text()).toBe('time,A\n1.000000000000e+00,5');

    const fullSelections = descriptor.fullResult!.artifacts.map((artifact) => ({
      artifact,
      format: artifact.defaultFormat,
    }));
    const full = await buildResultExport(descriptor, 'full', fullSelections);
    expect(full.isBundle).toBe(true);

    const root = full.filename.replace(/\.zip$/, '');
    const observableGdat = await readZipEntry(full.blob, `${root}/data/observables.gdat`);
    expect(observableGdat).toContain('# time\tA\tB');
    expect(observableGdat).toContain('0\t10\t2');
    expect(observableGdat).toContain('1\t5\t7');
    expect(await readZipEntry(full.blob, `${root}/model.bngl`)).toBe('begin model\nend model\n');

    const manifestText = await readZipEntry(full.blob, `${root}/manifest.json`);
    expect(manifestText).not.toContain('999888777');
    expect(manifestText).not.toContain('"seed"');
    expect(manifestText).not.toContain('softwareVersion');
    expect(manifestText).not.toContain('environment');
    const settings = JSON.parse(await readZipEntry(full.blob, `${root}/analysis/settings.json`)) as Record<string, unknown>;
    expect(settings).toEqual({ method: 'ode', t_end: 1, n_steps: 2 });
  });

  it('exports trajectory runs individually and preserves completed embedding settings', async () => {
    const makeRun = (value: number): SimulationResults => ({
      headers: ['time', 'A'],
      data: [{ time: 0, A: value }, { time: 1, A: value + 1 }],
    });
    const descriptor = createTrajectoryResultsExportDescriptor({
      runCount: 2,
      getRun: (index) => makeRun(index * 10),
      modelSource: 'begin model\nend model',
      settings: { method: 'ssa', ensembleSize: 2, seed: 9 },
      selectedRunIndex: 1,
      embedding: {
        coordinates: [[0.1, 0.2], [0.3, 0.4]],
        observableNames: ['A'],
        observableWeights: { A: 1 },
        normalization: 'robust',
        selectionMode: 'custom',
      },
    });

    const fullData = descriptor.fullResult!.artifacts.find((artifact) => artifact.id === 'trajectory-runs');
    const embedding = descriptor.fullResult!.artifacts.find((artifact) => artifact.id === 'trajectory-embedding');
    expect(fullData).toBeDefined();
    expect(embedding).toBeDefined();
    const files = [
      ...(await fullData!.build('gdat')),
      ...(await embedding!.build('csv-json')),
    ];
    expect(files.map((file) => file.path)).toEqual([
      'data/run_0001.gdat',
      'data/run_0002.gdat',
      'analysis/embedding.csv',
      'analysis/embedding-settings.json',
    ]);
    expect(files[0].content).toContain('# time\tA');
    expect(files[1].content).toContain('10');
    expect(files[2].content).toContain('run,x,y');
    expect(files[3].content).not.toContain('seed');
  });

  it('keeps spatial particle coordinates linked to observable output times without fake IDs', async () => {
    const result: SpatialSimulationResult = {
      time: [0, 1],
      observables: { A: [2, 1] },
      finalSpeciesCounts: { A: 1 },
      perCompartmentCounts: {},
      snapshots: [
        {
          time: 0,
          moleculeCount: 1,
          positions: new Float32Array([1, 2, 3, 0, 4]),
          observables: { A: 2 },
        },
        {
          time: 1,
          moleculeCount: 1,
          positions: new Float32Array([5, 6, 7, 0, 4]),
          observables: { A: 1 },
        },
      ],
    };
    const descriptor = createSpatialResultsExportDescriptor({
      result,
      speciesNames: new Map([[0, 'A()']]),
      config: { dt: 0.1, seed: 13 },
      modelSource: 'begin model\nend model',
    });
    const dataArtifact = descriptor.fullResult!.artifacts.find((artifact) => artifact.id === 'spatial-data');
    expect(dataArtifact).toBeDefined();
    const files = await dataArtifact!.build('csv-bundle');
    const particles = String(files.find((file) => file.path === 'data/particles.csv')?.content);
    const observables = String(files.find((file) => file.path === 'data/observables.csv')?.content);
    expect(particles.split('\n')[0]).toBe('time,species,x,y,z,compartment');
    expect(particles).toContain('A()');
    expect(particles).toContain('1.000000000000e+00');
    expect(particles).not.toContain('particle_id');
    expect(observables.split('\n')[0]).toBe('time,A');
    expect(observables.split('\n')).toHaveLength(3);
  });

  it('exports all staged protocol suffixes with matching GDAT filenames and manifest metadata', async () => {
    const stagedResults: SimulationResults = {
      headers: ['time', 'R_bound'],
      data: [
        { time: 0, R_bound: 0 },
        { time: 5, R_bound: 10 },
      ],
      dataBySuffix: {
        p1_5: [{ time: 0, R_bound: 0 }, { time: 5, R_bound: 10 }],
        p2_5: [{ time: 0, R_bound: 10 }, { time: 5, R_bound: 2 }],
        p3_5: [{ time: 0, R_bound: 2 }, { time: 5, R_bound: 8 }],
      },
    };
    const descriptor = createSimulationResultsExportDescriptor({
      results: stagedResults,
      modelSource: 'begin model\nend model\n',
      simulationOptions: { method: 'default', t_end: 5, n_steps: 50 },
    });
    const fullSelections = descriptor.fullResult!.artifacts.map((artifact) => ({
      artifact,
      format: artifact.defaultFormat,
    }));
    const full = await buildResultExport(descriptor, 'full', fullSelections);
    const root = full.filename.replace(/\.zip$/, '');

    expect(await readZipEntry(full.blob, `${root}/data/observables_p1_5.gdat`)).toContain('5\t10');
    expect(await readZipEntry(full.blob, `${root}/data/observables_p2_5.gdat`)).toContain('5\t2');
    expect(await readZipEntry(full.blob, `${root}/data/observables_p3_5.gdat`)).toContain('5\t8');

    const manifest = JSON.parse(await readZipEntry(full.blob, `${root}/manifest.json`)) as {
      artifacts: Array<{ path: string }>;
      settings: { stages?: Array<{ suffix: string; tEnd: number }> };
    };
    expect(manifest.artifacts.map((a) => a.path)).toEqual(
      expect.arrayContaining([
        'data/observables_p1_5.gdat',
        'data/observables_p2_5.gdat',
        'data/observables_p3_5.gdat',
      ]),
    );
    expect(manifest.settings.stages?.map((s) => s.suffix)).toEqual(['p1_5', 'p2_5', 'p3_5']);
  });
});
