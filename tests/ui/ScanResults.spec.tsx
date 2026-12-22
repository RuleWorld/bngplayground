// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ComparisonPanel } from '../../components/ComparisonPanel';
import { ParameterScanTab } from '../../components/tabs/ParameterScanTab';
import * as resultsExport from '../../services/resultsExport';
import type { BNGLModel } from '../../types';

const trajectory = {
  headers: ['time', 'Free', 'Bound'],
  data: [{ time: 0, Free: 10, Bound: 0 }, { time: 12, Free: 7, Bound: 3 }],
};

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    prepareModel: async () => 42,
    simulateCached: async () => trajectory,
    simulateWithSourceOverrides: async () => trajectory,
    releaseModel: async () => undefined,
  },
}));

const model: BNGLModel = {
  parameters: { kf: 0.1, kr: 0.05 },
  moleculeTypes: [],
  reactions: [],
  reactionRules: [],
  species: [{ name: 'A()', initialConcentration: 10 }],
  observables: [
    { type: 'Molecules', name: 'Free', pattern: 'A()' },
    { type: 'Molecules', name: 'Bound', pattern: 'B()' },
  ],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function runScan() {
  const descriptor = vi.spyOn(resultsExport, 'createStructuredAnalysisResultsExportDescriptor');
  render(<ParameterScanTab model={model} bnglText="source" />);
  fireEvent.change(screen.getByLabelText('t_end'), { target: { value: '12' } });
  fireEvent.click(screen.getByRole('button', { name: 'Run Scan' }));
  await screen.findByText('1D Scan Results');
  return descriptor;
}

it('switches the displayed and exported scan curve with the observable selector', async () => {
  const descriptor = await runScan();
  expect(screen.getByLabelText('Hide series Free')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Select an observable/), { target: { value: 'Bound' } });
  expect(screen.getByLabelText('Hide series Bound')).toBeTruthy();
  expect(screen.getByLabelText('Show series Free')).toBeTruthy();
  const rows = descriptor.mock.calls.at(-1)?.[0].currentTable?.rows;
  expect(rows?.map(row => row.observable)).toEqual(Array(5).fill('Bound'));
});

it('keeps scan settings tied to the completed run when the form changes', async () => {
  const descriptor = await runScan();
  const settings = descriptor.mock.calls.at(-1)?.[0].settings;
  expect(settings).toMatchObject({ parameter1: 'A()', method: 'ode', tEnd: '12', scanType: '1d' });
  fireEvent.change(screen.getByLabelText('Parameter or species amount'), { target: { value: 'kr' } });
  fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'ssa' } });
  fireEvent.change(screen.getByLabelText('t_end'), { target: { value: '72' } });
  fireEvent.click(screen.getByLabelText('2D Scan'));
  expect(descriptor.mock.calls.at(-1)?.[0].settings).toEqual(settings);
  expect(screen.getByText(/previous scan/i)).toBeTruthy();
});

it.each(['scan', 'comparison'])('never exports hidden %s series as the current view', async (view) => {
  const descriptor = vi.spyOn(resultsExport, 'createStructuredAnalysisResultsExportDescriptor');
  if (view === 'scan') {
    await runScan();
  } else {
    render(<ComparisonPanel model={model} baseResults={trajectory} bnglText="source" />);
    fireEvent.change(screen.getByLabelText('Parameter to modify'), { target: { value: 'kf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    await screen.findByLabelText('Hide series Free (base)');
  }
  const latest = () => descriptor.mock.results.at(-1)?.value as resultsExport.ResultsExportDescriptor;
  const full = latest().fullResult!.artifacts.map(item => item.id);
  expect(full).toContain('analysis-table');
  for (const toggle of screen.getAllByLabelText(/^Hide series/)) fireEvent.click(toggle);
  expect(latest().currentView!.artifacts).toHaveLength(0);
  expect(latest().fullResult!.artifacts.map(item => item.id)).toEqual(full);
  fireEvent.click(screen.getAllByLabelText(/^Show series/)[0]);
  expect(latest().currentView!.artifacts).toHaveLength(1);
});
