import { describe, expect, it } from 'vitest';
import {
  BNG_HOST_ABI_VERSION,
  BNG_HOST_ERR_OK,
  Bng3HostClient,
  formatBng3HostError,
  parseBng3StderrDiagnostics,
  type BngHostEmscriptenModule,
} from '../services/bng3Loader';
import { extractParseErrorDiagnostics } from '../src/utils/parseErrorMarkers';

const SAMPLE_BROKEN_BNGL = [
  'begin model',
  'begin parameters',
  '  kf 0.1',
  '  kr BAD + * (',
  'end parameters',
  'begin molecule types',
  '  A(b',
  'end molecule types',
  'begin reaction rules',
  '  A(b) -> -> A(b) kf',
  'end reaction rules',
  'end model',
].join('\n');

function createMockSyntaxErrorFactory(stderrLines: string[]) {
  return async (overrides?: Record<string, unknown>): Promise<BngHostEmscriptenModule> => {
    const heap = new ArrayBuffer(64 * 1024);
    const HEAPU8 = new Uint8Array(heap);
    const HEAPU32 = new Uint32Array(heap);
    let nextAlloc = 256;
    const responseBytes = new TextEncoder().encode(
      JSON.stringify({
        op: 'session_open',
        ok: false,
        status: 'error',
        error: {
          stage: 'parse',
          code: 'PARSE_ERROR',
          message: 'BNGL syntax errors in inline.bngl: 2 error(s)',
        },
        buffers: [{ index: 0, role: 'meta', dtype: 'utf8', rows: 1, cols: 1 }],
      }),
    );

    const printErr = typeof overrides?.printErr === 'function'
      ? (overrides.printErr as (line: string) => void)
      : undefined;

    return {
      HEAPU8,
      HEAPU32,
      _bng_host_abi: () => BNG_HOST_ABI_VERSION,
      _bng_host_open: () => 1,
      _bng_host_close: () => undefined,
      _bng_host_alloc: (size: number) => {
        const ptr = nextAlloc;
        nextAlloc += Math.max(8, (size + 7) & ~7);
        return ptr;
      },
      _bng_host_free: () => undefined,
      _bng_host_call: (_ctx, _reqPtr, _reqLen, respPtr) => {
        for (const line of stderrLines) {
          printErr?.(line);
        }
        HEAPU32[respPtr >>> 2] = 42;
        return BNG_HOST_ERR_OK;
      },
      _bng_host_buffer_size: (_ctx, _handle, _idx, sizePtr) => {
        HEAPU32[sizePtr >>> 2] = responseBytes.length;
        return BNG_HOST_ERR_OK;
      },
      _bng_host_copy: (_ctx, _handle, _idx, _offset, dstPtr) => {
        HEAPU8.set(responseBytes, dstPtr);
        return BNG_HOST_ERR_OK;
      },
      _bng_host_release: () => undefined,
    };
  };
}

describe('BNG3 parse error diagnostics and Monaco markers', () => {
  it('parses ANTLR stderr lines and shortens verbose expecting token dumps', () => {
    const verboseTokens = Array.from({ length: 20 }, (_, i) => `'tok_${i}'`).join(', ');
    const diags = parseBng3StderrDiagnostics([
      `line 4:11 extraneous input '*' expecting {${verboseTokens}}`,
      "line 7:5 missing ')' at '\\n'",
      "line 7:5 missing ')' at '\\n'",
      'unrelated stderr note',
    ]);

    expect(diags).toHaveLength(2);
    expect(diags[0]).toMatchObject({
      severity: 'error',
      stage: 'parse',
      line: 4,
      column: 11,
      message: "extraneous input '*' expecting valid BNGL syntax",
    });
    expect(diags[1]).toMatchObject({
      severity: 'error',
      line: 7,
      column: 5,
      message: "missing ')' at '\\n'",
    });
  });

  it('captures printErr ANTLR diagnostics during failed session_open calls', async () => {
    const client = await Bng3HostClient.create(
      'bng3_finite',
      createMockSyntaxErrorFactory([
        "line 4:11 extraneous input '*' expecting {'a', 'b'}",
        "line 7:5 missing ')' at '\\n'",
      ]),
      { printErr: () => undefined },
    );

    const resp = client.sessionOpen({ bngl_source: SAMPLE_BROKEN_BNGL, source_name: 'inline.bngl' });
    expect(resp.ok).toBe(false);
    expect(resp.diagnostics).toHaveLength(2);
    expect(resp.diagnostics?.[0]).toMatchObject({ line: 4, column: 11 });
    expect(resp.diagnostics?.[1]).toMatchObject({ line: 7, column: 5 });

    const formatted = formatBng3HostError(resp);
    expect(formatted).toContain('Line 4:11:');
    expect(formatted).toContain("Line 7:5: missing ')'");
  });

  it('converts formatted BNG3 parse error messages into Monaco error markers and warnings', () => {
    const formatted = [
      '[PARSE_ERROR] (parse) BNGL syntax errors in inline.bngl: 2 error(s)',
      "• Line 4:11: extraneous input '*' expecting valid BNGL syntax",
      "• Line 7:5: missing ')' at '\\n'",
    ].join('\n');

    const { markers, warnings } = extractParseErrorDiagnostics(formatted, SAMPLE_BROKEN_BNGL);
    expect(markers).toHaveLength(2);
    expect(markers[0]).toMatchObject({
      severity: 'error',
      startLineNumber: 4,
      endLineNumber: 4,
      startColumn: 12, // 0-based col 11 -> 1-based col 12
    });
    expect(markers[1]).toMatchObject({
      severity: 'error',
      startLineNumber: 7,
      endLineNumber: 7,
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[0].severity).toBe('error');
    expect(warnings[0].message).toContain('Line 4:');
  });

  it('pinpoints quoted symbol line when a semantic parse error omits line numbers', () => {
    const code = [
      'begin model',
      'begin parameters',
      '  kf MISSING_DEP * 2',
      'end parameters',
      'end model',
    ].join('\n');

    const { markers, warnings } = extractParseErrorDiagnostics(
      "[PARSE_ERROR] Unknown parameter dependency 'MISSING_DEP' referenced by 'kf'",
      code,
    );
    expect(markers).toHaveLength(1);
    expect(markers[0].startLineNumber).toBe(3);
    expect(warnings[0].severity).toBe('error');
  });
});
