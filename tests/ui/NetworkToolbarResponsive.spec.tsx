// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { BNGLModel } from '../../types';

vi.mock('../../components/ResultsChart', () => ({
  ResultsChart: () => <div data-testid="mock-results-chart" />,
}));

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    exportText: vi.fn(),
  },
}));

vi.mock('cytoscape', () => {
  const cyInstance = {
    on: vi.fn(),
    off: vi.fn(),
    ready: vi.fn(),
    destroy: vi.fn(),
    resize: vi.fn(),
    fit: vi.fn(),
    layout: vi.fn(() => ({ run: vi.fn(), stop: vi.fn() })),
    nodes: vi.fn(() => ({ filter: vi.fn(() => []), forEach: vi.fn(), removeStyle: vi.fn() })),
    edges: vi.fn(() => ({ forEach: vi.fn(), removeStyle: vi.fn() })),
    elements: vi.fn(() => ({ removeClass: vi.fn() })),
    png: vi.fn(() => 'data:image/png;base64,'),
  };
  const cytoscape = vi.fn(() => cyInstance) as unknown as {
    (): typeof cyInstance;
    use: ReturnType<typeof vi.fn>;
  };
  cytoscape.use = vi.fn();
  return { default: cytoscape };
});
vi.mock('cytoscape-dagre', () => ({ default: vi.fn() }));
vi.mock('cytoscape-fcose', () => ({ default: vi.fn() }));

import { VisualizationPanel } from '../../components/VisualizationPanel';
import { ContactMapViewer } from '../../components/ContactMapViewer';

const MODEL: BNGLModel = {
  name: 'ResponsiveProbe',
  parameters: { kf: 0.1 },
  moleculeTypes: [{ name: 'A', components: ['b'] }],
  species: [{ name: 'A(b)', initialConcentration: 100 }],
  observables: [{ type: 'Molecules', name: 'FreeA', pattern: 'A(b)' }],
  reactions: [],
  reactionRules: [],
};

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Narrow-viewport toolbar wrapping for Network and Contact Map controls', () => {
  it('wraps the VisualizationPanel tab header and Network View Mode bar so buttons do not clip off-screen', () => {
    render(
      <VisualizationPanel
        model={MODEL}
        results={null}
        onSimulate={vi.fn()}
        isSimulating={false}
        onCancelSimulation={vi.fn()}
        activeTabIndex={1}
      />
    );

    const viewGroup = screen.getByRole('group', { name: /Network View Mode/i });
    expect(viewGroup.className).toContain('flex-wrap');
    expect(viewGroup.parentElement?.className).toContain('flex-wrap');

    for (const label of [
      /Switch to Contact Map view/i,
      /Switch to Regulatory view/i,
      /Switch to Rules view/i,
      /Switch to Influence view/i,
      /Switch to Analysis view/i,
    ]) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
  });

  it('wraps the ContactMapViewer layout and action rows so Circle and export buttons remain visible', () => {
    render(
      <ContactMapViewer
        contactMap={{ nodes: [], edges: [] }}
        showExportControls
      />
    );

    const toolbar = screen.getByRole('toolbar', { name: /Contact map controls/i });
    const rows = Array.from(toolbar.children);
    expect(rows.length).toBe(2);
    for (const row of rows) {
      expect(row.className).toContain('flex-wrap');
    }
    expect(screen.getByTitle('Circle Layout')).toBeTruthy();
  });
});
