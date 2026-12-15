import {
  type FileReadResult,
  type FileStat,
  type FileSystemProvider,
  type WorkspaceNode,
  MAX_EDITOR_FILE_BYTES,
  getBaseName,
  getParentPath,
  hashContent,
  isIgnoredEntry,
  normalizePath,
  sortWorkspaceNodes,
} from '../types';

interface MemoryFileRecord {
  content: string;
  lastModified: number;
}

/**
 * Deterministic in-memory FileSystemProvider for unit tests and scratch demos.
 */
export class InMemoryProvider implements FileSystemProvider {
  readonly id: string;
  readonly name: string;
  readonly kind = 'memory' as const;
  readonly readOnly: boolean;

  private files = new Map<string, MemoryFileRecord>();
  private dirs = new Set<string>(['']);
  private clock: () => number;

  constructor(options?: {
    id?: string;
    name?: string;
    readOnly?: boolean;
    initialFiles?: Record<string, string>;
    clock?: () => number;
  }) {
    this.id = options?.id ?? 'memory-workspace';
    this.name = options?.name ?? 'Memory Workspace';
    this.readOnly = options?.readOnly ?? false;
    this.clock = options?.clock ?? (() => Date.now());

    if (options?.initialFiles) {
      for (const [rawPath, content] of Object.entries(options.initialFiles)) {
        const norm = normalizePath(rawPath);
        this.ensureParentDirs(norm);
        this.files.set(norm, { content, lastModified: this.clock() });
      }
    }
  }

  private ensureParentDirs(filePath: string): void {
    let parent = getParentPath(filePath);
    while (parent) {
      this.dirs.add(parent);
      parent = getParentPath(parent);
    }
  }

  /** Test helper: mutates a file directly as if modified by an external editor or git checkout */
  simulateExternalEdit(filePath: string, content: string, mtime?: number): FileStat {
    const norm = normalizePath(filePath);
    this.ensureParentDirs(norm);
    const lastModified = mtime ?? this.clock() + 1000;
    this.files.set(norm, { content, lastModified });
    return { size: new TextEncoder().encode(content).byteLength, lastModified };
  }

  async listDirectory(dirPath: string): Promise<WorkspaceNode[]> {
    const norm = normalizePath(dirPath);
    if (!this.dirs.has(norm)) {
      throw new Error(`Directory not found: ${norm}`);
    }

    const nodes: WorkspaceNode[] = [];
    const seen = new Set<string>();

    for (const d of this.dirs) {
      if (!d || d === norm) continue;
      if (getParentPath(d) === norm) {
        const name = getBaseName(d);
        if (isIgnoredEntry(name) || seen.has(d)) continue;
        seen.add(d);
        nodes.push({ path: d, name, kind: 'directory' });
      }
    }

    for (const [fPath, rec] of this.files.entries()) {
      if (getParentPath(fPath) === norm) {
        const name = getBaseName(fPath);
        if (isIgnoredEntry(name) || seen.has(fPath)) continue;
        seen.add(fPath);
        nodes.push({
          path: fPath,
          name,
          kind: 'file',
          size: new TextEncoder().encode(rec.content).byteLength,
          lastModified: rec.lastModified,
        });
      }
    }

    return sortWorkspaceNodes(nodes);
  }

  async readFile(filePath: string, maxBytes = MAX_EDITOR_FILE_BYTES): Promise<FileReadResult> {
    const norm = normalizePath(filePath);
    const rec = this.files.get(norm);
    if (!rec) {
      throw new Error(`File not found: ${norm}`);
    }
    const size = new TextEncoder().encode(rec.content).byteLength;
    const stat: FileStat = { size, lastModified: rec.lastModified };
    if (size > maxBytes) {
      return { content: '', stat, hash: '', tooLarge: true };
    }
    return {
      content: rec.content,
      stat,
      hash: hashContent(rec.content),
    };
  }

  async statFile(filePath: string): Promise<FileStat | null> {
    const norm = normalizePath(filePath);
    const rec = this.files.get(norm);
    if (!rec) return null;
    return {
      size: new TextEncoder().encode(rec.content).byteLength,
      lastModified: rec.lastModified,
    };
  }

  async writeFile(filePath: string, content: string): Promise<FileStat> {
    if (this.readOnly) {
      throw new Error('Workspace is read-only');
    }
    const norm = normalizePath(filePath);
    this.ensureParentDirs(norm);
    const lastModified = this.clock();
    this.files.set(norm, { content, lastModified });
    return {
      size: new TextEncoder().encode(content).byteLength,
      lastModified,
    };
  }

  async createFile(filePath: string, initialContent = ''): Promise<FileStat> {
    const norm = normalizePath(filePath);
    if (this.files.has(norm)) {
      throw new Error(`File already exists: ${norm}`);
    }
    return this.writeFile(norm, initialContent);
  }

  async createDirectory(dirPath: string): Promise<void> {
    if (this.readOnly) {
      throw new Error('Workspace is read-only');
    }
    const norm = normalizePath(dirPath);
    this.ensureParentDirs(norm);
    this.dirs.add(norm);
  }

  async deleteEntry(entryPath: string, recursive = true): Promise<void> {
    if (this.readOnly) {
      throw new Error('Workspace is read-only');
    }
    const norm = normalizePath(entryPath);
    if (this.files.has(norm)) {
      this.files.delete(norm);
      return;
    }
    if (this.dirs.has(norm)) {
      const prefix = `${norm}/`;
      if (!recursive) {
        const hasChild =
          [...this.files.keys()].some((k) => k.startsWith(prefix)) ||
          [...this.dirs].some((d) => d.startsWith(prefix));
        if (hasChild) {
          throw new Error(`Directory not empty: ${norm}`);
        }
      }
      for (const k of [...this.files.keys()]) {
        if (k.startsWith(prefix)) this.files.delete(k);
      }
      for (const d of [...this.dirs]) {
        if (d === norm || d.startsWith(prefix)) this.dirs.delete(d);
      }
    }
  }

  async renameEntry(oldPath: string, newPath: string): Promise<void> {
    if (this.readOnly) {
      throw new Error('Workspace is read-only');
    }
    const oldNorm = normalizePath(oldPath);
    const newNorm = normalizePath(newPath);
    if (oldNorm === newNorm) return;

    if (this.files.has(oldNorm)) {
      if (this.files.has(newNorm)) {
        throw new Error(`Target already exists: ${newNorm}`);
      }
      const rec = this.files.get(oldNorm)!;
      this.ensureParentDirs(newNorm);
      this.files.set(newNorm, rec);
      this.files.delete(oldNorm);
      return;
    }

    if (this.dirs.has(oldNorm)) {
      const oldPrefix = `${oldNorm}/`;
      const newPrefix = `${newNorm}/`;
      this.ensureParentDirs(newNorm);
      this.dirs.add(newNorm);
      for (const d of [...this.dirs]) {
        if (d.startsWith(oldPrefix)) {
          this.dirs.add(newPrefix + d.slice(oldPrefix.length));
          this.dirs.delete(d);
        }
      }
      this.dirs.delete(oldNorm);
      for (const [k, rec] of [...this.files.entries()]) {
        if (k.startsWith(oldPrefix)) {
          this.files.set(newPrefix + k.slice(oldPrefix.length), rec);
          this.files.delete(k);
        }
      }
    }
  }
}
