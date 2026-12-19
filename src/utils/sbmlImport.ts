import type { BNGLModel } from '../../types';

export interface SbmlAtomizeResult {
  success: boolean;
  bngl?: string;
  error?: string;
  unsupportedPackages?: string[];
  nativeRouteHint?: string;
}

export interface SbmlImportDeps {
  atomize: (
    sbmlXml: string,
    options: {
      timeoutMs: number;
      description: string;
      sourceName: string;
      atomize: boolean;
    }
  ) => Promise<SbmlAtomizeResult>;
  onCodeLoaded: (bngl: string) => void;
  onModelMetadata: (name: string) => void;
  onParse: (bngl: string) => Promise<BNGLModel | null>;
  onStatus: (status: { type: 'info' | 'success' | 'error'; message: string }) => void;
  onTimeoutRestart: () => void;
  timeoutMs: number;
}

/**
 * Atomize an uploaded or BioModels SBML file into BNGL and immediately parse
 * the resulting model so Run, Export NET/ODE, and analysis tabs become ready
 * without requiring a manual Parse click.
 */
export async function importSbmlFile(
  file: Pick<File, 'name' | 'size' | 'text'>,
  deps: SbmlImportDeps
): Promise<BNGLModel | null> {
  deps.onStatus({ type: 'info', message: 'Importing SBML...' });
  try {
    const startedAt = performance.now();
    const text = await file.text();
    console.log(
      `[App][SBML Import] file=${file.name} bytes=${file.size} chars=${text.length} timeoutMs=${deps.timeoutMs}`
    );
    const result = await deps.atomize(text, {
      timeoutMs: deps.timeoutMs,
      description: `SBML import (${file.name})`,
      sourceName: file.name,
      atomize: true,
    });
    if (result.success && result.bngl) {
      const modelName = file.name.replace(/\.[^.]+$/, '');
      deps.onCodeLoaded(result.bngl);
      deps.onModelMetadata(modelName);
      console.log(`[App][SBML Import] success in ${Math.round(performance.now() - startedAt)} ms`);
      const parsedModel = await deps.onParse(result.bngl);
      if (parsedModel) {
        deps.onStatus({ type: 'success', message: 'SBML imported successfully!' });
      }
      return parsedModel;
    }

    const pkgs = result.unsupportedPackages?.length
      ? ` Unsupported SBML packages: ${result.unsupportedPackages.join(', ')}.`
      : '';
    const hint = result.nativeRouteHint
      ? ` Use native Python: ${result.nativeRouteHint}`
      : '';
    const detail = `${result.error || 'Unknown error'}${pkgs}${hint}`;
    deps.onStatus({ type: 'error', message: `Import failed: ${detail}` });
    throw new Error(detail);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const timedOut =
      (e as { name?: string } | null)?.name === 'TimeoutError' || /timed out/i.test(message);
    if (timedOut) {
      deps.onTimeoutRestart();
    }
    deps.onStatus({ type: 'error', message: `Import failed: ${message}` });
    console.error('SBML Import error:', e);
    return null;
  }
}
