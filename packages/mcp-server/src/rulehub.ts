import { RuleHubClient } from '../../rulehub/src/index.js';
import { loadBundledRuleHubCatalog } from './services/rulehubCatalog.js';

export * from '../../rulehub/src/index.js';

export function createDefaultRuleHubClient(): RuleHubClient {
  const offlineFlag = process.env.RULEHUB_OFFLINE?.trim().toLowerCase();
  const offlineOnly = offlineFlag === '1' || offlineFlag === 'true';
  return new RuleHubClient({
    fallbackManifest: loadBundledRuleHubCatalog,
    offlineOnly,
    requestTimeoutMs: 2500,
  });
}
