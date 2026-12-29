import { randomUUID } from "node:crypto";
import path from "node:path";
import { getRelativePathInsideRoot, normalizePathForIdentity } from "../utils/path.js";

/**
 * Where the daemon saves conversation attachments under `$REN_DAEMON_HOME`, and how it names them.
 * A scoped session reads an attachment only when its path matches one of these layouts, so the
 * names are built and recognized here together.
 */

const UPLOADS_DIRECTORY = "uploads";
const UPLOADED_FILE = /^upload_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[\\/][^\\/]+$/;

export function createUploadId(): string {
  return `upload_${randomUUID()}`;
}

export function uploadsRoot(renHome: string): string {
  return path.join(renHome, UPLOADS_DIRECTORY);
}

/** The directory holding the one file of an upload. */
export function uploadDirectory(renHome: string, uploadId: string): string {
  return path.join(uploadsRoot(renHome), uploadId);
}

export const PROVIDER_IMAGES_DIRECTORY = "paseo-attachments";
/** Regular expression source for a provider image's file name. */
export const PROVIDER_IMAGE_FILE_NAME = "[0-9a-f]{64}\\.[a-z0-9]+";
const PROVIDER_IMAGE_FILE = new RegExp(`^${PROVIDER_IMAGE_FILE_NAME}$`);

export function providerImagesRoot(renHome: string): string {
  return path.join(renHome, PROVIDER_IMAGES_DIRECTORY);
}

export function providerImageFileName(sha256: string, extension: string): string {
  return `${sha256}.${extension}`;
}

/**
 * Whether an absolute path names one saved attachment, after `..` and symlinks resolve. The
 * directories holding attachments never match, nor does anything else stored in them.
 */
export function isAttachmentFile(renHome: string, filePath: string): boolean {
  const target = normalizePathForIdentity(filePath);
  const matches = (root: string, file: RegExp) => {
    const relative = getRelativePathInsideRoot(normalizePathForIdentity(root), target);
    return relative !== null && file.test(relative);
  };
  return (
    matches(uploadsRoot(renHome), UPLOADED_FILE) ||
    matches(providerImagesRoot(renHome), PROVIDER_IMAGE_FILE)
  );
}
