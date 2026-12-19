export interface GdatData {
  headers: string[];
  data: Record<string, number>[];
  rawHeaderLine?: string;
}

const splitLine = (line: string): string[] => {
  if (line.includes('\t')) return line.split('\t').map((t) => t.trim());
  if (line.includes(',')) return line.split(',').map((t) => t.trim());
  return line.split(/\s+/);
};

const NUMERIC_TOKEN_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Parses BioNetGen GDAT (`.gdat`) trajectory data into structured headers and numeric time-series records.
 * Must remain free of browser-specific APIs and engine dependencies.
 */
export function parseGdat(gdat: string): GdatData {
  const lines = gdat.split(/\r?\n/);

  let headerLineIndex = -1;
  let firstCommentIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let start = 0;
    while (start < line.length && line.charCodeAt(start) <= 32) start++;
    if (start < line.length && line.charCodeAt(start) === 35) { // '#'
      if (firstCommentIndex === -1) {
        firstCommentIndex = i;
      }
      const stripped = line.substring(start).replace(/^#\s*/, '').trim();
      const commentTokens = stripped ? splitLine(stripped).filter(Boolean) : [];
      if (commentTokens.some((t) => t.toLowerCase() === 'time')) {
        headerLineIndex = i;
        break;
      }
    } else if (start < line.length) {
      break;
    }
  }
  if (headerLineIndex === -1 && firstCommentIndex !== -1) {
    headerLineIndex = firstCommentIndex;
  }

  let headerTokens: string[];
  let dataStartIndex = 0;
  let firstNonCommentIndex = -1;
  let rawHeaderLine: string | undefined;

  if (headerLineIndex >= 0) {
    rawHeaderLine = lines[headerLineIndex];
    let start = 0;
    while (start < rawHeaderLine.length && rawHeaderLine.charCodeAt(start) <= 32) start++;
    const rawHeader = rawHeaderLine.substring(start).replace(/^#\s*/, '').trim();
    headerTokens = splitLine(rawHeader).filter(Boolean);
    dataStartIndex = headerLineIndex + 1;
  } else {
    let firstDataLine = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      let start = 0;
      while (start < line.length && line.charCodeAt(start) <= 32) start++;
      if (start < line.length && line.charCodeAt(start) !== 35) {
        firstNonCommentIndex = i;
        firstDataLine = line.trim();
        break;
      }
    }
    headerTokens = firstDataLine ? splitLine(firstDataLine).filter(Boolean) : [];
  }

  const looksNumeric = (token: string) => NUMERIC_TOKEN_RE.test(token);
  const hasTimeHeader = headerTokens.some((t) => t.toLowerCase() === 'time');
  const allNumeric = headerTokens.length > 0 && headerTokens.every(looksNumeric);

  const headerIsData = headerTokens.length > 0 && !hasTimeHeader && allNumeric;

  let headers: string[];
  if (headerIsData) {
    headers = ['time', ...Array.from({ length: Math.max(0, headerTokens.length - 1) }, (_, i) => `O${i + 1}`)];
    if (firstNonCommentIndex >= 0) {
      dataStartIndex = firstNonCommentIndex;
    } else {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let start = 0;
        while (start < line.length && line.charCodeAt(start) <= 32) start++;
        if (start < line.length && line.charCodeAt(start) !== 35) {
          dataStartIndex = i;
          break;
        }
      }
    }
    rawHeaderLine = undefined;
  } else {
    headers = headerTokens.length > 0 ? headerTokens : ['time'];
    if (headerLineIndex === -1 && firstNonCommentIndex >= 0) {
      rawHeaderLine = lines[firstNonCommentIndex];
      dataStartIndex = firstNonCommentIndex + 1;
    }
  }

  const data: Record<string, number>[] = [];
  const numHeaders = headers.length;
  for (let i = dataStartIndex; i < lines.length; i++) {
    const line = lines[i];
    let start = 0;
    while (start < line.length && line.charCodeAt(start) <= 32) start++;
    if (start === line.length || line.charCodeAt(start) === 35) continue;

    let end = line.length;
    while (end > start && line.charCodeAt(end - 1) <= 32) end--;

    const row: Record<string, number> = {};
    let colIndex = 0;

    const isTab = line.includes('\t');
    const isComma = !isTab && line.includes(',');

    let tokenStart = start;
    let inToken = true;
    for (let j = start; j <= end; j++) {
      const ch = j < end ? line.charCodeAt(j) : -1;
      const isDelim = ch === -1 || (isTab ? ch === 9 : (isComma ? ch === 44 : ch <= 32));

      if (isDelim) {
        if (inToken) {
          const valStr = line.substring(tokenStart, j);
          if (colIndex < numHeaders && valStr.length > 0) {
            const val = Number(valStr);
            row[headers[colIndex]] = Number.isFinite(val) ? val : 0;
          }
          colIndex++;
          inToken = false;
        }
      } else {
        if (!inToken) {
          tokenStart = j;
          inToken = true;
        }
      }
    }

    if (colIndex > 0) {
      data.push(row);
    }
  }

  return { headers, data, rawHeaderLine };
}
