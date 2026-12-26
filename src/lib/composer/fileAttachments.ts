import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { isVideoPath } from "../links";
import { readImagePreview, type ImageAttachment, type UploadedFileAttachment } from "./images";
import type { RenDaemonClient } from "../daemon/daemon";
import type { QueueAttachment } from "./queue";

const MEGABYTE = 1024 * 1024;
export const MAX_UPLOAD_FILE_BYTES = 25 * MEGABYTE;

export interface PendingFileUpload {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  order?: number;
}

export type FileAttachmentEntry =
  | { kind: "attachment"; attachment: QueueAttachment }
  | { kind: "upload"; upload: PendingFileUpload };

export function isVideoUpload(upload: Pick<PendingFileUpload, "fileName" | "mimeType">): boolean {
  return upload.mimeType.toLowerCase().startsWith("video/") || isVideoPath(upload.fileName);
}

export interface FileDraft {
  images: ImageAttachment[];
  attachments: QueueAttachment[];
  uploads: PendingFileUpload[];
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

export function hasPendingUploads(draft: Pick<FileDraft, "uploads" | "images">): boolean {
  return draft.uploads.length > 0 || draft.images.some((img) => img.uploaded === null);
}

export function isUploadPending(
  draft: Pick<FileDraft, "uploads" | "images">,
  uploadId: string,
): boolean {
  return (
    draft.uploads.some((u) => u.id === uploadId) ||
    draft.images.some((img) => img.id === uploadId && img.uploaded === null)
  );
}

function addDraftError(draft: FileDraft, message: string): FileDraft {
  return { ...draft, error: draft.error ? `${draft.error}; ${message}` : message };
}

let nextUploadOrder = 0;
const attachmentOrder = new WeakMap<QueueAttachment, number>();

export function startUploads(
  draft: FileDraft,
  uploads: readonly PendingFileUpload[],
  error: string | null = null,
): FileDraft {
  const stamped = uploads.map((upload) =>
    upload.order !== undefined ? upload : { ...upload, order: ++nextUploadOrder },
  );
  return { ...draft, uploads: [...draft.uploads, ...stamped], error };
}

export function cancelUpload(draft: FileDraft, uploadId: string): FileDraft {
  return { ...draft, uploads: draft.uploads.filter((u) => u.id !== uploadId) };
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
  const upload = draft.uploads.find((u) => u.id === uploadId);
  if (!upload) return draft;
  const next = cancelUpload(draft, uploadId);
  if ("error" in result) return addDraftError(next, result.error);
  settledUploads.add(result.attachment);
  const order = upload.order;
  if (order !== undefined) {
    attachmentOrder.set(result.attachment, order);
    const attachments = [...next.attachments];
    const insertAt = attachments.findIndex((existing) => {
      const existingOrder = attachmentOrder.get(existing);
      return existingOrder !== undefined && existingOrder > order;
    });
    if (insertAt === -1) attachments.push(result.attachment);
    else attachments.splice(insertAt, 0, result.attachment);
    return { ...next, attachments };
  }
  return { ...next, attachments: [...next.attachments, result.attachment] };
}

export function fileAttachmentEntryKey(
  entry: FileAttachmentEntry,
  keyForAttachment: (attachment: QueueAttachment) => string,
): string {
  return entry.kind === "upload"
    ? ["upload", entry.upload.id].join(":")
    : keyForAttachment(entry.attachment);
}

export function orderFileEntries(
  attachments: readonly QueueAttachment[],
  uploads: readonly PendingFileUpload[],
): FileAttachmentEntry[] {
  if (uploads.length === 0) {
    return attachments.map((attachment) => ({ kind: "attachment", attachment }));
  }
  if (attachments.length === 0) {
    return uploads.map((upload) => ({ kind: "upload", upload }));
  }
  const tagged: Array<{
    entry: FileAttachmentEntry;
    order: number;
    seq: number;
  }> = [];
  let seq = 0;
  let highWater = 0;
  for (const attachment of attachments) {
    const recorded = attachmentOrder.get(attachment);
    const order = recorded ?? highWater;
    if (recorded !== undefined && recorded > highWater) highWater = recorded;
    tagged.push({ entry: { kind: "attachment", attachment }, order, seq: seq++ });
  }
  for (const upload of uploads) {
    const order = upload.order ?? Number.MAX_SAFE_INTEGER;
    tagged.push({ entry: { kind: "upload", upload }, order, seq: seq++ });
  }
  tagged.sort((a, b) => a.order - b.order || a.seq - b.seq);
  return tagged.map((item) => item.entry);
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

export function removeAttachment(draft: FileDraft, target: QueueAttachment): FileDraft {
  return { ...draft, attachments: draft.attachments.filter((att) => att !== target) };
}

async function uploadFile(
  client: Pick<RenDaemonClient, "uploadFile"> | null,
  file: File,
  upload: Pick<PendingFileUpload, "id" | "fileName" | "mimeType">,
  isPending: FileDraftTarget["isPending"],
): Promise<UploadedFileAttachment | null> {
  if (!client) throw new Error(t("errors.common.notConnected"));
  const bytes = await file.arrayBuffer();
  if (!isPending(upload.id)) return null;
  const result = await client.uploadFile({
    fileName: upload.fileName || "attachment",
    mimeType: upload.mimeType,
    bytes,
    modifiedAt: new Date(file.lastModified).toISOString(),
  });
  if (result.error !== null || !result.file) {
    throw new Error(result.error || t("composer.attachments.uploadNoFile"));
  }
  return upload.fileName ? result.file : { ...result.file, fileName: "" };
}

function failureReason(err: unknown): string {
  return errorText(err);
}

export async function attachFiles(
  client: Pick<RenDaemonClient, "uploadFile"> | null,
  files: readonly File[],
  { update, isPending }: FileDraftTarget,
): Promise<void> {
  const accepted: { file: File; upload: PendingFileUpload }[] = [];
  const rejections: string[] = [];
  for (const file of files) {
    const rejection = describeFileRejection(file);
    if (rejection) {
      rejections.push(rejection);
      continue;
    }
    accepted.push({
      file,
      upload: {
        id: crypto.randomUUID(),
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
      },
    });
  }

  update((draft) =>
    startUploads(
      draft,
      accepted.map(({ upload }) => upload),
      rejections.join("; ") || null,
    ),
  );

  await Promise.all(
    accepted.map(async ({ file, upload }) => {
      try {
        const attachment = await uploadFile(client, file, upload, isPending);
        if (attachment) update((draft) => settleUpload(draft, upload.id, { attachment }));
      } catch (err) {
        update((draft) =>
          settleUpload(draft, upload.id, {
            error: t("composer.attachments.uploadFailed", {
              name: upload.fileName || t("composer.attachments.attachedFile"),
              reason: failureReason(err),
            }),
          }),
        );
      }
    }),
  );
}

export async function attachImages(
  client: Pick<RenDaemonClient, "uploadFile"> | null,
  files: readonly File[],
  { update, isPending }: FileDraftTarget,
  onPreviewed: () => void = () => {},
): Promise<void> {
  const rejections = files.flatMap((file) => describeFileRejection(file) ?? []);
  const accepted = files.filter((file) => !describeFileRejection(file));
  if (rejections.length > 0) {
    update((draft) => addDraftError(draft, rejections.join("; ")));
  }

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
        update((draft) => addDraftError(draft, err instanceof Error ? err.message : String(err)));
        return null;
      }
    }),
  );
  const ready = read.flatMap((entry) => entry ?? []);
  if (ready.length > 0)
    update((draft) =>
      startImages(
        draft,
        ready.map(({ image }) => image),
      ),
    );
  onPreviewed();

  await Promise.all(
    ready.map(async ({ file, image }) => {
      try {
        const upload = { id: image.id, fileName: image.name, mimeType: image.mimeType };
        const attachment = await uploadFile(client, file, upload, isPending);
        if (attachment) update((draft) => settleImage(draft, image.id, { attachment }));
      } catch (err) {
        update((draft) =>
          settleImage(draft, image.id, {
            error: t("composer.attachments.uploadFailed", {
              name: image.name,
              reason: failureReason(err),
            }),
          }),
        );
      }
    }),
  );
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
