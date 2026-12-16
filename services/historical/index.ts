/**
 * Standalone historical readers, writers, versioning DAG, provenance exporters,
 * and XML helpers with zero dependency on `@bngplayground/engine`.
 */

export type { HistoricalSimulationResults } from './types';

export {
  normalizeWhitespace,
  collapseWhitespace,
  escapeRegExp,
  stripInlineComment,
  isIdentifierChar,
} from './stringUtils';

export { escapeXml } from './xmlUtils';

export { parseGdat } from './gdatParser';
export type { GdatData } from './gdatParser';

export { gdatFromResults } from './gdatWriter';

export {
  computeSemanticDiff,
  createVersionDAG,
  recordVersion,
  getHistory,
  createBranch,
  serializeDAG,
  deserializeDAG,
} from './ModelVersionTracker';
export type {
  SemanticChange,
  SemanticDiff,
  ModelVersion,
  VersionDAG,
  RecordVersionOptions,
} from './ModelVersionTracker';

export {
  testProperty,
  bisectBehavior,
  compareVersions,
} from './BehavioralBisection';
export type {
  PropertyType,
  BehavioralProperty,
  BisectionOptions,
  BisectionResult,
  ProgressInfo,
  DivergenceMetrics,
  Simulator,
} from './BehavioralBisection';

export * from './provenance';
