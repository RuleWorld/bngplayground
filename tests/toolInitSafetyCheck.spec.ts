import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IGNORED_EXTERNAL_CONSOLE_ERRORS,
  RUNTIME_CONSOLE_ERROR_PATTERN,
  filterRuntimeConsoleErrors,
  isRuntimeConsoleError,
} from '../scripts/tool_init_safety_check.mjs';

const ANTLR_EOF_NFSIM_EXEC_DUMP =
  "[console.error] line 1:0 mismatched input '<EOF>' expecting {'seed', 'groups', 'simulate_ode', 'simulate_ssa', 'simulate_nf', 'nfsim_exec', 'end'}";

const ANTLR_OTHER_SYNTAX_NFSIM_EXEC_DUMPS = [
  "[console.error] line 12:4 no viable alternative at input 'foo' expecting {'model', 'nfsim_exec', 'end'}",
  "[console.error] line 3:8 extraneous input 'bar' expecting {'seed', 'nfsim_exec'}",
  "[console.error] line 5:2 missing ';' at 'end' expecting {'actions', 'nfsim_exec'}",
  "[console.error] line 2:1 token recognition error at: '@' expecting {'groups', 'nfsim_exec'}",
];

const IGNORED_CASES: Array<{ label: string; message: string }> = [
  {
    label: 'exact ANTLR4 <EOF> token dump containing nfsim_exec',
    message: ANTLR_EOF_NFSIM_EXEC_DUMP,
  },
  ...ANTLR_OTHER_SYNTAX_NFSIM_EXEC_DUMPS.map((message, index) => ({
    label: `ANTLR4 syntax dump variant #${index + 1} containing nfsim_exec`,
    message,
  })),
  {
    label: 'Monaco default language strings load failure',
    message: '[console.error] Failed trying to load default language strings for monaco-editor',
  },
  {
    label: 'Monaco CDN simpleWorker.nls.js load error',
    message:
      '[console.error] Failed to load resource: https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs/base/worker/simpleWorker.nls.js',
  },
  {
    label: 'unrelated React / UI console noise',
    message: '[console.error] Warning: Each child in a list should have a unique "key" prop.',
  },
  {
    label: 'unrelated benign console error',
    message: '[console.error] ResizeObserver loop completed with undelivered notifications.',
  },
];

const RETAINED_CASES: Array<{ label: string; message: string }> = [
  // Real nfsim errors including compound identifiers
  {
    label: 'nfsim_init identifier error',
    message: '[console.error] nfsim_init returned non-zero status code 1',
  },
  {
    label: 'nfsimError identifier',
    message: '[page error] Uncaught nfsimError: invalid molecule type',
  },
  {
    label: 'NFsimRunner identifier',
    message: '[console.error] NFsimRunner crashed during trajectory generation',
  },
  {
    label: 'run_nfsim identifier',
    message: '[console.error] Error inside run_nfsim call',
  },
  {
    label: 'Failed to load nfsim.wasm',
    message: '[console.error] Failed to load nfsim.wasm (404 Not Found)',
  },
  {
    label: 'nfsim initialization failed',
    message: '[console.error] nfsim initialization failed in worker',
  },
  // BNG3 WASM module errors
  {
    label: 'bng3_finite module error',
    message: '[console.error] Failed to instantiate bng3_finite.wasm',
  },
  {
    label: 'bng3_nf module error',
    message: '[page error] bng3_nf aborted unexpectedly',
  },
  {
    label: 'bng3_interchange module error',
    message: '[console.error] bng3_interchange threw during sbml_to_bngl',
  },
  // Core runtime/import/worker tokens
  {
    label: 'WASM keyword error',
    message: '[console.error] WASM memory access out of bounds',
  },
  {
    label: 'import keyword error',
    message: '[console.error] Failed to dynamically import solver bundle',
  },
  {
    label: 'runtime keyword error',
    message: '[page error] Unexpected runtime trap during simulation',
  },
  {
    label: 'module keyword error',
    message: '[console.error] Error loading ES module in Web Worker',
  },
  {
    label: 'importScripts keyword error',
    message: '[console.error] importScripts failed to fetch worker dependency',
  },
  {
    label: 'worker.error event message',
    message: '[console.error] worker.error: terminated unexpectedly',
  },
  // Boundary cases: contains both 'nfsim_exec' and an outside runtime/WASM error token
  {
    label: 'boundary: ANTLR expecting dump followed by outside WASM/runtime error',
    message: `${ANTLR_EOF_NFSIM_EXEC_DUMP} followed by WASM runtime failure`,
  },
  {
    label: 'boundary: outside WASM/runtime error before ANTLR expecting dump',
    message:
      "[console.error] line 1:0 mismatched input '<EOF>' expecting {'a'} WASM runtime error expecting {'seed', 'nfsim_exec'}",
  },
  {
    label: 'boundary: outside runtime/WASM error mentioning nfsim_exec',
    message: '[page error] WASM runtime failure while invoking nfsim_exec',
  },
  {
    label: 'boundary: module import error mentioning nfsim_exec',
    message: '[console.error] Failed to import module for nfsim_exec handler',
  },
];

