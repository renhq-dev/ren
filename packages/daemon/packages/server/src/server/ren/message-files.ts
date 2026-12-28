import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, extname, isAbsolute } from "node:path";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { getErrorMessage } from "@ren/protocol/error-utils";
import type { UploadedFileAttachment } from "@ren/protocol/messages";
import { z } from "zod";
import { sniffRasterMimeType } from "../agent/image-dimensions.js";
import { RenToolInputError } from "../agent/tools/types.js";
import { MAX_UPLOADED_IMAGE_BYTES, writeUploadedFile } from "../file-upload/index.js";

export const messageFilesSchema = z
  .array(z.string().min(1))
  .max(16)
  .optional()
  .describe(
    "Absolute file paths on the calling host, up to 50 MiB each. Raster images are sent as images.",
  );

const mimeTypes: Partial<Record<string, string>> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

async function readFileBytes(path: string): Promise<Buffer> {
  if (!isAbsolute(path)) throw new Error("expected an absolute path on the calling host");
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error("expected a regular file");
    if (stats.size > MAX_UPLOADED_IMAGE_BYTES) throw new Error("file exceeds the 50 MiB limit");
    const bytes = Buffer.allocUnsafe(stats.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stats.size) throw new Error("file size changed while reading");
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

export async function readMessageFiles(paths: string[] | undefined): Promise<MessageFile[]> {
  const files: MessageFile[] = [];
  for (const path of paths ?? []) {
    try {
      const bytes = await readFileBytes(path);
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

export async function storeMessageFiles(
  files: MessageFile[],
  destination: { renHome?: string } | { client: DaemonClient },
): Promise<UploadedFileAttachment[] | undefined> {
  if (!files.length) return undefined;
  const attachments: UploadedFileAttachment[] = [];
  for (const { image, ...input } of files) {
    let attachment: UploadedFileAttachment;
    if ("client" in destination) {
      const { file, error } = await destination.client.uploadFile(input);
      if (error || !file) throw new Error(error ?? `Upload failed for ${input.fileName}`);
      attachment = file;
    } else {
      if (!destination.renHome) throw new RenToolInputError("renHome is required to attach files");
      attachment = await writeUploadedFile({ renHome: destination.renHome, ...input });
    }
    attachments.push(image ? { ...attachment, role: "image" } : attachment);
  }
  return attachments;
}
