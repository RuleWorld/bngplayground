import { describe, it, expect, vi, beforeEach } from 'vitest';
import { exportToNet, exportToNetWithBng3 } from '../../services/exportNet';
import { bnglService } from '../../services/bnglService';
import type { BNGLModel } from '../../types';

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    interchangeExport: vi.fn().mockResolvedValue({
      text: 'begin species\n1 A() 10\nend species',
      files: [],
      provenance: { bng3_commit: 'aef78a02062db8acd18d4ad025297012ed94ee24', abi_version: 65536 },
    }),
  },
}));

describe('exportToNet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes BNG3 interchange export and stamps provenance header', async () => {
    const text = await exportToNetWithBng3('begin model\nend model', { k1: 2 });
    expect(bnglService.interchangeExport).toHaveBeenCalledWith('net', {
      bnglSource: 'begin model\nend model',
      parameterOverrides: { k1: 2 },
    });
    expect(text).toContain('# BNG3 commit: aef78a02062db8acd18d4ad025297012ed94ee24');
    expect(text).toContain('begin species');
  });

  it('requires BNGL source when calling exportToNet without registered source', async () => {
    await expect(exportToNet({ name: 'Test' } as BNGLModel)).rejects.toThrow(/requires original BNGL source/i);
  });

  it('forwards explicit bnglSource in exportToNet', async () => {
    const text = await exportToNet({ name: 'Test' } as BNGLModel, undefined, 'begin model\nend model');
    expect(text).toContain('begin species');
  });
});
