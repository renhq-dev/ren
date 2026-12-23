import type { AgentAttachment, UploadedImage } from "@ren/protocol/messages";

export type SentAttachment = AgentAttachment;

function isUploadedImage(
  attachment: SentAttachment,
): attachment is Extract<AgentAttachment, { type: "uploaded_file" }> & { role: "image" } {
  return attachment.type === "uploaded_file" && attachment.role === "image";
}

export function withStoredImages(
  attachments: readonly AgentAttachment[],
  storedImages: readonly UploadedImage[],
): SentAttachment[] {
  const stored = storedImages.values();
  return attachments.map((attachment) =>
    isUploadedImage(attachment) ? { ...attachment, ...stored.next().value } : attachment,
  );
}

export function uploadedImagesIn(attachments: readonly SentAttachment[] = []): SentAttachment[] {
  return attachments.filter(isUploadedImage);
}

export function attachmentFields(attachments: readonly SentAttachment[] | null | undefined): {
  images?: UploadedImage[];
  attachments?: AgentAttachment[];
} {
  if (!attachments?.length) return {};
  const images = attachments
    .filter(isUploadedImage)
    .map(({ id, fileName, mimeType, size, path }) => ({ id, fileName, mimeType, size, path }));
  return { attachments: [...attachments], ...(images.length > 0 ? { images } : {}) };
}
