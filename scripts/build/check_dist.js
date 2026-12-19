#!/usr/bin/env node
// Build & bundle integrity check for PR-P5 cutover:
//   1. No unguarded Node built-ins in client-facing dist/ JS
//   2. Zero legacy engine modules (@bngplayground/engine, antlr4ts, SimulationLoop,
//      NetworkGenerator, NFsimRunner, cvode_loader, libsbml) in ANY dist/ JS or chunk
//   3. Zero legacy WASM files (cvode, nfsim, nauty, igraph, libbng, libsbml, spatial)
//      in dist/ or public/
//   4. Required pinned BNG3 WASMs + manifest exist in dist/bng3/ and public/bng3/
import { createHash } from 'crypto';
import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';

const ROOT = process.cwd();
const DIST = path.resolve(ROOT, 'dist');
const PUBLIC = path.resolve(ROOT, 'public');

const nodeBuiltinPatterns = [
  /require\(['"]fs['"]\)/g,
  /require\(['"]path['"]\)/g,
  /require\(['"]sharp['"]\)/g,
  /require\(['"]onnxruntime-node['"]\)/g,
  /import\s+.*\s+from\s+['"]fs['"]/g,
  /import\s+.*\s+from\s+['"]path['"]/g,
  /import\s+.*\s+from\s+['"]sharp['"]/g,
  /import\s+.*\s+from\s+['"]onnxruntime-node['"]/g,
  /import\(['"]fs['"]\)/g,
  /import\(['"]path['"]\)/g,
  /import\(['"]sharp['"]\)/g,
  /import\(['"]onnxruntime-node['"]\)/g,
];

const forbiddenLegacyBundleMarkers = [
  { label: '@bngplayground/engine', re: /@bngplayground\/engine/ },
  { label: 'antlr4ts', re: /\bantlr4ts\b|LexerATNSimulator|ParserATNSimulator|ATNDeserializer/ },
  { label: 'SimulationLoop', re: /\bSimulationLoop\b/ },
  { label: 'NetworkGenerator', re: /\bNetworkGenerator\b/ },
  { label: 'NFsimRunner', re: /\bNFsimRunner\b|validateModelForNFsim/ },
  { label: 'cvode_loader', re: /\bcvode_loader\b/ },
  { label: 'libsbml', re: /\blibsbmljs_stable\b|\blibsbml\.wasm\b/ },
  { label: 'BNGLParser', re: /\bBNGLParser\b/ },
  { label: 'tsAnalyseGraph', re: /\btsAnalyseGraph\b/ },
  { label: 'ReactionInformationTheory', re: /analyzeReactionInformation|ReactionInformationTheory/ },
  { label: 'nelderMead', re: /\bnelderMead\b/ },
  { label: 'NeuralODESurrogate', re: /\bNeuralODESurrogate\b/ },
];

const forbiddenLegacyAssets = new Set([
  'cvode.js',
  'cvode.wasm',
  'nfsim.js',
  'nfsim.wasm',
  'nauty.wasm',
  'igraph.wasm',
  'libbng.wasm',
  'libsbml.wasm',
  'spatial.wasm',
]);

const requiredBng3Files = [
  'bng3_finite.mjs',
  'bng3_finite.wasm',
  'bng3_nf.mjs',
  'bng3_nf.wasm',
  'bng3_interchange.mjs',
  'bng3_interchange.wasm',
  'bng3-wasm-manifest.json',
];

function walk(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    const res = path.resolve(dir, e.name);
    if (e.isDirectory()) files.push(...walk(res));
    else files.push(res);
  }
  return files;
}

if (!statSync(DIST, { throwIfNoEntry: false })) {
  console.error('No dist/ directory found — run build first');
  process.exit(2);
}

const distFiles = walk(DIST);
const publicFiles = statSync(PUBLIC, { throwIfNoEntry: false }) ? walk(PUBLIC) : [];

const problems = [];

// 1 & 2. Inspect ALL dist/ JS and MJS chunks (excluding BNG3 Emscripten runtime glue under dist/bng3/)
const jsFiles = distFiles.filter((f) => {
  if (!f.endsWith('.js') && !f.endsWith('.mjs')) return false;
  const rel = path.relative(DIST, f);
  return !rel.startsWith(`bng3${path.sep}`);
});

for (const f of jsFiles) {
  const content = readFileSync(f, 'utf8');
  for (const p of nodeBuiltinPatterns) {
    for (const m of content.matchAll(p)) {
      const idx = m.index || 0;
      const pre = content.slice(Math.max(0, idx - 1000), idx);
      if (/globalThis\.process|process\.versions|typeof process|process\.env|globalThis\.process\?/.test(pre)) {
        continue;
      }
      problems.push(`${f}: unexpected Node built-in ${p.toString()}`);
    }
  }
  for (const marker of forbiddenLegacyBundleMarkers) {
    if (marker.re.test(content)) {
      problems.push(`${f}: contains forbidden legacy bundle marker "${marker.label}"`);
    }
  }
}

// 3. Ensure ZERO legacy WASM / loader artifacts exist in dist/ or public/
for (const [label, files] of [['dist', distFiles], ['public', publicFiles]]) {
  for (const f of files) {
    const base = path.basename(f);
    if (forbiddenLegacyAssets.has(base)) {
      problems.push(`${label}: forbidden legacy asset "${path.relative(ROOT, f)}"`);
    }
  }
}

// 4. Verify required BNG3 WASMs & manifest exist and match pinned SHA-256 digests across dist, public, and src/config
const manifestLocations = [
  ['dist/bng3', path.join(DIST, 'bng3')],
  ['public/bng3', path.join(PUBLIC, 'bng3')],
];
for (const [label, dir] of manifestLocations) {
  for (const file of requiredBng3Files) {
    if (!statSync(path.join(dir, file), { throwIfNoEntry: false })) {
      problems.push(`${label}: missing required BNG3 artifact "${file}"`);
    }
  }
}

const tryReadFile = (filePath, encoding) => {
  try {
    return encoding ? readFileSync(filePath, encoding) : readFileSync(filePath);
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
};

const configManifestPath = path.resolve(ROOT, 'src/config/bng3-wasm-manifest.json');
const refRaw = tryReadFile(configManifestPath, 'utf8');
if (refRaw === null) {
  problems.push('src/config: missing bng3-wasm-manifest.json');
} else {
  const manifest = JSON.parse(refRaw);
  const normalizeEmsdk = (v) => String(v || '').replace(/-git$/, '');
  if (manifest.ci_emsdk_pin && normalizeEmsdk(manifest.emsdk_version) !== normalizeEmsdk(manifest.ci_emsdk_pin)) {
    const msg = `bng3-wasm-manifest.json: emsdk_version (${manifest.emsdk_version}) !== ci_emsdk_pin (${manifest.ci_emsdk_pin})`;
    if (process.env.CI) {
      problems.push(msg);
    } else {
      console.warn(`WARN: ${msg} (allowed outside CI)`);
    }
  }
  for (const [label, dir] of manifestLocations) {
    const mPath = path.join(dir, 'bng3-wasm-manifest.json');
    const localManifestRaw = tryReadFile(mPath, 'utf8');
    if (localManifestRaw !== null && localManifestRaw !== refRaw) {
      problems.push(`${label}: bng3-wasm-manifest.json differs from src/config/bng3-wasm-manifest.json`);
    }
    for (const mod of Object.values(manifest.modules || {})) {
      for (const entry of [mod.js, mod.wasm]) {
        const assetPath = path.join(dir, entry.path);
        const assetBytes = tryReadFile(assetPath);
        if (assetBytes === null) continue;
        const actualSha = createHash('sha256').update(assetBytes).digest('hex');
        if (actualSha !== entry.sha256) {
          problems.push(`${label}/${entry.path}: sha256 mismatch (${actualSha} !== ${entry.sha256})`);
        }
      }
    }
  }
}

if (problems.length > 0) {
  console.error('ERROR: Build verification failed:');
  for (const p of problems) console.error(` - ${p}`);
  process.exit(1);
}

console.log(`OK: Verified ${jsFiles.length} dist JS chunks and ${requiredBng3Files.length} BNG3 WASM artifacts (zero legacy modules/WASMs).`);
process.exit(0);
