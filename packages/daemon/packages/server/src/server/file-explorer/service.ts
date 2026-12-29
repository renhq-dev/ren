import { constants, promises as fs, type BigIntStats, type Stats } from "fs";
import type { FileHandle } from "fs/promises";
import path from "path";
import pLimit from "p-limit";
import { expandUserPath, resolvePathFromBase } from "../path-utils.js";

export type ExplorerEntryKind = "file" | "directory";
export type ExplorerFileKind = "text" | "image" | "binary";

export interface ListDirectoryParams {
  root: string;
  relativePath?: string;
  /** Serves the per-entry lookups. Defaults to the real filesystem. */
  entryFileSystem?: EntryFileSystem;
}

export interface EntryFileSystem {
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<Stats>;
}

export interface ReadFileParams {
  root: string;
  relativePath: string;
}

export interface FileExplorerEntry {
  name: string;
  path: string;
  kind: ExplorerEntryKind;
  size: number;
  modifiedAt: string;
}

export interface FileExplorerDirectory {
  path: string;
  entries: FileExplorerEntry[];
}

export interface FileExplorerFileStream {
  path: string;
  kind: ExplorerFileKind;
  encoding: "utf-8" | "binary";
  mimeType: string;
  size: number;
  modifiedAt: string;
  revision: string;
  chunks: AsyncIterable<Uint8Array>;
}

const TEXT_MIME_TYPES: Record<string, string> = {
  ".json": "application/json",
};

const BINARY_MIME_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".woff2": "font/woff2",
};

const DEFAULT_TEXT_MIME_TYPE = "text/plain";
export const FILE_EXPLORER_STREAM_CHUNK_BYTES = 256 * 1024;
const MAX_CONCURRENT_DIRECTORY_ENTRY_STATS = 16;
const READ_FILE_OPEN_FLAGS =
  process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW;
const ACCESS_OUTSIDE_WORKSPACE_MESSAGE = "Access outside of workspace is not allowed";

