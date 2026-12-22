// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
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
