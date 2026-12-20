import { describe, expect, it, vi, beforeEach } from 'vitest';
import { exportToSedMLWithBng3, normalizeSedMLMethod } from '../../services/exportSedML';
import { exportToOMEXWithBng3 } from '../../services/exportOMEX';
import { bnglService } from '../../services/bnglService';
import type { BNGLModel } from '../../types';

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    interchangeExport: vi.fn(),
  },
}));

const makeModel = (phaseMethod?: 'ode' | 'ssa' | 'nf' | 'nfsim' | 'pla' | 'psa'): BNGLModel => ({
  name: 'test_model',
  parameters: {},
  moleculeTypes: [],
  species: [],
  observables: [],
  reactions: [],
  reactionRules: [],
  ...(phaseMethod
    ? {
        simulationPhases: [{ method: phaseMethod, t_start: 0, t_end: 10, n_steps: 50 }],
      }
    : {}),
});

describe('SED-ML and OMEX export method normalization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolves default/Auto method using authored model phases or ode fallback', () => {
    expect(normalizeSedMLMethod('default')).toBe('ode');
    expect(normalizeSedMLMethod(undefined)).toBe('ode');
    expect(normalizeSedMLMethod('default', makeModel())).toBe('ode');
    expect(normalizeSedMLMethod('default', makeModel('ssa'))).toBe('ssa');
    expect(normalizeSedMLMethod('default', makeModel('nf'))).toBe('nf');
    expect(normalizeSedMLMethod('default', makeModel('nfsim'))).toBe('nf');
    expect(normalizeSedMLMethod('nfsim')).toBe('nf');
  });

  it('throws an actionable error for unsupported SED-ML methods like PLA/PSA', () => {
    expect(() => normalizeSedMLMethod('pla')).toThrow(/ODE, SSA, and NFsim/i);
    expect(() => normalizeSedMLMethod('psa')).toThrow(/ODE, SSA, and NFsim/i);
  });

  it('normalizes default method to ode before calling bnglService.interchangeExport for SED-ML', async () => {
    (bnglService.interchangeExport as ReturnType<typeof vi.fn>).mockResolvedValue({
      text: '<?xml version="1.0"?><sedML/>',
      provenance: { bng3_commit: 'abc123', abi_version: 65536 },
    });

    const xml = await exportToSedMLWithBng3('begin model\nend model', {
      modelName: 'AB',
      method: 'default',
      t_end: 20,
      n_steps: 40,
    });

    expect(xml).toContain('sedML');
    expect(bnglService.interchangeExport).toHaveBeenCalledWith(
      'sedml',
      expect.objectContaining({
        exportOptions: expect.objectContaining({
          method: 'ode',
          t_end: 20,
          n_steps: 40,
        }),
      }),
    );
  });

  it('normalizes default method to ode before calling bnglService.interchangeExport for OMEX', async () => {
    (bnglService.interchangeExport as ReturnType<typeof vi.fn>).mockResolvedValue({
      files: [
        { path: 'manifest.xml', content: '<omexManifest/>' },
        { path: 'experiment.sedml', content: '<sedML/>' },
      ],
    });

    const bytes = await exportToOMEXWithBng3('begin model\nend model', {
      modelName: 'AB',
      simulationOptions: {
        method: 'default',
        t_end: 10,
        n_steps: 50,
      },
    });

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bnglService.interchangeExport).toHaveBeenCalledWith(
      'omex',
      expect.objectContaining({
        exportOptions: expect.objectContaining({
          simulation_options: expect.objectContaining({
            method: 'ode',
            t_end: 10,
            n_steps: 50,
          }),
        }),
      }),
    );
  });
});
