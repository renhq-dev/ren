import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { getErrorMessage } from "@ren/protocol/error-utils";
import {
  MAX_UPLOADED_IMAGE_BYTES,
  type FileUploadRequest,
  type FileUploadResponse,
} from "@ren/protocol/messages";

export const MAX_UPLOAD_COUNT = 16;
export const MAX_UPLOAD_BATCH_BYTES = 100 * 1024 * 1024;

export function assertUploadSize(size: number): void {
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_UPLOADED_IMAGE_BYTES) {
    throw new Error("Upload size must be between 0 and 50 MiB.");
  }
}

function checkPendingUpload(
  request: FileUploadRequest,
  pending: ReadonlyMap<string, { size: number }> | undefined,
): void {
  assertUploadSize(request.size);
  if (!pending) return;
  if (!pending.has(request.requestId) && pending.size >= MAX_UPLOAD_COUNT) {
    throw new Error("Too many pending uploads.");
  }
  let total = request.size;
  for (const [id, upload] of pending) {
    if (id !== request.requestId) total += upload.size;
  }
  if (total > MAX_UPLOAD_BATCH_BYTES) throw new Error("Pending uploads exceed 100 MiB.");
}

export function admitUpload(
  request: FileUploadRequest,
  pending: ReadonlyMap<string, { size: number }> | undefined,
  finished: (response: FileUploadResponse) => void,
): boolean {
  try {
    checkPendingUpload(request, pending);
    return true;
  } catch (error) {
    finished({
      type: "file.upload.response",
      payload: { requestId: request.requestId, file: null, error: getErrorMessage(error) },
    });
    return false;
  }
}

export async function writeNewUpload(path: string, bytes: Uint8Array): Promise<void> {
  assertUploadSize(bytes.byteLength);
  const directory = dirname(path);
  await mkdir(dirname(directory), { recursive: true });
  await mkdir(directory);
  try {
    await writeFile(path, bytes, { flag: "wx" });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
