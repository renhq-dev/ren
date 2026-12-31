import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { readImagePreview, type ImageAttachment, type UploadedFileAttachment } from "./images";
import type { RenDaemonClient } from "../daemon/daemon";
import {
  isForkTranscript,
  isImageQueueAttachment,
  isVideoQueueAttachment,
  type QueueAttachment,
} from "./queue";

const MEGABYTE = 1024 * 1024;
export const MAX_UPLOAD_FILE_BYTES = 25 * MEGABYTE;

export interface PendingFileUpload {
  type: "upload";
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
}

export type FileAttachmentEntry = PendingFileUpload | QueueAttachment;

export interface ReadyFiles {
  images: ImageAttachment[];
  attachments: QueueAttachment[];
}

export function groupAttachments(
  entries: readonly FileAttachmentEntry[],
  hideForkTranscript = false,
) {
  const images: QueueAttachment[] = [];
  const videos: FileAttachmentEntry[] = [];
  const files: FileAttachmentEntry[] = [];
  for (const entry of entries) {
    if (entry.type !== "upload" && isImageQueueAttachment(entry)) images.push(entry);
    else if (isVideoQueueAttachment(entry)) videos.push(entry);
    else if (!hideForkTranscript || !isForkTranscript(entry)) files.push(entry);
  }
  return { images, videos, files };
}

export interface FileDraft {
  images: ImageAttachment[];
  attachments: FileAttachmentEntry[];
  error: string | null;
}

export interface FileDraftTarget {
  update: (updater: (draft: FileDraft) => FileDraft) => void;
  isPending: (uploadId: string) => boolean;
}

export function partitionFiles(files: Iterable<File>): { images: File[]; others: File[] } {
  const images: File[] = [];
  const others: File[] = [];
  for (const file of files) {
    (file.type.startsWith("image/") ? images : others).push(file);
  }
  return { images, others };
}

export function describeFileRejection(file: Pick<File, "name" | "size">): string | null {
  if (file.size <= MAX_UPLOAD_FILE_BYTES) return null;
  return t("composer.attachments.fileSizeLimit", {
    name: file.name || t("composer.attachments.attachedFile"),
    limitMb: MAX_UPLOAD_FILE_BYTES / MEGABYTE,
  });
}

export function readyFiles({ images, attachments }: Omit<FileDraft, "error">): ReadyFiles | null {
  return attachments.every((entry) => entry.type !== "upload") &&
    images.every((img) => img.uploaded !== null)
    ? { images, attachments }
    : null;
}

export function isUploadPending(draft: Omit<FileDraft, "error">, uploadId: string): boolean {
  return (
    draft.attachments.some((entry) => entry.type === "upload" && entry.id === uploadId) ||
    draft.images.some((img) => img.id === uploadId && img.uploaded === null)
  );
}

function addDraftError(draft: FileDraft, message: string): FileDraft {
  return { ...draft, error: draft.error ? `${draft.error}; ${message}` : message };
}

export function startUploads(
  draft: FileDraft,
  uploads: readonly PendingFileUpload[],
  error: string | null = null,
): FileDraft {
  return { ...draft, attachments: [...draft.attachments, ...uploads], error };
}

const settledUploads = new WeakSet<QueueAttachment>();

export function takeSettledUpload(attachment: QueueAttachment): boolean {
  return settledUploads.delete(attachment);
}

export function settleUpload(
  draft: FileDraft,
  uploadId: string,
  result: { attachment: QueueAttachment } | { error: string },
): FileDraft {
  const index = draft.attachments.findIndex(
    (entry) => entry.type === "upload" && entry.id === uploadId,
  );
  if (index < 0) return draft;
  if ("error" in result) {
    return addDraftError(
      { ...draft, attachments: draft.attachments.toSpliced(index, 1) },
      result.error,
    );
  }
  settledUploads.add(result.attachment);
  return { ...draft, attachments: draft.attachments.with(index, result.attachment) };
}

export function startImages(draft: FileDraft, images: readonly ImageAttachment[]): FileDraft {
  return images.length === 0 ? draft : { ...draft, images: [...draft.images, ...images] };
}

export function removeImage(draft: FileDraft, imageId: string): FileDraft {
  return { ...draft, images: draft.images.filter((img) => img.id !== imageId) };
}

export function settleImage(
  draft: FileDraft,
  imageId: string,
  result: { attachment: UploadedFileAttachment } | { error: string },
): FileDraft {
  if (!isUploadPending(draft, imageId)) return draft;
  if ("error" in result) return addDraftError(removeImage(draft, imageId), result.error);
  return {
    ...draft,
    images: draft.images.map((img) =>
      img.id === imageId ? { ...img, uploaded: { ...result.attachment, role: "image" } } : img,
    ),
  };
}

