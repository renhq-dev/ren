import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { parseLocalImagePath, stripCwdPrefix } from "@ren/protocol/path-utils";
import { isPathInsideRoot, normalizePathForIdentity } from "../../utils/path.js";
import type { AgentTimelineItem, ToolCallTimelineItem } from "../agent/agent-sdk-types.js";
import { sniffRasterMimeType, type SupportedRasterMimeType } from "../agent/image-dimensions.js";
import { normalizeCodexThreadItemType } from "../agent/providers/codex/thread-item-type.js";
import {
  MAX_PROVIDER_IMAGE_BYTES,
  renderProviderImageOutputAsAssistantMarkdown,
} from "../agent/providers/provider-image-output.js";
import {
  isAttachmentFile,
  providerImageFileName,
  providerImagesRoot,
} from "../attachment-files.js";
import { DaemonStateGuard } from "../daemon-state-guard.js";
import { loadPersistedConfigAsync } from "../persisted-config.js";
import { resolveRenHome } from "../ren-home.js";

const PRIVATE_ATTACHMENT_DIR_MODE = 0o700;
const MATERIALIZED_IMAGE_FILE_MODE = 0o600;
const SNAPSHOT_CHUNK_BYTES = 64 * 1024;
const MIN_SNIFF_BYTES = 12;

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isRemoteOrInlineSource(value: string): boolean {
  return /^(?:https?:|blob:|data:)/i.test(value);
}

function displayPathForImageView(rawPath: string, cwd: string | null | undefined): string {
  if (isRemoteOrInlineSource(rawPath)) return rawPath;
  const parsed = parseLocalImagePath(rawPath);
  if (!parsed) return rawPath;
  switch (parsed.kind) {
    case "posix":
    case "drive":
      return stripCwdPrefix(parsed.path, cwd ?? undefined);
    case "unc":
      return parsed.canonical;
    case "relative":
      return parsed.path;
    default:
      return rawPath;
  }
}

function localFilesystemPath(rawPath: string, cwd: string | null | undefined): string | null {
  if (isRemoteOrInlineSource(rawPath)) return null;
  const parsed = parseLocalImagePath(rawPath);
  if (!parsed) return null;
  switch (parsed.kind) {
    case "posix":
    case "drive":
      return parsed.path;
    case "relative": {
      const base = nonEmptyString(cwd);
      return base ? path.resolve(base, parsed.path) : null;
    }
    case "unc":
    default:
      return null;
  }
}

const EXTENSION_BY_MIME: Record<SupportedRasterMimeType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

async function ensurePrivateAttachmentDir(renHome: string): Promise<string | null> {
  const dir = providerImagesRoot(renHome);
  await fs.mkdir(dir, { recursive: true, mode: PRIVATE_ATTACHMENT_DIR_MODE });
  const stats = await fs.lstat(dir);
  const uid = process.platform === "win32" ? undefined : process.getuid?.();
  if (
    !stats.isDirectory() ||
    (uid !== undefined && (stats.uid !== uid || (stats.mode & 0o077) !== 0))
  ) {
    return null;
  }
  return dir;
}

async function readInitialChunk(handle: fs.FileHandle): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(SNAPSHOT_CHUNK_BYTES);
  let filled = 0;
  while (filled < MIN_SNIFF_BYTES) {
    const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, null);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

async function isProtectedDaemonState(renHome: string, realPath: string): Promise<boolean> {
  const defaultGuard = new DaemonStateGuard({ renHome });
  if (!defaultGuard.reachesDaemonState({ cwd: realPath, relativePath: "." })) {
    return false;
  }
  let configuredWorktreesRoot: string | undefined;
  try {
    configuredWorktreesRoot = (await loadPersistedConfigAsync(renHome)).worktrees?.root?.trim();
  } catch {
    return true;
  }
  if (!configuredWorktreesRoot) return true;
  const configuredGuard = new DaemonStateGuard({
    renHome,
    worktreesRoot: configuredWorktreesRoot,
  });
  return configuredGuard.reachesDaemonState({ cwd: realPath, relativePath: "." });
}

