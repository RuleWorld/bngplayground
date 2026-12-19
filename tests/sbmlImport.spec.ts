import { describe, it, expect, vi } from 'vitest';
import { importSbmlFile } from '../src/utils/sbmlImport';
import type { BNGLModel } from '../types';

const SAMPLE_BNGL = `begin model
begin parameters
  kf 0.1
end parameters
begin molecule types
  A()
end molecule types
begin seed species
  A() 10
end seed species
begin observables
  Molecules ObsA A()
end observables
begin reaction rules
  A() -> 0 kf
end reaction rules
end model`;

const MOCK_PARSED_MODEL = {
  name: 'exported_model',
  parameters: { kf: 0.1 },
  moleculeTypes: [{ name: 'A', components: [] }],
  species: [{ name: 'A()', initialConcentration: 10 }],
  observables: [{ type: 'Molecules', name: 'ObsA', pattern: 'A()' }],
  reactions: [],
  reactionRules: [],
} as unknown as BNGLModel;

describe('importSbmlFile auto-parse regression', () => {
  it('loads atomized BNGL, updates model metadata, auto-parses, and reports success', async () => {
    const order: string[] = [];
    const onCodeLoaded = vi.fn(() => order.push('load'));
    const onModelMetadata = vi.fn(() => order.push('meta'));
    const onParse = vi.fn(async () => {
      order.push('parse');
      return MOCK_PARSED_MODEL;
    });
    const onStatus = vi.fn();
    const onTimeoutRestart = vi.fn();

    const file = {
      name: 'BIOMD0000000123.sbml',
      size: 128,
      text: async () => '<sbml />',
    };

    const parsed = await importSbmlFile(file, {
      atomize: vi.fn(async () => ({ success: true, bngl: SAMPLE_BNGL })),
      onCodeLoaded,
      onModelMetadata,
      onParse,
      onStatus,
      onTimeoutRestart,
      timeoutMs: 30_000,
    });

    expect(parsed).toBe(MOCK_PARSED_MODEL);
    expect(onCodeLoaded).toHaveBeenCalledWith(SAMPLE_BNGL);
    expect(onModelMetadata).toHaveBeenCalledWith('BIOMD0000000123');
    expect(onParse).toHaveBeenCalledWith(SAMPLE_BNGL);
    expect(order).toEqual(['load', 'meta', 'parse']);
    expect(onStatus).toHaveBeenLastCalledWith({
      type: 'success',
      message: 'SBML imported successfully!',
    });
    expect(onTimeoutRestart).not.toHaveBeenCalled();
  });

  it('does not claim success when auto-parse fails after atomization', async () => {
    const onStatus = vi.fn();
    const file = {
      name: 'broken.xml',
      size: 64,
      text: async () => '<sbml />',
    };

    const parsed = await importSbmlFile(file, {
      atomize: vi.fn(async () => ({ success: true, bngl: 'begin model\nbroken' })),
      onCodeLoaded: vi.fn(),
      onModelMetadata: vi.fn(),
      onParse: vi.fn(async () => null),
      onStatus,
      onTimeoutRestart: vi.fn(),
      timeoutMs: 30_000,
    });

    expect(parsed).toBeNull();
    expect(onStatus).not.toHaveBeenCalledWith({
      type: 'success',
      message: 'SBML imported successfully!',
    });
  });

  it('restarts worker on atomization timeout and reports error', async () => {
    const onStatus = vi.fn();
    const onTimeoutRestart = vi.fn();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const timeoutErr = new Error('Operation timed out');
    timeoutErr.name = 'TimeoutError';

    const parsed = await importSbmlFile(
      { name: 'slow.sbml', size: 100, text: async () => '<sbml />' },
      {
        atomize: vi.fn(async () => {
          throw timeoutErr;
        }),
        onCodeLoaded: vi.fn(),
        onModelMetadata: vi.fn(),
        onParse: vi.fn(),
        onStatus,
        onTimeoutRestart,
        timeoutMs: 1_000,
      }
    );

    errSpy.mockRestore();
    expect(parsed).toBeNull();
    expect(onTimeoutRestart).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenLastCalledWith({
      type: 'error',
      message: 'Import failed: Operation timed out',
    });
  });
});
