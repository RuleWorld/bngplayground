import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRuleHubCatalogFromRepo } from '../dist/packages/mcp-server/src/services/rulehubCatalog.js';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(scriptDir, '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const distDir = resolve(pkgRoot, 'dist');

mkdirSync(distDir, { recursive: true });
const catalog = await buildRuleHubCatalogFromRepo(repoRoot);
const catalogPath = resolve(distDir, 'rulehub-catalog.json');
writeFileSync(catalogPath, JSON.stringify(catalog));

const binEntry = resolve(distDir, 'packages', 'mcp-server', 'src', 'index.js');
chmodSync(binEntry, 0o755);

console.log(`Bundled offline RuleHub catalog (${catalog.totalModels} models) -> ${catalogPath}`);
