import { describe, it, expect, vi } from 'vitest';
import { AutoSaveController } from '../../services/workspace/autoSaveController';
import { InMemoryProvider } from '../../services/workspace/providers/inMemoryProvider';
import { hashContent, type ConflictInfo, type FileStat } from '../../services/workspace/types';

describe('AutoSaveController', () => {
  it('coalesces 60Hz burst edits (parameter slider drag) into a single disk write', async () => {
    let now = 10_000;
    const provider = new InMemoryProvider({
      initialFiles: { 'model.bngl': 'kf 1.0' },
      clock: () => (now += 100),
    });
    const writeSpy = vi.spyOn(provider, 'writeFile');

    const initialRead = await provider.readFile('model.bngl');
    let baseline = { lastKnownMtime: initialRead.stat.lastModified, lastKnownHash: initialRead.hash };
    const savedEvents: string[] = [];

    const controller = new AutoSaveController(
      {
        getProvider: () => provider,
        getBaseline: () => baseline,
        onSaving: () => {},
        onSaved: (_path, content, stat, hash) => {
          baseline = { lastKnownMtime: stat.lastModified, lastKnownHash: hash };
          savedEvents.push(content);
        },
        onConflict: () => {
          throw new Error('Unexpected conflict');
        },
        onError: (_p, msg) => {
          throw new Error(msg);
        },
      },
      { debounceMs: 40 }
    );

    // Simulate 30 rapid slider-drag frames
    for (let i = 1; i <= 30; i++) {
      controller.schedule('model.bngl', `kf ${(1 + i * 0.1).toFixed(2)}`);
    }

    await new Promise((r) => setTimeout(r, 90));

    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(savedEvents).toEqual(['kf 4.00']);
    expect((await provider.readFile('model.bngl')).content).toBe('kf 4.00');
    controller.dispose();
  });

  it('serializes overlapping writes per file so two writes never run concurrently', async () => {
    let now = 20_000;
    const provider = new InMemoryProvider({
      initialFiles: { 'model.bngl': 'v0' },
      clock: () => (now += 50),
    });
    const initialRead = await provider.readFile('model.bngl');
    let baseline = { lastKnownMtime: initialRead.stat.lastModified, lastKnownHash: initialRead.hash };

    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    const origWrite = provider.writeFile.bind(provider);
    vi.spyOn(provider, 'writeFile').mockImplementation(async (path, content): Promise<FileStat> => {
      activeWrites++;
      maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
      await new Promise((r) => setTimeout(r, 25));
      try {
        return await origWrite(path, content);
      } finally {
        activeWrites--;
      }
    });

    const controller = new AutoSaveController(
      {
        getProvider: () => provider,
        getBaseline: () => baseline,
        onSaving: () => {},
        onSaved: (_path, _content, stat, hash) => {
          baseline = { lastKnownMtime: stat.lastModified, lastKnownHash: hash };
        },
        onConflict: () => {
          throw new Error('Unexpected conflict');
        },
        onError: (_p, msg) => {
          throw new Error(msg);
        },
      },
      { debounceMs: 10 }
    );

    controller.schedule('model.bngl', 'v1');
    const firstFlush = controller.flush('model.bngl');
    // Trigger more edits while v1 write is in flight
    controller.schedule('model.bngl', 'v2');
    void controller.flush('model.bngl');
    controller.schedule('model.bngl', 'v3');
    void controller.flush('model.bngl');

    await firstFlush;
    await controller.flushAll();

    expect(maxConcurrentWrites).toBe(1);
    expect((await provider.readFile('model.bngl')).content).toBe('v3');
    controller.dispose();
  });

  it('pauses auto-save and reports conflict instead of clobbering external disk edits', async () => {
    let now = 30_000;
    const provider = new InMemoryProvider({
      initialFiles: { 'egfr.bngl': 'original' },
      clock: () => (now += 100),
    });
    const initialRead = await provider.readFile('egfr.bngl');
    let baseline = { lastKnownMtime: initialRead.stat.lastModified, lastKnownHash: initialRead.hash };

    const conflicts: ConflictInfo[] = [];
    const controller = new AutoSaveController(
      {
        getProvider: () => provider,
        getBaseline: () => baseline,
        onSaving: () => {},
        onSaved: (_path, _content, stat, hash) => {
          baseline = { lastKnownMtime: stat.lastModified, lastKnownHash: hash };
        },
        onConflict: (c) => conflicts.push(c),
        onError: (_p, msg) => {
          throw new Error(msg);
        },
      },
      { debounceMs: 20 }
    );

    // External tool (VS Code / git checkout) modifies disk file
    provider.simulateExternalEdit('egfr.bngl', 'external-disk-edit', now + 5000);

    // User edits in browser
    controller.schedule('egfr.bngl', 'local-browser-edit');
    await controller.flush('egfr.bngl');

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].diskContent).toBe('external-disk-edit');
    expect(conflicts[0].localContent).toBe('local-browser-edit');
    // Disk must NOT have been overwritten
    expect((await provider.readFile('egfr.bngl')).content).toBe('external-disk-edit');

    // Subsequent edits remain paused until resolved
    controller.schedule('egfr.bngl', 'more-local-edits');
    await controller.flush('egfr.bngl');
    expect((await provider.readFile('egfr.bngl')).content).toBe('external-disk-edit');

    // Resolving with "Keep Mine" forces overwrite and updates baseline
    await controller.forceOverwrite('egfr.bngl', 'local-browser-edit');
    expect((await provider.readFile('egfr.bngl')).content).toBe('local-browser-edit');
    expect(baseline.lastKnownHash).toBe(hashContent('local-browser-edit'));
    controller.dispose();
  });
});
