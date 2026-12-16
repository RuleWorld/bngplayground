// @vitest-environment jsdom
import React from 'react';
import { render, fireEvent, screen, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BNGLModel, SimulationResults } from '../../types';
import { ParameterPanel } from '../../components/ParameterPanel';

const TEST_BNGL = `begin model
begin parameters
  k1 0.2
end parameters
begin molecule types
  A()
end molecule types
begin seed species
  A() 100
end seed species
begin observables
  Molecules A_tot A()
end observables
begin reaction rules
  A() -> 0 k1
end reaction rules
end model
simulate({method=>"ode",t_end=>10,n_steps=>10})
`;

const createModel = (): BNGLModel => ({
  name: 'test_model',
  parameters: { k1: 0.2 },
  moleculeTypes: [{ name: 'A', components: [] }],
  species: [{ name: 'A()', initialConcentration: 100 }],
  observables: [{ type: 'Molecules', name: 'A_tot', pattern: 'A()' }],
  reactions: [],
  reactionRules: [
    { name: 'R1', reactants: ['A()'], products: [], rate: 'k1', isBidirectional: false },
  ],
  simulationPhases: [{ method: 'ode', t_end: 10, n_steps: 10 }],
});

const createResults = (finalA: number): SimulationResults => ({
  headers: ['time', 'A_tot'],
  data: [
    { time: 0, A_tot: 100 },
    { time: 10, A_tot: finalA },
  ],
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mocks = vi.hoisted(() => ({
  parse: vi.fn(),
  simulate: vi.fn(),
  simulatePreparedWithOverrides: vi.fn(),
  onProgress: vi.fn(() => () => {}),
  onWarning: vi.fn(() => () => {}),
  restart: vi.fn(),
  terminate: vi.fn(),
}));

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    parse: mocks.parse,
    simulate: mocks.simulate,
    simulatePreparedWithOverrides: mocks.simulatePreparedWithOverrides,
    onProgress: mocks.onProgress,
    onWarning: mocks.onWarning,
    restart: mocks.restart,
    terminate: mocks.terminate,
  },
}));

vi.mock('../../services/modelCatalog', () => ({
  loadModelCatalog: vi.fn(async () => ({
    defaultModelId: 'test',
    examples: [{ id: 'test', name: 'Test Model', code: TEST_BNGL }],
  })),
  getModelCatalogSync: vi.fn(() => ({
    defaultModelId: 'test',
    examples: [{ id: 'test', name: 'Test Model', code: TEST_BNGL }],
  })),
  findCatalogExampleByQuery: vi.fn(() => undefined),
}));

vi.mock('../../services/modelLoader', () => ({
  loadModelCode: vi.fn(async () => TEST_BNGL),
  setCachedCode: vi.fn(),
  getCachedCode: vi.fn(() => TEST_BNGL),
}));

vi.mock('../../components/ParticleAnimation', () => ({
  ParticleAnimation: () => React.createElement('div', { 'data-testid': 'particle-animation' }),
}));

vi.mock('../../components/Header', () => ({
  Header: () => React.createElement('header', { 'data-testid': 'header' }),
}));

vi.mock('../../components/AboutModal', () => ({
  AboutModal: () => null,
}));

vi.mock('../../components/DesignerPanel', () => ({
  DesignerPanel: () => null,
}));

vi.mock('../../components/EditorPanel', () => ({
  EditorPanel: (props: {
    code: string;
    onCodeChange: (code: string, options?: { immediate?: boolean }) => void;
    onRunQuick: () => void;
    isSimulating: boolean;
  }) =>
    React.createElement(
      'div',
      { 'data-testid': 'editor-panel' },
      React.createElement(
        'button',
        { onClick: props.onRunQuick, disabled: props.isSimulating },
        'Run Quick',
      ),
      React.createElement(ParameterPanel, {
        code: props.code,
        onCodeChange: props.onCodeChange,
      }),
    ),
}));

vi.mock('../../components/VisualizationPanel', () => ({
  VisualizationPanel: (props: {
    results: SimulationResults | null;
    isSimulating: boolean;
  }) =>
    React.createElement(
      'div',
      { 'data-testid': 'viz-panel', 'data-simulating': String(props.isSimulating) },
      props.results ? `A_tot=${props.results.data[1]?.A_tot}` : 'no-results',
    ),
}));

