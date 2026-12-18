import {
  type FileReadResult,
  type FileStat,
  type FileSystemProvider,
  type WorkspaceNode,
  MAX_EDITOR_FILE_BYTES,
  createStarterBnglTemplate,
  hashContent,
  isIgnoredEntry,
  joinPath,
  normalizePath,
  sortWorkspaceNodes,
} from '../types';

const OPFS_ROOT_DIR = 'bng-playground-projects';

export function isOPFSSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage !== 'undefined' &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

async function getProjectsRoot(): Promise<FileSystemDirectoryHandle> {
  if (!isOPFSSupported()) {
    throw new Error('Origin Private File System (OPFS) is not supported in this browser.');
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_ROOT_DIR, { create: true });
}

export async function createOPFSProject(
  projectName: string,
  initialFiles?: Record<string, string>
): Promise<OPFSWorkspaceProvider> {
  const cleanName = projectName.trim() || 'My BNG Project';
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'project';
  const dirKey = `${slug}-${Date.now().toString(36)}`;
  const projectsRoot = await getProjectsRoot();
  const projectDir = await projectsRoot.getDirectoryHandle(dirKey, { create: true });
  const provider = new OPFSWorkspaceProvider(projectDir, `opfs:${dirKey}`, cleanName);

  if (initialFiles && Object.keys(initialFiles).length > 0) {
    for (const [path, content] of Object.entries(initialFiles)) {
      await provider.writeFile(path, content);
    }
  } else {
    await provider.writeFile('model.bngl', createStarterBnglTemplate(cleanName));
  }

  return provider;
}

export async function openOPFSProject(id: string, name: string): Promise<OPFSWorkspaceProvider> {
  const dirKey = id.startsWith('opfs:') ? id.slice('opfs:'.length) : id;
  const projectsRoot = await getProjectsRoot();
  const projectDir = await projectsRoot.getDirectoryHandle(dirKey, { create: false });
  return new OPFSWorkspaceProvider(projectDir, id, name);
}

export async function deleteOPFSProject(id: string): Promise<void> {
  const dirKey = id.startsWith('opfs:') ? id.slice('opfs:'.length) : id;
  const projectsRoot = await getProjectsRoot();
  await projectsRoot.removeEntry(dirKey, { recursive: true });
}

/**
 * Browser-sandboxed persistent workspace backed by Origin Private File System (OPFS).
 * Works across Safari, Firefox, and Chromium with zero permission prompts,
 * and supports ZIP export/import for full portability.
 */
export class OPFSWorkspaceProvider implements FileSystemProvider {
  readonly id: string;
  readonly name: string;
  readonly kind = 'opfs' as const;
  readonly readOnly = false;
  private readonly rootHandle: FileSystemDirectoryHandle;

  constructor(rootHandle: FileSystemDirectoryHandle, id: string, name: string) {
    this.rootHandle = rootHandle;
    this.id = id;
    this.name = name;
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
    if (!name) throw new Error(`Invalid path: ${entryPath}`);
    const parent = await this.resolveDirectory(segments.join('/'), createParents);
    return { parent, name };
  }

