export type WorkspaceBackendKind = 'local-directory' | 'opfs' | 'memory';

export type SaveState =
  | 'saved'
  | 'dirty'
  | 'saving'
  | 'conflict'
  | 'error'
  | 'readonly'
  | 'scratch';

export interface WorkspaceNode {
  /** Normalized POSIX relative path (no leading slash), e.g. "models/egfr.bngl" */
  path: string;
  name: string;
  kind: 'file' | 'directory';
  size?: number;
  lastModified?: number;
  /** Undefined when a directory has not been expanded/loaded yet */
  children?: WorkspaceNode[];
}

export interface FileStat {
  size: number;
  lastModified: number;
}

export interface FileReadResult {
  content: string;
  stat: FileStat;
  hash: string;
  tooLarge?: boolean;
}

export interface ConflictInfo {
  path: string;
  localContent: string;
  diskContent: string;
  diskMtime: number;
  detectedAt: number;
}

export interface OpenTab {
  id: string;
  /** Relative path within workspace, or null for unbound scratch tabs */
  path: string | null;
  title: string;
  isScratch: boolean;
  scratchModelId?: string | null;
  content: string;
  savedContent: string;
  lastKnownMtime: number | null;
  lastKnownHash: string | null;
  saveState: SaveState;
  saveError?: string | null;
  conflict?: ConflictInfo | null;
  readOnly: boolean;
  language: string;
  tooLarge?: boolean;
  sizeBytes?: number;
}

export interface RecentWorkspaceEntry {
  id: string;
  name: string;
  kind: WorkspaceBackendKind;
  lastOpenedAt: number;
  /** Only present for local-directory handles persisted in IndexedDB */
  handle?: FileSystemDirectoryHandle;
}

export interface SavedSimulationControls {
  method: 'default' | 'ode' | 'ssa' | 'pla' | 'psa' | 'nf';
  tEnd: string;
  nSteps: string;
  solver?: string;
  atol?: string;
  rtol?: string;
  includeInfluence?: boolean;
  poplevel?: string;
  utl?: string;
  gml?: string;
  equilibrate?: string;
}

export interface WorkspaceUiState {
  workspaceId: string;
  openPaths: string[];
  activePath: string | null;
  expandedDirs: string[];
  simulationControlsByPath?: Record<string, SavedSimulationControls>;
}

export interface RecoveryDraft {
  key: string;
  workspaceId: string;
  path: string;
  content: string;
  baseMtime: number | null;
  updatedAt: number;
}

export interface FileSystemProvider {
  readonly id: string;
  readonly name: string;
  readonly kind: WorkspaceBackendKind;
  readonly readOnly: boolean;

  listDirectory(dirPath: string): Promise<WorkspaceNode[]>;
  readFile(filePath: string, maxBytes?: number): Promise<FileReadResult>;
  statFile(filePath: string): Promise<FileStat | null>;
  writeFile(filePath: string, content: string): Promise<FileStat>;
  createFile(filePath: string, initialContent?: string): Promise<FileStat>;
  createDirectory(dirPath: string): Promise<void>;
  deleteEntry(entryPath: string, recursive?: boolean): Promise<void>;
  renameEntry(oldPath: string, newPath: string): Promise<void>;
  exportZip?(): Promise<Blob>;
  importFiles?(files: Array<{ path: string; content: string | ArrayBuffer }>): Promise<number>;
}

export const MAX_EDITOR_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export const DEFAULT_IGNORED_NAMES = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  '.DS_Store',
  'Thumbs.db',
  '.idea',
  '.vscode',
  'dist',
]);

export function isIgnoredEntry(name: string): boolean {
  if (!name) return true;
  if (DEFAULT_IGNORED_NAMES.has(name)) return true;
  // Chromium atomic-write swap files and Office/editor lock files
  if (name.endsWith('.crswap') || name.startsWith('~$')) return true;
  return false;
}

export function normalizePath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\/{2,}/g, '/');
}

export function getParentPath(path: string): string {
  const norm = normalizePath(path);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? '' : norm.slice(0, idx);
}

export function getBaseName(path: string): string {
  const norm = normalizePath(path);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? norm : norm.slice(idx + 1);
}

export function joinPath(parent: string, child: string): string {
  const p = normalizePath(parent);
  const c = normalizePath(child);
  if (!p) return c;
  if (!c) return p;
  return `${p}/${c}`;
}

/**
 * Fast, synchronous, deterministic 64-bit-equivalent content fingerprint (dual FNV-1a).
 * Used alongside file mtime/size to detect genuine external edits without async WebCrypto overhead.
 */
export function hashContent(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xffff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}-${text.length}`;
}

export function inferLanguageFromPath(path: string | null): string {
  if (!path) return 'bngl';
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'bngl':
      return 'bngl';
    case 'json':
      return 'json';
    case 'md':
    case 'markdown':
      return 'markdown';
    case 'xml':
    case 'sbml':
    case 'sedml':
      return 'xml';
    case 'py':
      return 'python';
    case 'yaml':
    case 'yml':
      return 'yaml';
    default:
      return 'plaintext';
  }
}

export function isBnglFile(path: string | null): boolean {
  if (!path) return true;
  return path.toLowerCase().endsWith('.bngl');
}

export function isReadOnlyByDefault(path: string | null): boolean {
  if (!path) return false;
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return ext === 'net' || ext === 'ode';
}

export function sortWorkspaceNodes(nodes: WorkspaceNode[]): WorkspaceNode[] {
  return [...nodes].sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === 'directory' ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

export function createStarterBnglTemplate(modelName: string): string {
  const cleanName = modelName.replace(/\.bngl$/i, '').trim() || 'new_model';
  return `# ${cleanName}.bngl
begin model
  begin parameters
    kf 0.1
    kr 0.01
    A_init 100
    B_init 100
  end parameters

  begin molecule types
    A(b)
    B(a)
  end molecule types

  begin seed species
    A(b) A_init
    B(a) B_init
  end seed species

  begin observables
    Molecules FreeA A(b)
    Molecules Complex A(b!1).B(a!1)
  end observables

  begin reaction rules
    A(b) + B(a) <-> A(b!1).B(a!1) kf, kr
  end reaction rules
end model

generate_network({overwrite=>1})
simulate({method=>"ode",t_end=>50,n_steps=>100})
`;
}