import App from '../../App';

describe('Slider-driven parameter re-solve modal behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.parse.mockImplementation(async () => createModel());
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows SimulationModal for a full simulation but not when moving a parameter slider', async () => {
    const fullRun = createDeferred<SimulationResults>();
    const sliderRun = createDeferred<SimulationResults>();
    mocks.simulate.mockReturnValueOnce(fullRun.promise);
    mocks.simulatePreparedWithOverrides.mockReturnValueOnce(sliderRun.promise);

    render(<App />);

    // Wait for initial catalog model code to populate the ParameterPanel slider
    const slider = await screen.findByLabelText('k1');

    // 1. Trigger a full simulation and verify SimulationModal opens while in flight
    fireEvent.click(screen.getByRole('button', { name: 'Run Quick' }));

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Simulation progress' })).toBeInTheDocument();
    });

    // Resolve the full simulation and verify SimulationModal closes
    await act(async () => {
      fullRun.resolve(createResults(13.5));
      await fullRun.promise;
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Simulation progress' })).not.toBeInTheDocument();
      expect(screen.getByTestId('viz-panel')).toHaveTextContent('A_tot=13.5');
    });

    // 2. Move the parameter slider — should re-solve via simulatePreparedWithOverrides
    // without opening SimulationModal
    fireEvent.change(slider, { target: { value: '0.30103' } });

    await waitFor(() => {
      expect(mocks.simulatePreparedWithOverrides).toHaveBeenCalledTimes(1);
    });

    expect(screen.queryByRole('dialog', { name: 'Simulation progress' })).not.toBeInTheDocument();
    expect(screen.getByTestId('viz-panel')).toHaveAttribute('data-simulating', 'false');

    // Resolve the slider re-solve and verify updated results land on screen
    await act(async () => {
      sliderRun.resolve(createResults(1.83));
      await sliderRun.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId('viz-panel')).toHaveTextContent('A_tot=1.83');
    });
    expect(screen.queryByRole('dialog', { name: 'Simulation progress' })).not.toBeInTheDocument();
  });

  it('keeps SimulationModal open if a full run aborts an in-flight slider re-solve', async () => {
    const firstFullRun = createDeferred<SimulationResults>();
    const sliderRun = createDeferred<SimulationResults>();
    const secondFullRun = createDeferred<SimulationResults>();
    mocks.simulate
      .mockReturnValueOnce(firstFullRun.promise)
      .mockReturnValueOnce(secondFullRun.promise);
    mocks.simulatePreparedWithOverrides.mockReturnValueOnce(sliderRun.promise);

    render(<App />);
    const slider = await screen.findByLabelText('k1');

    // Complete initial full run
    fireEvent.click(screen.getByRole('button', { name: 'Run Quick' }));
    await act(async () => {
      firstFullRun.resolve(createResults(13.5));
      await firstFullRun.promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId('viz-panel')).toHaveTextContent('A_tot=13.5');
    });

    // Start a slider re-solve (modal stays closed)
    fireEvent.change(slider, { target: { value: '0.30103' } });
    await waitFor(() => {
      expect(mocks.simulatePreparedWithOverrides).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('dialog', { name: 'Simulation progress' })).not.toBeInTheDocument();

    // Start a second full run while the slider re-solve is still in flight
    fireEvent.click(screen.getByRole('button', { name: 'Run Quick' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Simulation progress' })).toBeInTheDocument();
    });

    // Unwind the aborted slider re-solve — modal must remain open for the full run
    await act(async () => {
      sliderRun.reject(new DOMException('Simulation replaced.', 'AbortError'));
      await sliderRun.promise.catch(() => {});
    });

    expect(screen.getByRole('dialog', { name: 'Simulation progress' })).toBeInTheDocument();

    // Finish the second full run — modal closes
    await act(async () => {
      secondFullRun.resolve(createResults(5.0));
      await secondFullRun.promise;
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Simulation progress' })).not.toBeInTheDocument();
      expect(screen.getByTestId('viz-panel')).toHaveTextContent('A_tot=5');
    });
  });
});