export function removeAttachment(draft: FileDraft, target: FileAttachmentEntry): FileDraft {
  return { ...draft, attachments: draft.attachments.filter((att) => att !== target) };
}

type UploadClient = Pick<RenDaemonClient, "uploadFile"> | null;

async function uploadFile(
  client: UploadClient,
  file: File,
  item: PendingFileUpload | ImageAttachment,
  { update, isPending }: FileDraftTarget,
): Promise<void> {
  const { id, mimeType } = item;
  const [fileName, settle] =
    "fileName" in item ? [item.fileName, settleUpload] : [item.name, settleImage];
  try {
    if (!client) throw new Error(t("errors.common.notConnected"));
    const bytes = await file.arrayBuffer();
    if (!isPending(id)) return;
    const result = await client.uploadFile({
      fileName: fileName || "attachment",
      mimeType,
      bytes,
      modifiedAt: new Date(file.lastModified).toISOString(),
    });
    if (result.error !== null || !result.file) {
      throw new Error(result.error || t("composer.attachments.uploadNoFile"));
    }
    const attachment = fileName ? result.file : { ...result.file, fileName: "" };
    update((draft) => settle(draft, id, { attachment }));
  } catch (err) {
    const error = t("composer.attachments.uploadFailed", {
      name: fileName || t("composer.attachments.attachedFile"),
      reason: errorText(err),
    });
    update((draft) => settle(draft, id, { error }));
  }
}

function validateFiles(files: readonly File[]) {
  const accepted: File[] = [];
  const rejections: string[] = [];
  for (const file of files) {
    const rejection = describeFileRejection(file);
    if (rejection) rejections.push(rejection);
    else accepted.push(file);
  }
  return { accepted, error: rejections.join("; ") };
}

export async function attachFiles(
  client: UploadClient,
  files: readonly File[],
  target: FileDraftTarget,
): Promise<void> {
  const { accepted, error } = validateFiles(files);
  const entries = accepted.map((file) => ({
    file,
    upload: {
      type: "upload" as const,
      id: crypto.randomUUID(),
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
    },
  }));
  const uploads = entries.map(({ upload }) => upload);
  target.update((draft) => startUploads(draft, uploads, error || null));
  await Promise.all(entries.map(({ file, upload }) => uploadFile(client, file, upload, target)));
}

export async function attachImages(
  client: UploadClient,
  files: readonly File[],
  target: FileDraftTarget,
  onPreviewed: () => void = () => {},
): Promise<void> {
  const { accepted, error } = validateFiles(files);
  if (error) target.update((draft) => addDraftError(draft, error));

  const read = await Promise.all(
    accepted.map(async (file) => {
      try {
        const image: ImageAttachment = {
          id: crypto.randomUUID(),
          mimeType: file.type || "image/png",
          previewUrl: await readImagePreview(file),
          name: file.name || "image.png",
          size: file.size,
          uploaded: null,
        };
        return { file, image };
      } catch (err) {
        target.update((draft) =>
          addDraftError(draft, err instanceof Error ? err.message : String(err)),
        );
        return null;
      }
    }),
  );
  const ready = read.flatMap((entry) => entry ?? []);
  const images = ready.map(({ image }) => image);
  if (images.length) target.update((draft) => startImages(draft, images));
  onPreviewed();

  await Promise.all(ready.map(({ file, image }) => uploadFile(client, file, image, target)));
}

export function dragCarriesFiles(
  data: (Pick<DataTransfer, "types"> & Partial<Pick<DataTransfer, "items">>) | null,
): boolean {
  if (!data) return false;
  return (
    Array.from(data.types).includes("Files") ||
    Array.from(data.items ?? []).some((item) => item.kind === "file")
  );
}

export function readPastedFiles(data: Pick<DataTransfer, "files" | "items"> | null): File[] {
  if (!data) return [];
  if (data.files.length > 0) return Array.from(data.files);
  return Array.from(data.items)
    .filter((item) => item.kind === "file")
    .flatMap((item) => item.getAsFile() ?? []);
}

export function isFileNameListing(text: string, files: readonly Pick<File, "name">[]): boolean {
  const names = new Set(files.map((f) => f.name));
  return text
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .every(
      (line) =>
        !line ||
        names.has(line) ||
        (line.startsWith("/") && names.has(line.slice(line.lastIndexOf("/") + 1))),
    );
}
