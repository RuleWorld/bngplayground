export interface ExperimentalDataPoint {
  time: number;
  values: Record<string, number>;
}

/** Strict decimal/scientific notation. Blanks and numeric prefixes are not measurements. */
export function measurementNumber(text: string | undefined): number {
  if (!text || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return NaN;
  const value = Number(text);
  return Number.isFinite(value) ? value : NaN;
}

/** Read CSV or Playground GDAT, keeping the same strict measurement checks for both. */
export function parseExperimentalData(input: string): ExperimentalDataPoint[] {
  // A GDAT export starts with a commented, tab-separated column header.
  const gdat = input.trimStart().startsWith('# time\t');
  const delimiter = gdat ? '\t' : ',';
  const table = gdat ? input.trimStart().slice(2) : input;
  const lines = table.split('\n').filter(line => line.trim() && !line.trim().startsWith('#'));
  if (!lines.length) return [];
  const first = lines[0].split(delimiter).map(s => s.trim());
  const hasHeader = /^(time|t)$/i.test(first[0]);
  const names = first.slice(1).map((name, i) => hasHeader ? name : `Observable${i + 1}`);
  if (names.some(name => !name || name === 'time') || new Set(names).size !== names.length) {
    throw new Error('Expected unique, nonempty observable names distinct from time.');
  }

  const data: ExperimentalDataPoint[] = [];
  for (let i = hasHeader ? 1 : 0; i < lines.length; i++) {
    const parts = lines[i].split(delimiter).map(s => s.trim());
    const time = measurementNumber(parts[0]);
    if (!Number.isFinite(time)) throw new Error(`Invalid time value on line ${i + 1}`);
    if (data.length && time <= data[data.length - 1].time) {
      throw new Error('Measurement times must be strictly increasing.');
    }
    if (!names.length || parts.length !== names.length + 1) {
      throw new Error(`Expected a complete row of measurements on line ${i + 1}`);
    }
    const values = Object.fromEntries(names.map((name, j) => {
      const value = measurementNumber(parts[j + 1]);
      if (!Number.isFinite(value)) throw new Error(`Invalid value on line ${i + 1}, column ${j + 2}`);
      return [name, value];
    }));
    data.push({ time, values });
  }
  return data;
}

/** The BNG3 SSE objective accepts a dense time-by-observable matrix only. */
export function observationMatrix(data: ExperimentalDataPoint[], names: string[]): number[][] {
  if (data.length < 2 || !names.length) throw new Error('Provide at least two measurement times and a matching observable.');
  return data.map(({ values, time }) => names.map(name => {
    if (!Number.isFinite(values[name])) throw new Error(`Missing measurement for ${name} at time ${time}.`);
    return values[name];
  }));
}
