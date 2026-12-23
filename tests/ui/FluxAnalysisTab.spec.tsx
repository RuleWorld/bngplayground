// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FluxAnalysisTab } from '../../components/tabs/FluxAnalysisTab';
import * as resultsExport from '../../services/resultsExport';
import type { BNGLModel, BNGLReaction, SimulationResults } from '../../types';

const { analyze } = vi.hoisted(() => ({ analyze: vi.fn() }));
vi.mock('../../services/bnglService', () => ({ bnglService: { analyze } }));
vi.mock('recharts', async (importOriginal) => ({
  ...await importOriginal<typeof import('recharts')>(),
  ResponsiveContainer: () => null,
}));

const model: BNGLModel = {
  name: 'Flux', parameters: { k: 0.1 }, moleculeTypes: [], observables: [],
  species: [{ name: 'A()', initialConcentration: 10 }], reactions: [], reactionRules: [],
};

function reaction(name: string, reactants = ['A()'], products = ['B()']): BNGLReaction {
  return { name, reactants, products, rate: 'k', rateConstant: 0.1 };
}

async function showFlux(reactions: BNGLReaction[]) {
  const results: SimulationResults = {
    headers: ['time'], data: [{ time: 0 }, { time: 1 }, { time: 2 }], expandedReactions: reactions,
  };
  analyze.mockImplementation(async (kind: string) => ({
    result: kind === 'flux' ? { integratedReactionFlux: reactions.map(() => 2) } : {},
  }));
  const descriptor = vi.spyOn(resultsExport, 'createStructuredAnalysisResultsExportDescriptor');
  render(<FluxAnalysisTab model={model} results={results} modelSource="source" />);
  await screen.findByText('Flux Details');
  return () => descriptor.mock.results.at(-1)?.value as resultsExport.ResultsExportDescriptor;
}

async function currentCsv(descriptor: resultsExport.ResultsExportDescriptor) {
  const artifact = descriptor.currentView!.artifacts[0];
  const [file] = await artifact.build('csv');
  return String(file.content).trim().split(/\r?\n/);
}

beforeEach(() => vi.stubGlobal('Worker', class {}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('classifies net production and consumption by exact species multiplicity', async () => {
  const descriptor = await showFlux([
    reaction('Gain', ['A()'], ['A()', 'A()']),
    reaction('Loss', ['A()', 'A()'], ['A()']),
    reaction('Catalyst', ['A()', 'B()'], ['A()', 'C()']),
    reaction('Other', ['AA()'], ['B()']),
  ]);
  fireEvent.change(screen.getByLabelText(/Focus Species/), { target: { value: 'A()' } });
  const rows = await currentCsv(descriptor());
  expect(rows.slice(1).map(row => row.split(',').at(-1))).toEqual([
    'production', 'consumption', 'neutral', 'neutral',
  ]);
});

it('preserves symbolic and scaled rate expressions in both CSVs and the full JSON', async () => {
  const descriptor = await showFlux([
    reaction('Named'), { ...reaction('Scaled'), rate: '2*k', rateConstant: 0.2 },
  ]);
  const result = descriptor();
  const artifacts = result.fullResult!.artifacts;
  const [csv] = await artifacts.find(a => a.id === 'analysis-table')!.build('csv');
  const [json] = await artifacts.find(a => a.id === 'analysis-result')!.build('json');
  for (const rows of [await currentCsv(result), String(csv.content).trim().split(/\r?\n/)]) {
    expect(rows[1]).toContain(',0.1,k,2,');
    expect(rows[2]).toContain(',0.2,2*k,2,');
  }
  expect(JSON.parse(String(json.content)).fluxes).toMatchObject([{ rate: 'k' }, { rate: '2*k' }]);
});

it('includes every reaction in All and its download, and can return to a finite limit', async () => {
  const descriptor = await showFlux(Array.from({ length: 57 }, (_, i) => reaction('R' + i)));
  const limit = screen.getByLabelText('Top N');
  const all = screen.getByRole('option', { name: 'All' }) as HTMLOptionElement;
  fireEvent.change(limit, { target: { value: all.value } });
  expect(screen.getAllByRole('row')).toHaveLength(58);
  expect(await currentCsv(descriptor())).toHaveLength(58);
  expect(descriptor().settings?.analysis).toMatchObject({ topN: 'all' });
  fireEvent.change(limit, { target: { value: '5' } });
  expect(screen.getAllByRole('row')).toHaveLength(6);
  expect(await currentCsv(descriptor())).toHaveLength(6);
  expect(descriptor().settings?.analysis).toMatchObject({ topN: 5 });
});

it('withdraws the old table and export while a different horizon is computing', async () => {
  await showFlux([reaction('R')]);
  analyze.mockResolvedValueOnce({ result: { integratedReactionFlux: [1] } });
  fireEvent.change(screen.getByLabelText('Time Point'), { target: { value: '1' } });
  expect(screen.queryByText('Flux Details')).toBeNull();
  expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
  expect(await screen.findByText('1.000e+0')).toBeTruthy();
  expect(screen.getByRole('button', { name: /Export/ })).toBeTruthy();
});

it('reports a failed recomputation without restoring stale fluxes', async () => {
  await showFlux([reaction('R')]);
  analyze.mockRejectedValueOnce(new Error('Solver failed'));
  fireEvent.change(screen.getByLabelText('Time Point'), { target: { value: '1' } });
  expect((await screen.findByRole('alert')).textContent).toContain('Solver failed');
  expect(screen.queryByText('Flux Details')).toBeNull();
  expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
});

it('rejects fluxes that cannot be matched to the expanded reactions', async () => {
  await showFlux([reaction('A'), reaction('B')]);
  analyze.mockResolvedValueOnce({ result: { integratedReactionFlux: [1] } });
  fireEvent.change(screen.getByLabelText('Time Point'), { target: { value: '1' } });
  expect((await screen.findByRole('alert')).textContent).toContain('Reaction count differs');
  expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();
});
