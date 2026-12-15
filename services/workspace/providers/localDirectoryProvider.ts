import {
  type FileReadResult,
  type FileStat,
  type FileSystemProvider,
  type WorkspaceNode,
  MAX_EDITOR_FILE_BYTES,
  hashContent,
  isIgnoredEntry,
  joinPath,
  normalizePath,
  sortWorkspaceNodes,
} from '../types';

type HandlePermissionMode = 'read' | 'readwrite';
type HandlePermissionState = 'granted' | 'prompt' | 'denied';

interface ExtendedDirectoryHandle extends FileSystemDirectoryHandle {
  queryPermission?(descriptor?: { mode?: HandlePermissionMode }): Promise<HandlePermissionState>;
  requestPermission?(descriptor?: { mode?: HandlePermissionMode }): Promise<HandlePermissionState>;
}

interface ExtendedFileHandle extends FileSystemFileHandle {
  move?(destination: FileSystemDirectoryHandle, newName: string): Promise<void>;
}

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: HandlePermissionMode;
    startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
  }) => Promise<FileSystemDirectoryHandle>;
}

export function isLocalDirectorySupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as WindowWithDirectoryPicker).showDirectoryPicker === 'function';
}

export async function queryDirectoryPermission(
  handle: FileSystemDirectoryHandle,
  mode: HandlePermissionMode = 'readwrite'
): Promise<HandlePermissionState> {
  const ext = handle as ExtendedDirectoryHandle;
  if (typeof ext.queryPermission === 'function') {
    return ext.queryPermission({ mode });
  }
  return 'granted';
}

export async function requestDirectoryPermission(
  handle: FileSystemDirectoryHandle
): Promise<{ granted: boolean; readOnly: boolean }> {
  const ext = handle as ExtendedDirectoryHandle;
  if (typeof ext.requestPermission !== 'function') {
    return { granted: true, readOnly: false };
  }
  const rw = await ext.requestPermission({ mode: 'readwrite' });
  if (rw === 'granted') {
    return { granted: true, readOnly: false };
  }
  const ro = await ext.requestPermission({ mode: 'read' });
  if (ro === 'granted') {
    return { granted: true, readOnly: true };
  }
  return { granted: false, readOnly: true };
}

export async function pickLocalDirectory(): Promise<{
  provider: LocalDirectoryProvider;
  handle: FileSystemDirectoryHandle;
}> {
  if (!isLocalDirectorySupported()) {
    throw new Error('Local folder access is not supported in this browser. Use a Browser Project (OPFS) instead.');
  }
  try {
    const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker!;
    const handle = await picker({ id: 'bng-playground-project', mode: 'readwrite' });
    const perm = await requestDirectoryPermission(handle);
    if (!perm.granted) {
      throw new Error('Permission to access the selected folder was denied.');
    }
    const id = `local:${handle.name}:${Date.now().toString(36)}`;
    return {
      provider: new LocalDirectoryProvider(handle, id, perm.readOnly),
      handle,
    };
  } catch (err) {
    if (err instanceof DOMException) {
      if (err.name === 'AbortError') {
        throw err;
      }
      if (err.name === 'SecurityError') {
        throw new Error(
          'Your browser restricts access to system or home root folders. Please choose a specific project subfolder.'
        );
      }
    }
    throw err;
  }
}

export class LocalDirectoryProvider implements FileSystemProvider {
  readonly id: string;
  readonly name: string;
  readonly kind = 'local-directory' as const;
  readonly readOnly: boolean;
  readonly rootHandle: FileSystemDirectoryHandle;

  constructor(rootHandle: FileSystemDirectoryHandle, id: string, readOnly = false) {
    this.rootHandle = rootHandle;
    this.id = id;
    this.name = rootHandle.name;
    this.readOnly = readOnly;
  }

  private async resolveDirectory(
    dirPath: string,
    create = false
  ): Promise<FileSystemDirectoryHandle> {
    const norm = normalizePath(dirPath);
    if (!norm) return this.rootHandle;
    const segments = norm.split('/');
    let current = this.rootHandle;
    for (const seg of segments) {
      current = await current.getDirectoryHandle(seg, { create });
    }
    return current;
  }

  private async resolveParentAndName(
    entryPath: string,
    createParents = false
  ): Promise<{ parent: FileSystemDirectoryHandle; name: string }> {
    const norm = normalizePath(entryPath);
    const segments = norm.split('/');
    const name = segments.pop();
    if (!name) {
      throw new Error(`Invalid path: ${entryPath}`);
    }
    const parent = await this.resolveDirectory(segments.join('/'), createParents);
    return { parent, name };
  }