describe('tool_init_safety_check', () => {
  const originalArgv = [...process.argv];

  afterEach(() => {
    process.argv.splice(0, process.argv.length, ...originalArgv);
    vi.resetModules();
  });

  it('exports the expected filter contract and stays side-effect-free under Vitest runner', () => {
    expect(Array.isArray(IGNORED_EXTERNAL_CONSOLE_ERRORS)).toBe(true);
    expect(IGNORED_EXTERNAL_CONSOLE_ERRORS.length).toBeGreaterThanOrEqual(3);
    expect(RUNTIME_CONSOLE_ERROR_PATTERN).toBeInstanceOf(RegExp);
    expect(typeof isRuntimeConsoleError).toBe('function');
    expect(typeof filterRuntimeConsoleErrors).toBe('function');
  });

  it.each([
    { label: 'missing process.argv[1]', argv1: undefined },
    { label: 'non-file CLI flag', argv1: '--non-file-entrypoint' },
    { label: 'nonexistent file path', argv1: '/nonexistent/path/to/tool_init_safety_check.mjs' },
    { label: 'Vitest runner entrypoint', argv1: originalArgv[1] },
  ])('does not execute main() or throw ENOENT on dynamic import with $label', async ({ argv1 }) => {
    vi.resetModules();
    if (argv1 === undefined) {
      process.argv.splice(1, 1);
    } else {
      process.argv[1] = argv1;
    }

    const mod = await import('../scripts/tool_init_safety_check.mjs');
    expect(typeof mod.isRuntimeConsoleError).toBe('function');
    expect(typeof mod.filterRuntimeConsoleErrors).toBe('function');
  });

  describe('isRuntimeConsoleError', () => {
    it.each(IGNORED_CASES)('ignores $label', ({ message }) => {
      expect(isRuntimeConsoleError(message)).toBe(false);
    });

    it.each(RETAINED_CASES)('retains (returns true for) $label', ({ message }) => {
      expect(isRuntimeConsoleError(message)).toBe(true);
    });
  });

  describe('filterRuntimeConsoleErrors', () => {
    it('filters out ignored messages while retaining all real runtime errors in order', () => {
      const input = [
        ...IGNORED_CASES.map((entry) => entry.message),
        ...RETAINED_CASES.map((entry) => entry.message),
      ];
      const snapshot = [...input];

      const filtered = filterRuntimeConsoleErrors(input);

      expect(input).toEqual(snapshot);
      expect(filtered).toEqual(RETAINED_CASES.map((entry) => entry.message));
    });

    it('returns an empty array when all console errors are benign or ignored', () => {
      const filtered = filterRuntimeConsoleErrors(IGNORED_CASES.map((entry) => entry.message));
      expect(filtered).toEqual([]);
    });
  });
});
