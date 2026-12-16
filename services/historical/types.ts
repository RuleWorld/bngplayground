/**
 * Structural simulation result shape used by standalone historical readers,
 * writers, provenance exporters, and behavioral bisection.
 *
 * Kept intentionally independent of `@bngplayground/engine` so historical tools
 * remain self-contained after engine retirement.
 */
export interface HistoricalSimulationResults {
  headers: string[];
  data: Record<string, number>[];
  dataBySuffix?: Record<string, Record<string, number>[]>;
  speciesHeaders?: string[];
  speciesData?: Record<string, number>[];
  speciesDataBySuffix?: Record<string, Record<string, number>[]>;
}
