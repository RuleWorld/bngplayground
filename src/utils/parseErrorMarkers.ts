import type { EditorMarker, ValidationWarning } from '../../types';

const BULLET_LINE_RE = /^(?:[•*-]\s*)?Line\s+(\d+)(?::(\d+))?:\s*(.+)$/i;
const ANTLR_LINE_RE = /^line\s+(\d+):(\d+)\s+(.+)$/i;
const INLINE_LINE_RE = /\bline\s+(\d+)(?::(\d+))?(?:\s*[:,-]\s*|\s+)(.+)$/i;
const QUOTED_TOKEN_RE = /['"`]([A-Za-z_][A-Za-z0-9_]*?)['"`]/g;

interface ParsedDiagnostic {
  line: number;
  column?: number;
  message: string;
}

function clampLine(line: number, totalLines: number): number {
  if (!Number.isFinite(line) || line < 1) return 1;
  return Math.min(Math.floor(line), Math.max(1, totalLines));
}

function buildMarker(lines: string[], diag: ParsedDiagnostic): EditorMarker {
  const lineNumber = clampLine(diag.line, lines.length);
  const lineText = lines[lineNumber - 1] ?? '';
  const lineLength = lineText.length;

  let startColumn = 1;
  let endColumn = Math.max(2, lineLength + 1);

  if (diag.column !== undefined && Number.isFinite(diag.column) && diag.column >= 0) {
    // ANTLR columns are 0-based; Monaco columns are 1-based.
    startColumn = Math.min(Math.max(1, Math.floor(diag.column) + 1), Math.max(1, lineLength + 1));
    if (startColumn <= lineLength) {
      const remainder = lineText.slice(startColumn - 1);
      const tokenMatch = remainder.match(/^(\S+)/);
      const span = tokenMatch ? tokenMatch[1].length : 1;
      endColumn = Math.min(lineLength + 1, startColumn + Math.max(1, span));
    } else {
      endColumn = startColumn + 1;
    }
  }

  return {
    severity: 'error',
    message: diag.message,
    startLineNumber: lineNumber,
    endLineNumber: lineNumber,
    startColumn,
    endColumn,
  };
}

function findFallbackLine(errorMessage: string, lines: string[]): number {
  for (const match of errorMessage.matchAll(QUOTED_TOKEN_RE)) {
    const token = match[1];
    if (!token || token.length < 2) continue;
    const idx = lines.findIndex((line) => line.includes(token));
    if (idx !== -1) return idx + 1;
  }
  const firstNonEmpty = lines.findIndex((line) => line.trim().length > 0);
  return firstNonEmpty !== -1 ? firstNonEmpty + 1 : 1;
}

/**
 * Convert a BNGL parse failure message (including BNG3 line/column diagnostics)
 * into Monaco editor error markers and EditorPanel validation warnings.
 */
export function extractParseErrorDiagnostics(
  errorMessage: string,
  code: string,
): { markers: EditorMarker[]; warnings: ValidationWarning[] } {
  const trimmedMessage = errorMessage.trim();
  if (!trimmedMessage) {
    return { markers: [], warnings: [] };
  }

  const codeLines = code.length > 0 ? code.split(/\r?\n/) : [''];
  const diagnostics: ParsedDiagnostic[] = [];
  const seen = new Set<string>();

  const pushDiagnostic = (line: number, column: number | undefined, rawMessage: string) => {
    const message = rawMessage.trim();
    if (!message) return;
    const key = `${line}:${column ?? ''}:${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push({ line, column, message });
  };

  for (const rawLine of trimmedMessage.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const bulletMatch = line.match(BULLET_LINE_RE);
    if (bulletMatch) {
      pushDiagnostic(
        Number(bulletMatch[1]),
        bulletMatch[2] !== undefined ? Number(bulletMatch[2]) : undefined,
        bulletMatch[3],
      );
      continue;
    }

    const antlrMatch = line.match(ANTLR_LINE_RE);
    if (antlrMatch) {
      pushDiagnostic(Number(antlrMatch[1]), Number(antlrMatch[2]), antlrMatch[3]);
      continue;
    }

    const inlineMatch = line.match(INLINE_LINE_RE);
    if (inlineMatch) {
      pushDiagnostic(
        Number(inlineMatch[1]),
        inlineMatch[2] !== undefined ? Number(inlineMatch[2]) : undefined,
        inlineMatch[3],
      );
    }
  }

  if (diagnostics.length === 0) {
    const fallbackLine = findFallbackLine(trimmedMessage, codeLines);
    pushDiagnostic(fallbackLine, undefined, trimmedMessage);
  }

  const markers = diagnostics.map((diag) => buildMarker(codeLines, diag));
  const warnings: ValidationWarning[] = diagnostics.map((diag) => ({
    severity: 'error',
    message: `Line ${clampLine(diag.line, codeLines.length)}: ${diag.message}`,
  }));

  return { markers, warnings };
}
