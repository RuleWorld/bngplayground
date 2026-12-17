import { describe, it, expect, vi, beforeEach } from 'vitest';
import JSZip from 'jszip';
import { exportToOMEX, exportToOMEXWithBng3 } from '../../services/exportOMEX';
import { bnglService } from '../../services/bnglService';
import type { BNGLModel } from '../../types';

vi.mock('../../services/bnglService', () => ({
  bnglService: {
    interchangeExport: vi.fn().mockResolvedValue({
      text: '',
      files: [
        { path: 'manifest.xml', mime_type: 'application/xml', content: '<omexManifest/>' },
        { path: 'model.bngl', mime_type: 'text/plain', content: 'begin model\nend model' },
      ],
      provenance: { bng3_commit: 'aef78a02062db8acd18d4ad025297012ed94ee24', abi_version: 65536 },
    }),
  },
}));

describe('exportToOMEX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('packages BNG3 OMEX archive entries into a valid ZIP archive', async () => {
    const bytes = await exportToOMEXWithBng3('begin model\nend model', {
      modelName: 'TestModel',
      simulationOptions: { method: 'ode', t_end: 10, n_steps: 20 },
    });

    expect(bnglService.interchangeExport).toHaveBeenCalledWith('omex', expect.objectContaining({
      bnglSource: 'begin model\nend model',
    }));

    const zip = await JSZip.loadAsync(bytes);
    expect(Object.keys(zip.files)).toContain('manifest.xml');
    expect(Object.keys(zip.files)).toContain('model.bngl');
  });

  it('forwards exportToOMEX to BNG3 interchange and fails explicitly without BNGL source', async () => {
    await expect(exportToOMEX({ name: 'TestModel' } as BNGLModel, '')).rejects.toThrow(/requires original BNGL source/i);

    const bytes = await exportToOMEX({ name: 'TestModel' } as BNGLModel, 'begin model\nend model');
    expect(bytes.byteLength).toBeGreaterThan(0);
  });
});
