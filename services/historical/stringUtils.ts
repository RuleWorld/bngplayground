/**
 * Small dependency-free string helpers used by historical version tracking,
 * provenance hashing, and XML/GDAT readers.
 */

export function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function collapseWhitespace(text: string): string {
  let result = '';
  let pendingSpace = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const isWhitespace =
      ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v';
    if (isWhitespace) {
      pendingSpace = result.length > 0;
      continue;
    }
    if (pendingSpace) {
      result += ' ';
      pendingSpace = false;
    }
    result += ch;
  }

  return result;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function stripInlineComment(line: string): string {
  const commentIdx = line.indexOf('#');
  return (commentIdx === -1 ? line : line.slice(0, commentIdx)).trim();
}

export function isIdentifierChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === '_' ||
    ch === '$'
  );
}
