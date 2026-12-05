
import * as fs from 'fs';
import * as path from 'path';
import { parseBNGL } from '../services/parseBNGL';
import { BNGXMLWriter } from '@bngplayground/engine';
import { execFileSync } from 'child_process';
import { resolveBNG2Paths } from '../../tools/bng2-paths';

function resolveRuleHubRoot(): string {
    const fromEnv = process.env.RULEHUB_ROOT?.trim();
    if (fromEnv) return path.resolve(fromEnv);
    return path.resolve(process.cwd(), '..', 'RuleHub');
}

async function run() {
    const modelPath = path.join(resolveRuleHubRoot(), 'Tutorials', 'General', 'polymer', 'polymer.bngl');
    console.log(`Loading model: ${modelPath}`);
    const bnglContent = fs.readFileSync(modelPath, 'utf8');

    console.log('Parsing BNGL...');
    const model = parseBNGL(bnglContent);

    console.log('Generating BNGXML...');
    const xml = BNGXMLWriter.write(model);
    const xmlPath = path.resolve('temp_parity_polymer', 'polymer_web.xml');
    fs.writeFileSync(xmlPath, xml);

    console.log('Running NFsim (local)...');
    // Assuming NFsim is in the path. If not, we might need the absolute path.
    // Based on project structure, NFsim might be a WASM module or a binary.
    // However, for parity check, we usually compare the XML first if NFsim binary isn't easily runnable.
    // Let's try to run NFsim if it exists.
    try {
        const nfsimPath = process.env.NFSIM_PATH || resolveBNG2Paths().nfsim || 'NFsim';
        const gdatPath = path.resolve('temp_parity_polymer', 'polymer_web.gdat');
        const nfsimArgs = ['-xml', xmlPath, '-v', '-t', '0.01', '-osteps', '10', '-o', gdatPath];
        console.log(`Executing: ${nfsimPath} ${nfsimArgs.join(' ')}`);
        const out = execFileSync(nfsimPath, nfsimArgs, { encoding: 'utf8' });
        console.log('NFsim stdout:', out);
        console.log(`Web simulator NFsim output saved to: ${gdatPath}`);
    } catch (e) {
        console.error('Failed to run NFsim binary:', e);
    }
}

run().catch(console.error);