export async function snapshotLocalImageFile(
  rawPath: string,
  options?: {
    cwd?: string | null | undefined;
    renHome?: string | undefined;
  },
): Promise<string | null> {
  const fsPath = localFilesystemPath(rawPath, options?.cwd);
  if (!fsPath) return null;
  const renHome = options?.renHome ?? resolveRenHome();
  let realPath: string;
  try {
    realPath = await fs.realpath(fsPath);
  } catch {
    return null;
  }
  const normalizedTarget = normalizePathForIdentity(realPath);
  const normalizedAttachments = normalizePathForIdentity(providerImagesRoot(renHome));
  if (
    isPathInsideRoot(normalizedAttachments, normalizedTarget) &&
    isAttachmentFile(renHome, realPath)
  ) {
    return path.join(providerImagesRoot(renHome), path.basename(realPath));
  }
  if (await isProtectedDaemonState(renHome, realPath)) {
    return null;
  }

  let sourceHandle: fs.FileHandle | null = null;
  let stagingHandle: fs.FileHandle | null = null;
  let stagingPath: string | null = null;
  try {
    const openFlags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
    sourceHandle = await fs.open(realPath, openFlags);
    const stats = await sourceHandle.stat();
    if (!stats.isFile() || stats.size <= 0 || stats.size > MAX_PROVIDER_IMAGE_BYTES) {
      return null;
    }

    const firstChunk = await readInitialChunk(sourceHandle);
    if (firstChunk.length === 0) return null;
    const mimeType = sniffRasterMimeType(firstChunk);
    if (!mimeType) return null;

    const dir = await ensurePrivateAttachmentDir(renHome);
    if (!dir) return null;

    const candidateStagingPath = path.join(dir, `.pending-${randomUUID()}`);
    stagingHandle = await fs.open(candidateStagingPath, "wx", MATERIALIZED_IMAGE_FILE_MODE);
    stagingPath = candidateStagingPath;
    await stagingHandle.chmod(MATERIALIZED_IMAGE_FILE_MODE);

    const hash = createHash("sha256");
    let totalBytes = firstChunk.length;
    hash.update(firstChunk);
    await stagingHandle.writeFile(firstChunk);

    const buffer = Buffer.allocUnsafe(SNAPSHOT_CHUNK_BYTES);
    while (true) {
      const { bytesRead } = await sourceHandle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > MAX_PROVIDER_IMAGE_BYTES) return null;
      const slice = buffer.subarray(0, bytesRead);
      hash.update(slice);
      await stagingHandle.writeFile(slice);
    }

    await stagingHandle.close();
    stagingHandle = null;

    const targetPath = path.join(
      dir,
      providerImageFileName(hash.digest("hex"), EXTENSION_BY_MIME[mimeType]),
    );
    try {
      await fs.stat(targetPath);
      return targetPath;
    } catch {
      try {
        await fs.rename(stagingPath, targetPath);
        stagingPath = null;
        return targetPath;
      } catch (renameError) {
        try {
          await fs.stat(targetPath);
          return targetPath;
        } catch {
          throw renameError;
        }
      }
    }
  } catch {
    return null;
  } finally {
    if (stagingHandle) {
      await stagingHandle.close().catch(() => {});
    }
    if (sourceHandle) {
      await sourceHandle.close().catch(() => {});
    }
    if (stagingPath) {
      await fs.unlink(stagingPath).catch(() => {});
    }
  }
}

export function mapCodexImageViewToolCall(
  item: Record<string, unknown>,
  options?: {
    cwd?: string | null | undefined;
  },
): ToolCallTimelineItem | null {
  const itemId = nonEmptyString(item.id);
  const rawPath = nonEmptyString(item.path);
  if (!itemId || !rawPath) return null;
  return {
    type: "tool_call",
    callId: itemId,
    name: "view_image",
    status: "completed",
    error: null,
    detail: {
      type: "read",
      filePath: displayPathForImageView(rawPath, options?.cwd),
    },
  };
}

export async function codexImageViewImagesToTimeline(
  item: unknown,
  options?: {
    cwd?: string | null | undefined;
    snapshot?: boolean | undefined;
    renHome?: string | undefined;
  },
): Promise<AgentTimelineItem[]> {
  const itemRecord = toRecord(item);
  if (!itemRecord) return [];
  if (normalizeCodexThreadItemType(itemRecord.type) !== "imageView") return [];
  const itemId = nonEmptyString(itemRecord.id);
  const rawPath = nonEmptyString(itemRecord.path);
  if (!itemId || !rawPath) return [];
  const snapshotted = options?.snapshot
    ? await snapshotLocalImageFile(rawPath, { cwd: options.cwd, renHome: options.renHome })
    : null;
  const imageItem = await renderProviderImageOutputAsAssistantMarkdown(
    { path: snapshotted ?? rawPath },
    { toolCallId: itemId, imageIndex: 0 },
  );
  return imageItem ? [imageItem] : [];
}
