// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { VersionHistoryTab } from '../../components/tabs/VersionHistoryTab';
import {
  clearModelVersionDAG,
  getVersionHistoryKey,
  recordModelSnapshot,
} from '../../services/versionHistoryStore';
import type { BNGLModel } from '../../types';

const MODEL_V1 = `begin model
begin parameters
  kf 0.15
end parameters
begin molecule types
  A(b)
end molecule types
begin seed species
  A(b) 100
end seed species
begin observables
  Molecules FreeA A(b)
end observables
begin reaction rules
  A(b) -> 0 kf
end reaction rules
end model`;

const MODEL_V2 = MODEL_V1.replace('kf 0.15', 'kf 0.88');

const MOCK_MODEL = {
  name: undefined,
  parameters: { kf: 0.88 },
  moleculeTypes: [{ name: 'A', components: ['b'] }],
  species: [{ name: 'A(b)', initialConcentration: 100, isConstant: false }],
  observables: [{ type: 'Molecules', name: 'FreeA', pattern: 'A(b)' }],
  reactionRules: [],
} as unknown as BNGLModel;

beforeEach(() => {
  localStorage.clear();
  clearModelVersionDAG(getVersionHistoryKey('vh_probe', null));
});

afterEach(() => {
  cleanup();
});

describe('VersionHistoryTab key alignment and restore behavior', () => {
  it('reads snapshots recorded under loaded modelName and keeps history visible while restoring', () => {
    const key = getVersionHistoryKey('vh_probe', null);
    recordModelSnapshot(key, MODEL_V1, 'SnapA_015', { force: true });
    recordModelSnapshot(key, MODEL_V2, 'SnapB_088', { force: true });

    const onCodeChange = vi.fn();

    const { rerender } = render(
      <VersionHistoryTab
        model={MOCK_MODEL}
        bnglCode={MODEL_V2}
        modelName="vh_probe"
        modelId={null}
        onCodeChange={onCodeChange}
        results={null}
        onSimulate={vi.fn()}
        isSimulating={false}
      />
    );

    // Both saved versions under 'vh_probe' must be visible (not lost under 'untitled')
    expect(screen.getByText(/2 versions saved locally/i)).toBeTruthy();
    expect(screen.getAllByText('SnapA_015').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('SnapB_088').length).toBeGreaterThanOrEqual(1);

    // Select SnapA_015 and click Load This Version
    fireEvent.click(screen.getByText('SnapA_015'));
    fireEvent.click(screen.getByRole('button', { name: /Load This Version/i }));

    expect(onCodeChange).toHaveBeenCalledWith(MODEL_V1);

    // Even if model briefly becomes null during async re-parse, timeline must stay visible
    rerender(
      <VersionHistoryTab
        model={null}
        bnglCode={MODEL_V1}
        modelName="vh_probe"
        modelId={null}
        onCodeChange={onCodeChange}
        results={null}
        onSimulate={vi.fn()}
        isSimulating={false}
      />
    );

    expect(screen.queryByText(/Parse a model to use version tracking/i)).toBeNull();
    expect(screen.getAllByText('SnapA_015').length).toBeGreaterThanOrEqual(1);
  });
});

it('distinguishes a labeled copy from the initial version and an explicit comparison', () => {
  const key = getVersionHistoryKey('vh_probe', null);
  recordModelSnapshot(key, MODEL_V1, 'Original', { force: true });
  recordModelSnapshot(key, MODEL_V1, 'Copy', { force: true });
  render(
    <VersionHistoryTab model={MOCK_MODEL} bnglCode={MODEL_V1} modelName="vh_probe" modelId={null}
      onCodeChange={vi.fn()} results={null} onSimulate={vi.fn()} isSimulating={false} />
  );
  expect(screen.getByText('No semantic changes since the previous version.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Original/ }));
  expect(screen.getByText(/Initial version/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Compare From Here' }));
  fireEvent.click(screen.getByRole('button', { name: /Copy/ }));
  expect(screen.getByText('No semantic differences between these two versions.')).toBeTruthy();
});
