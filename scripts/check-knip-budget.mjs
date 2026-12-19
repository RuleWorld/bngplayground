#!/usr/bin/env node
// scripts/check-knip-budget.mjs
// -------------------------------------------------------------------------
// Ratchet gate for TypeScript/JavaScript dead code powered by Knip.
// Fails CI if any dead-code category increases above the committed baseline
// in .knip-budget.json while existing findings are progressively removed or
// ported upstream to RuleWorld/BNG3.
//
// Usage:
//   npm run check:dead-code                       # enforce baseline
//   node scripts/check-knip-budget.mjs --write    # update .knip-budget.json
//   npm run knip                                  # full interactive report
// -------------------------------------------------------------------------

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const BASELINE_PATH = path.join(process.cwd(), '.knip-budget.json');
const KNIP_BIN = path.join(process.cwd(), 'node_modules', 'knip', 'bin', 'knip.js');

const CATEGORIES = [
  'files',
  'dependencies',
  'devDependencies',
  'exports',
  'types',
  'duplicates',
  'unlisted',
  'unresolved',
];

function runKnipJson() {
  if (!fs.existsSync(KNIP_BIN)) {
    throw new Error(`Knip binary not found at ${KNIP_BIN}. Run: npm install --legacy-peer-deps`);
  }
  try {
    const stdout = execFileSync(process.execPath, [KNIP_BIN, '--reporter', 'json', '--no-progress'], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(stdout);
  } catch (err) {
    if (err && typeof err === 'object' && 'stdout' in err && typeof err.stdout === 'string' && err.stdout.trim()) {
      return JSON.parse(err.stdout);
    }
    throw err;
  }
}

function summarizeReport(report) {
  const counts = new Map(CATEGORIES.map((category) => [category, 0]));
  const unusedFiles = [];
  const unusedDeps = [];
  const unusedDevDeps = [];

  for (const entry of report.issues ?? []) {
    for (const category of CATEGORIES) {
      const items = Array.isArray(entry[category]) ? entry[category] : [];
      counts.set(category, (counts.get(category) ?? 0) + items.length);
    }
    if (Array.isArray(entry.files) && entry.files.length > 0) {
      unusedFiles.push(entry.file);
    }
    for (const dep of entry.dependencies ?? []) {
      unusedDeps.push(dep.name ?? String(dep));
    }
    for (const dep of entry.devDependencies ?? []) {
      unusedDevDeps.push(dep.name ?? String(dep));
    }
  }

  return {
    counts: Object.fromEntries(counts),
    unusedFiles: unusedFiles.sort(),
    unusedDeps: unusedDeps.sort(),
    unusedDevDeps: unusedDevDeps.sort(),
  };
}

function writeStepSummary(baseline, current, unusedFiles, unusedDeps, unusedDevDeps) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;

  const rows = CATEGORIES.map((category) => {
    const base = baseline[category] ?? 0;
    const cur = current[category] ?? 0;
    const status = cur > base ? 'FAIL (+)' : cur < base ? 'improved (-)' : 'ok (=)';
    return `| \`${category}\` | ${base} | ${cur} | ${status} |`;
  }).join('\n');

  const lines = [
    '### Dead Code Budget (Knip)',
    '',
    '| Category | Baseline | Current | Status |',
    '| --- | ---: | ---: | --- |',
    rows,
    '',
    `- Unused files (${unusedFiles.length}): ${unusedFiles.length > 0 ? unusedFiles.map((f) => `\`${f}\``).join(', ') : 'none'}`,
    `- Unused dependencies (${unusedDeps.length}): ${unusedDeps.length > 0 ? unusedDeps.map((d) => `\`${d}\``).join(', ') : 'none'}`,
    `- Unused devDependencies (${unusedDevDeps.length}): ${unusedDevDeps.length > 0 ? unusedDevDeps.map((d) => `\`${d}\``).join(', ') : 'none'}`,
    '',
  ];
  fs.appendFileSync(summaryPath, lines.join('\n'));
}

const report = runKnipJson();
const { counts: current, unusedFiles, unusedDeps, unusedDevDeps } = summarizeReport(report);

if (process.argv.includes('--write')) {
  fs.writeFileSync(BASELINE_PATH, JSON.stringify(current, null, 2) + '\n');
  console.log('Wrote .knip-budget.json baseline:', current);
  process.exit(0);
}

if (!fs.existsSync(BASELINE_PATH)) {
  console.error(`Missing ${BASELINE_PATH}. Run: node scripts/check-knip-budget.mjs --write`);
  process.exit(1);
}

const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
let failed = false;

for (const category of CATEGORIES) {
  const base = baseline[category] ?? 0;
  const cur = current[category] ?? 0;
  const arrow = cur > base ? 'UP' : cur < base ? 'down' : '=';
  console.log(`${category}: ${base} -> ${cur} (${arrow})`);
  if (cur > base) failed = true;
}

writeStepSummary(baseline, current, unusedFiles, unusedDeps, unusedDevDeps);

if (failed) {
  console.error('\nDead-code count increased above .knip-budget.json.');
  console.error('Run `npm run knip` to inspect newly introduced unused files, exports, types, or dependencies.');
  console.error('Remove the dead code, or update knip.json if it is a legitimate new entrypoint.');
  process.exit(1);
}

console.log('\nOK — no new dead code above baseline. Run `npm run knip` to inspect remaining grandfathered items.');
