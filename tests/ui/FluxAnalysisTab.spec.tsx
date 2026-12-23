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
