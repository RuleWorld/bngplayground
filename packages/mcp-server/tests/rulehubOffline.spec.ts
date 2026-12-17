import { describe, expect, it } from 'vitest';
import { RuleHubClient, createDefaultRuleHubClient } from '../src/rulehub.js';
import { loadBundledRuleHubCatalog } from '../src/services/rulehubCatalog.js';
import { searchRuleHubModels } from '../src/services/rulehubSearch.js';

describe('Bundled offline RuleHub catalog and fallback', () => {
  it('loads the bundled RuleHub catalog metadata offline', async () => {
    const catalog = await loadBundledRuleHubCatalog();
    expect(catalog.totalModels).toBeGreaterThan(400);
    expect(catalog.models.length).toBe(catalog.totalModels);
  });

  it('falls back to bundled catalog when default manifest fetch fails', async () => {
    const client = new RuleHubClient({
      fetchImpl: async () => {
        throw new Error('offline network failure');
      },
      fallbackManifest: loadBundledRuleHubCatalog,
    });

    const manifest = await client.getManifest();
    expect(manifest.revision).toBe('bundled-offline');
    expect(manifest.models.length).toBeGreaterThan(400);
  });

  it('does not silently fall back when an explicit custom manifestUrl fails', async () => {
    const client = new RuleHubClient({
      manifestUrl: 'https://custom.rulehub.invalid/manifest.json',
      fetchImpl: async () => {
        throw new Error('custom url failed');
      },
      fallbackManifest: loadBundledRuleHubCatalog,
    });

    await expect(client.getManifest()).rejects.toThrow('RuleHub manifest fetch failed');
  });

  it('searches bundled RuleHub models offline with RULEHUB_OFFLINE=1', async () => {
    const previous = process.env.RULEHUB_OFFLINE;
    process.env.RULEHUB_OFFLINE = '1';
    try {
      const client = createDefaultRuleHubClient();
      const res = await searchRuleHubModels(
        { query: 'EGFR signaling', limit: 5, bng2_compatible: true },
        { client },
      );
      expect(res.search_mode).toBe('lexical_fallback');
      expect(res.rulehub.revision).toBe('bundled-offline');
      expect(res.results.length).toBeGreaterThan(0);
      expect(res.results[0].resource_uri).toMatch(/^rulehub:\/\/model\//);
    } finally {
      if (previous === undefined) delete process.env.RULEHUB_OFFLINE;
      else process.env.RULEHUB_OFFLINE = previous;
    }
  });
});