function fileRevision(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}`;
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

interface ScopedPathParams {
  root: string;
  relativePath?: string;
  /** The realpath of `root`, when this request has already resolved it. */
  canonicalRoot?: string;
  /** Resolves a path below the root. */
  fileSystem?: Pick<EntryFileSystem, "realpath">;
}

interface ScopedPath {
  canonicalRoot: string;
  requestedPath: string;
  resolvedPath: string;
}

interface EntryPayloadParams {
  root: string;
  canonicalRoot: string;
  relativeDirectory: string;
  name: string;
  fileSystem: EntryFileSystem;
}

export async function listDirectoryEntries({
  root,
  relativePath = ".",
  entryFileSystem = fs,
}: ListDirectoryParams): Promise<FileExplorerDirectory> {
  const directoryPath = await resolveScopedPath({ root, relativePath });
  const stats = await fs.stat(directoryPath.resolvedPath);

  if (!stats.isDirectory()) {
    throw new Error("Requested path is not a directory");
  }

  const relativeDirectory = normalizeRelativePath({
    root,
    targetPath: directoryPath.requestedPath,
  });
  const names = await fs.readdir(directoryPath.resolvedPath);

  // Bounds one listing, so a large directory cannot fill the libuv queue ahead of unrelated reads.
  const limit = pLimit(MAX_CONCURRENT_DIRECTORY_ENTRY_STATS);
  const entriesWithNulls = await limit.map(names, async (name) => {
    try {
      return await buildEntryPayload({
        root,
        canonicalRoot: directoryPath.canonicalRoot,
        relativeDirectory,
        name,
        fileSystem: entryFileSystem,
      });
    } catch (error) {
      // One unavailable child must not hide the rest of the directory.
      if (
        isMissingEntryError(error) ||
        isEntryPermissionError(error) ||
        isOutsideWorkspaceError(error)
      ) {
        return null;
      }
      throw error;
    }
  });
  const entries = entriesWithNulls.filter((entry): entry is FileExplorerEntry => entry !== null);

  entries.sort((a, b) => {
    const modifiedComparison = new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime();
    if (modifiedComparison !== 0) {
      return modifiedComparison;
    }
    return a.name.localeCompare(b.name);
  });

  return { path: relativeDirectory, entries };
}

export async function streamExplorerFile(
  { root, relativePath, maxBytes }: ReadFileParams & { maxBytes?: number },
  consume: (file: FileExplorerFileStream) => Promise<void>,
): Promise<void> {
  const filePath = await resolveScopedPath({ root, relativePath });
  const handle = await openFileForRead(filePath.resolvedPath);

  try {
    const stats = await handle.stat({ bigint: true });
    if (!stats.isFile()) {
      throw new Error("Requested path is not a file");
    }

    const advertisedSize = Number(stats.size);
    if (maxBytes && advertisedSize > maxBytes) {
      throw new Error("File is too large to display");
    }
    const advertisedRevision = fileRevision(stats);
    const ext = path.extname(filePath.resolvedPath).toLowerCase();
    const isImage = ext in IMAGE_MIME_TYPES;
    const isBinary =
      isImage || ext in BINARY_MIME_TYPES || (await isFileHandleBinary(handle, advertisedSize));
    let kind: ExplorerFileKind = "text";
    let mimeType = textMimeTypeForExtension(ext);
    if (isImage) {
      kind = "image";
      mimeType = IMAGE_MIME_TYPES[ext];
    } else if (isBinary) {
      kind = "binary";
      mimeType = BINARY_MIME_TYPES[ext] ?? "application/octet-stream";
    }

    await consume({
      path: normalizeRelativePath({ root, targetPath: filePath.requestedPath }),
      kind,
      encoding: isBinary ? "binary" : "utf-8",
      mimeType,
      size: advertisedSize,
      modifiedAt: stats.mtime.toISOString(),
      revision: advertisedRevision,
      chunks: readFileHandleChunks(handle, advertisedSize, advertisedRevision),
    });
  } finally {
    await handle.close();
  }
}

async function isFileHandleBinary(handle: FileHandle, advertisedSize: number): Promise<boolean> {
  if (advertisedSize === 0) return false;

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let position = 0;
  let suspiciousBytes = 0;
  while (position < advertisedSize) {
    const block = Buffer.allocUnsafe(
      Math.min(FILE_EXPLORER_STREAM_CHUNK_BYTES, advertisedSize - position),
    );
    const { bytesRead } = await handle.read(block, 0, block.byteLength, position);
    if (bytesRead === 0) {
      throw new Error("File changed during transfer");
    }
    const bytes = block.subarray(0, bytesRead);
    for (const byte of bytes) {
      if (byte === 0) return true;
      const isControl = byte < 32 && byte !== 9 && byte !== 10 && byte !== 13;
      if (isControl || byte === 127) suspiciousBytes += 1;
    }
    try {
      decoder.decode(bytes, { stream: true });
    } catch {
      return true;
    }
    position += bytesRead;
  }

  try {
    decoder.decode();
  } catch {
    return true;
  }
  return suspiciousBytes / advertisedSize > 0.3;
}

async function* readFileHandleChunks(
  handle: FileHandle,
  advertisedSize: number,
  advertisedRevision: string,
): AsyncIterable<Uint8Array> {
  let position = 0;
  while (position < advertisedSize) {
    const chunk = Buffer.allocUnsafe(
      Math.min(FILE_EXPLORER_STREAM_CHUNK_BYTES, advertisedSize - position),
    );
    const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, position);
    if (bytesRead === 0) {
      throw new Error("File changed during transfer");
    }
    position += bytesRead;
    yield chunk.subarray(0, bytesRead);
  }

  const finalStats = await handle.stat({ bigint: true });
  if (fileRevision(finalStats) !== advertisedRevision) {
    throw new Error("File changed during transfer");
  }
}

export async function resolveExplorerFilePath({
  root,
  relativePath,
}: ReadFileParams): Promise<string> {
  return (await resolveScopedPath({ root, relativePath })).resolvedPath;
}

async function resolveScopedPath({
  root,
  relativePath = ".",
  canonicalRoot: knownRoot,
  fileSystem = fs,
}: ScopedPathParams): Promise<ScopedPath> {
  const workspacePath = expandUserPath(root);
  const requestedPath = resolvePathFromBase(workspacePath, relativePath);
  assertWithinWorkspace(workspacePath, requestedPath);
  const canonicalRoot = knownRoot ?? (await fs.realpath(workspacePath));
  if (requestedPath === workspacePath) {
    return { canonicalRoot, requestedPath, resolvedPath: canonicalRoot };
  }
  try {
    const canonicalPath = await fileSystem.realpath(requestedPath);
    assertWithinWorkspace(canonicalRoot, canonicalPath);
    return { canonicalRoot, requestedPath, resolvedPath: canonicalPath };
  } catch (error) {
    if (isMissingEntryError(error)) {
      return { canonicalRoot, requestedPath, resolvedPath: requestedPath };
    }
    throw error;
  }
}

function assertWithinWorkspace(root: string, candidate: string): void {
  const relative = path.relative(root, candidate);
  const isOutsideWorkspace =
    relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (isOutsideWorkspace) throw new Error(ACCESS_OUTSIDE_WORKSPACE_MESSAGE);
}

async function openFileForRead(filePath: string): Promise<FileHandle> {
  return fs.open(filePath, READ_FILE_OPEN_FLAGS);
}

async function buildEntryPayload({
  root,
  canonicalRoot,
  relativeDirectory,
  name,
  fileSystem,
}: EntryPayloadParams): Promise<FileExplorerEntry> {
  const listedPath = path.posix.join(relativeDirectory, name);
  // Resolve the listed path the way a later request for it will.
  const entry = await resolveScopedPath({
    root,
    canonicalRoot,
    relativePath: listedPath,
    fileSystem,
  });
  // Follow symlinks for metadata, but keep the requested path in the listing.
  const stats = await fileSystem.stat(entry.resolvedPath);
  const kind: ExplorerEntryKind = stats.isDirectory() ? "directory" : "file";
  return {
    name,
    path: listedPath,
    kind,
    size: stats.size,
    modifiedAt: stats.mtime.toISOString(),
  };
}

function isMissingEntryError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP";
}

function isEntryPermissionError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "EACCES" || code === "EPERM";
}

function isOutsideWorkspaceError(error: unknown): boolean {
  return error instanceof Error && error.message === ACCESS_OUTSIDE_WORKSPACE_MESSAGE;
}

function normalizeRelativePath({ root, targetPath }: { root: string; targetPath: string }): string {
  const normalizedRoot = expandUserPath(root);
  const relative = path.relative(normalizedRoot, targetPath);
  return relative === "" ? "." : relative.split(path.sep).join("/");
}

function textMimeTypeForExtension(ext: string): string {
  return TEXT_MIME_TYPES[ext] ?? DEFAULT_TEXT_MIME_TYPE;
}
