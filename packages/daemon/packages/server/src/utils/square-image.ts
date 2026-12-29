import { readImageDimensions, sniffRasterMimeType } from "../server/agent/image-dimensions.js";
import { normalizeAvatar } from "../server/ren/avatar.js";

export const MAX_SQUARE_IMAGE_BYTES = 512 * 1024;
export const MAX_SQUARE_IMAGE_DIMENSION = 1024;

export class InvalidSquareImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSquareImageError";
  }
}

export interface ValidatedSquareImage {
  bytes: Buffer;
  data: string;
  mimeType: string;
}

/**
 * Validates an uploaded square raster image (`<= MAX_SQUARE_IMAGE_BYTES`, magic-byte PNG/JPEG/GIF/WebP/ICO,
 * no SVG, square up to `MAX_SQUARE_IMAGE_DIMENSION` px), unwrapping any PNG-encoded ICO frame.
 */
export function validateSquareImage(
  buffer: Buffer,
  options?: { subject?: string },
): ValidatedSquareImage {
  const subject = options?.subject ?? "Image";
  const subjectLower = subject.toLowerCase();

  if (buffer.length === 0 || buffer.length > MAX_SQUARE_IMAGE_BYTES) {
    throw new InvalidSquareImageError(
      `${subject} must be ${MAX_SQUARE_IMAGE_BYTES / 1024} KB or smaller`,
    );
  }
  const normalized = normalizeAvatar(buffer);
  const mimeType = sniffRasterMimeType(normalized);
  if (!mimeType) {
    throw new InvalidSquareImageError(`Unsupported or invalid ${subjectLower} file`);
  }
  const size = readImageDimensions(normalized);
  if (
    !size ||
    size.width <= 0 ||
    size.width !== size.height ||
    size.width > MAX_SQUARE_IMAGE_DIMENSION
  ) {
    throw new InvalidSquareImageError(
      `${subject} must be a square image up to ${MAX_SQUARE_IMAGE_DIMENSION}×${MAX_SQUARE_IMAGE_DIMENSION}`,
    );
  }
  return {
    bytes: normalized,
    data: normalized.toString("base64"),
    mimeType,
  };
}
