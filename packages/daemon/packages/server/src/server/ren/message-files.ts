import { constants } from "node:fs";
import { lstat, open, realpath, rm } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { getErrorMessage } from "@ren/protocol/error-utils";
import type { UploadedFileAttachment } from "@ren/protocol/messages";
import { z } from "zod";
import { isPathInsideRoot } from "../../utils/path.js";
import { sniffRasterMimeType } from "../agent/image-dimensions.js";
import { RenToolInputError } from "../agent/tools/types.js";
import { MAX_UPLOADED_IMAGE_BYTES, writeUploadedFile } from "../file-upload/index.js";
import { MAX_UPLOAD_BATCH_BYTES, MAX_UPLOAD_COUNT } from "./upload-storage.js";

export const messageFilesSchema = z
  .array(z.string().min(1))
  .max(MAX_UPLOAD_COUNT)
  .optional()
  .describe(
    "Agent callers only. Absolute file paths on the calling host, up to 50 MiB each and 100 MiB total. Raster images are sent as images.",
  );

const mimeTypes: Partial<Record<string, string>> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".pdf": "application/pdf",
};

async function readFileBytes(path: string, size: number): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size !== size) throw new Error("file changed before reading");
    const bytes = Buffer.allocUnsafe(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error("file size changed while reading");
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

interface MessageFile {
  fileName: string;
  mimeType: string;
  bytes: Buffer;
  image: boolean;
}

interface FileCaller {
  callerAgentId?: string;
  renHome?: string;
}

export async function readMessageFiles(
  paths: string[] | undefined,
  caller?: FileCaller,
): Promise<MessageFile[]> {
  if (!paths?.length) return [];
  if (caller && !caller.callerAgentId) throw new RenToolInputError("Files require an agent caller");
  if (caller && !caller.renHome) throw new RenToolInputError("renHome is required to attach files");
  if (paths.length > MAX_UPLOAD_COUNT) throw new RenToolInputError("Too many files");
  const home = caller?.renHome && (await realpath(caller.renHome));
  const entries = [];
  let total = 0;
  for (const path of paths) {
    try {
      if (!isAbsolute(path)) throw new Error("expected an absolute path on the calling host");
      const target = join(await realpath(dirname(path)), basename(path));
      if (
        home &&
        isPathInsideRoot(home, target) &&
        !isPathInsideRoot(join(home, "uploads"), target)
      ) {
        throw new Error("access to daemon state is not allowed");
      }
      const stats = await lstat(target);
      if (!stats.isFile()) throw new Error("expected a regular file");
      if (stats.size > MAX_UPLOADED_IMAGE_BYTES) throw new Error("file exceeds the 50 MiB limit");
      total += stats.size;
      if (total > MAX_UPLOAD_BATCH_BYTES) throw new Error("files exceed the 100 MiB limit");
      entries.push({ path: target, size: stats.size });
    } catch (error) {
      throw new RenToolInputError(`Cannot attach ${path}: ${getErrorMessage(error)}`);
    }
  }
  const files: MessageFile[] = [];
  for (const { path, size } of entries) {
    try {
      const bytes = await readFileBytes(path, size);
      const raster = sniffRasterMimeType(bytes);
      files.push({
        fileName: basename(path),
        mimeType: raster ?? mimeTypes[extname(path).toLowerCase()] ?? "application/octet-stream",
        bytes,
        image: raster !== null,
      });
    } catch (error) {
      throw new RenToolInputError(`Cannot attach ${path}: ${getErrorMessage(error)}`);
    }
  }
  return files;
}

async function removeLocalUploads(attachments: UploadedFileAttachment[]) {
  await Promise.all(
    attachments.map(({ path }) => rm(dirname(path), { recursive: true, force: true })),
  );
}

export async function storeMessageFiles(
  files: MessageFile[],
  destination: { renHome: string | undefined } | { client: DaemonClient },
): Promise<UploadedFileAttachment[] | undefined> {
  if (!files.length) return undefined;
  const attachments: UploadedFileAttachment[] = [];
  try {
    for (const { image, ...input } of files) {
      let attachment: UploadedFileAttachment;
      if ("client" in destination) {
        const { file, error } = await destination.client.uploadFile(input);
        if (error || !file) throw new Error(error ?? `Upload failed for ${input.fileName}`);
        attachment = file;
      } else {
        if (!destination.renHome)
          throw new RenToolInputError("renHome is required to attach files");
        attachment = await writeUploadedFile({ renHome: destination.renHome, ...input });
      }
      attachments.push(image ? { ...attachment, role: "image" } : attachment);
    }
    return attachments;
  } catch (error) {
    if (!("client" in destination)) await removeLocalUploads(attachments);
    throw error;
  }
}

export async function withLocalMessageFiles<T>(
  paths: string[] | undefined,
  caller: FileCaller,
  dispatch: (attachments: UploadedFileAttachment[] | undefined, commit: () => void) => Promise<T>,
): Promise<T> {
  const attachments = await storeMessageFiles(await readMessageFiles(paths, caller), {
    renHome: caller.renHome,
  });
  const state = { committed: false };
  try {
    return await dispatch(attachments, () => {
      state.committed = true;
    });
  } catch (error) {
    if (attachments && !state.committed) await removeLocalUploads(attachments);
    throw error;
  }
}