  async listDirectory(dirPath: string): Promise<WorkspaceNode[]> {
    const dirHandle = (await this.resolveDirectory(dirPath, false)) as ExtendedDirectoryHandle;
    const nodes: WorkspaceNode[] = [];
    for await (const [entryName, handle] of dirHandle.entries()) {
      if (isIgnoredEntry(entryName)) continue;
      const childPath = joinPath(dirPath, entryName);
      if (handle.kind === 'directory') {
        nodes.push({
          path: childPath,
          name: entryName,
          kind: 'directory',
        });
      } else {
        let size: number | undefined;
        let lastModified: number | undefined;
        try {
          const file = await (handle as FileSystemFileHandle).getFile();
          size = file.size;
          lastModified = file.lastModified;
        } catch {
          // Ignore transient stat failure for single entry
        }
        nodes.push({
          path: childPath,
          name: entryName,
          kind: 'file',
          size,
          lastModified,
        });
      }
    }
    return sortWorkspaceNodes(nodes);
  }

  async readFile(filePath: string, maxBytes = MAX_EDITOR_FILE_BYTES): Promise<FileReadResult> {
    const { parent, name } = await this.resolveParentAndName(filePath, false);
    const fileHandle = await parent.getFileHandle(name);
    const file = await fileHandle.getFile();
    const stat: FileStat = { size: file.size, lastModified: file.lastModified };
    if (file.size > maxBytes) {
      return { content: '', stat, hash: '', tooLarge: true };
    }
    const content = await file.text();
    return { content, stat, hash: hashContent(content) };
  }

  async statFile(filePath: string): Promise<FileStat | null> {
    try {
      const { parent, name } = await this.resolveParentAndName(filePath, false);
      const fileHandle = await parent.getFileHandle(name);
      const file = await fileHandle.getFile();
      return { size: file.size, lastModified: file.lastModified };
    } catch {
      return null;
    }
  }

  async writeFile(filePath: string, content: string): Promise<FileStat> {
    if (this.readOnly) {
      throw new Error('Folder was opened read-only.');
    }
    const { parent, name } = await this.resolveParentAndName(filePath, true);
    const fileHandle = await parent.getFileHandle(name, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(content);
      await writable.close();
    } catch (err) {
      try {
        await writable.abort();
      } catch {
        // ignore abort error
      }
      throw err;
    }
    // Always re-stat immediately after close() so we record the OS-assigned lastModified, not Date.now().
    const savedFile = await fileHandle.getFile();
    return { size: savedFile.size, lastModified: savedFile.lastModified };
  }

  async createFile(filePath: string, initialContent = ''): Promise<FileStat> {
    const existing = await this.statFile(filePath);
    if (existing !== null) {
      throw new Error(`File already exists: ${filePath}`);
    }
    return this.writeFile(filePath, initialContent);
  }

  async createDirectory(dirPath: string): Promise<void> {
    if (this.readOnly) {
      throw new Error('Folder was opened read-only.');
    }
    await this.resolveDirectory(dirPath, true);
  }

  async deleteEntry(entryPath: string, recursive = true): Promise<void> {
    if (this.readOnly) {
      throw new Error('Folder was opened read-only.');
    }
    const { parent, name } = await this.resolveParentAndName(entryPath, false);
    await parent.removeEntry(name, { recursive });
  }

  async renameEntry(oldPath: string, newPath: string): Promise<void> {
    if (this.readOnly) {
      throw new Error('Folder was opened read-only.');
    }
    const oldNorm = normalizePath(oldPath);
    const newNorm = normalizePath(newPath);
    if (oldNorm === newNorm) return;

    const { parent: oldParent, name: oldName } = await this.resolveParentAndName(oldNorm, false);
    const { parent: newParent, name: newName } = await this.resolveParentAndName(newNorm, true);

    // Check if source is a file
    try {
      const fileHandle = (await oldParent.getFileHandle(oldName)) as ExtendedFileHandle;
      if (typeof fileHandle.move === 'function') {
        await fileHandle.move(newParent, newName);
        return;
      }
      // Fallback: copy + delete
      const file = await fileHandle.getFile();
      const buffer = await file.arrayBuffer();
      const targetHandle = await newParent.getFileHandle(newName, { create: true });
      const writable = await targetHandle.createWritable();
      await writable.write(buffer);
      await writable.close();
      await oldParent.removeEntry(oldName);
      return;
    } catch {
      // Not a file; try directory copy + delete
    }

    const oldDir = await oldParent.getDirectoryHandle(oldName);
    const newDir = await newParent.getDirectoryHandle(newName, { create: true });
    await this.copyDirectoryRecursive(oldDir as ExtendedDirectoryHandle, newDir);
    await oldParent.removeEntry(oldName, { recursive: true });
  }

  private async copyDirectoryRecursive(
    src: ExtendedDirectoryHandle,
    dest: FileSystemDirectoryHandle
  ): Promise<void> {
    for await (const [entryName, handle] of src.entries()) {
      if (isIgnoredEntry(entryName)) continue;
      if (handle.kind === 'directory') {
        const subDest = await dest.getDirectoryHandle(entryName, { create: true });
        await this.copyDirectoryRecursive(handle as ExtendedDirectoryHandle, subDest);
      } else {
        const file = await (handle as FileSystemFileHandle).getFile();
        const target = await dest.getFileHandle(entryName, { create: true });
        const writable = await target.createWritable();
        await writable.write(await file.arrayBuffer());
        await writable.close();
      }
    }
  }
}