  async listDirectory(dirPath: string): Promise<WorkspaceNode[]> {
    const dirHandle = await this.resolveDirectory(dirPath, false);
    const nodes: WorkspaceNode[] = [];
    for await (const [entryName, handle] of dirHandle.entries()) {
      if (isIgnoredEntry(entryName)) continue;
      const childPath = joinPath(dirPath, entryName);
      if (handle.kind === 'directory') {
        nodes.push({ path: childPath, name: entryName, kind: 'directory' });
      } else {
        const file = await (handle as FileSystemFileHandle).getFile();
        nodes.push({
          path: childPath,
          name: entryName,
          kind: 'file',
          size: file.size,
          lastModified: file.lastModified,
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
        // ignore
      }
      throw err;
    }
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
    await this.resolveDirectory(dirPath, true);
  }

  async deleteEntry(entryPath: string, recursive = true): Promise<void> {
    const { parent, name } = await this.resolveParentAndName(entryPath, false);
    await parent.removeEntry(name, { recursive });
  }

  async renameEntry(oldPath: string, newPath: string): Promise<void> {
    const oldNorm = normalizePath(oldPath);
    const newNorm = normalizePath(newPath);
    if (oldNorm === newNorm) return;

    const { parent: oldParent, name: oldName } = await this.resolveParentAndName(oldNorm, false);
    const { parent: newParent, name: newName } = await this.resolveParentAndName(newNorm, true);

    try {
      const fileHandle = await oldParent.getFileHandle(oldName);
      const file = await fileHandle.getFile();
      const targetHandle = await newParent.getFileHandle(newName, { create: true });
      const writable = await targetHandle.createWritable();
      await writable.write(await file.arrayBuffer());
      await writable.close();
      await oldParent.removeEntry(oldName);
      return;
    } catch {
      // Directory fallback
    }

    const oldDir = await oldParent.getDirectoryHandle(oldName);
    const newDir = await newParent.getDirectoryHandle(newName, { create: true });
    await this.copyDirectoryRecursive(oldDir, newDir);
    await oldParent.removeEntry(oldName, { recursive: true });
  }

  private async copyDirectoryRecursive(
    src: FileSystemDirectoryHandle,
    dest: FileSystemDirectoryHandle
  ): Promise<void> {
    for await (const [entryName, handle] of src.entries()) {
      if (isIgnoredEntry(entryName)) continue;
      if (handle.kind === 'directory') {
        const subDest = await dest.getDirectoryHandle(entryName, { create: true });
        await this.copyDirectoryRecursive(handle as FileSystemDirectoryHandle, subDest);
      } else {
        const file = await (handle as FileSystemFileHandle).getFile();
        const target = await dest.getFileHandle(entryName, { create: true });
        const writable = await target.createWritable();
        await writable.write(await file.arrayBuffer());
        await writable.close();
      }
    }
  }

  async exportZip(): Promise<Blob> {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    const addDir = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      for await (const [entryName, handle] of dir.entries()) {
        if (isIgnoredEntry(entryName)) continue;
        const entryPath = prefix ? `${prefix}/${entryName}` : entryName;
        if (handle.kind === 'directory') {
          await addDir(handle as FileSystemDirectoryHandle, entryPath);
        } else {
          const file = await (handle as FileSystemFileHandle).getFile();
          zip.file(entryPath, await file.arrayBuffer());
        }
      }
    };
    await addDir(this.rootHandle, '');
    return zip.generateAsync({ type: 'blob' });
  }

  async importFiles(files: Array<{ path: string; content: string | ArrayBuffer }>): Promise<number> {
    let imported = 0;
    for (const item of files) {
      const norm = normalizePath(item.path);
      if (!norm) continue;
      const segments = norm.split('/');
      if (segments.some((s) => isIgnoredEntry(s))) continue;
      const { parent, name } = await this.resolveParentAndName(norm, true);
      const fileHandle = await parent.getFileHandle(name, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(item.content);
      await writable.close();
      imported++;
    }
    return imported;
  }
}

/** Extract files from a ZIP archive for import into an OPFS project. */
export async function extractZipEntries(
  zipFile: File
): Promise<Array<{ path: string; content: ArrayBuffer }>> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(await zipFile.arrayBuffer());
  const out: Array<{ path: string; content: ArrayBuffer }> = [];
  const entries = Object.values(zip.files);
  for (const entry of entries) {
    if (entry.dir) continue;
    const norm = normalizePath(entry.name);
    if (!norm) continue;
    const segments = norm.split('/');
    if (segments.some((s) => isIgnoredEntry(s))) continue;
    out.push({ path: norm, content: await entry.async('arraybuffer') });
  }
  return out;
}
