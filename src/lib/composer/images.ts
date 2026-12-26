import { t } from "../i18n/runtime";
import type { QueueAttachment } from "./queue";
import type { UserImageRef } from "../timeline/timeline";

export type UploadedFileAttachment = Extract<QueueAttachment, { type: "uploaded_file" }>;

export interface ImageAttachment {
  id: string;
  mimeType: string;
  previewUrl: string;
  name: string;
  size: number;
  uploaded: UploadedFileAttachment | null;
}

export function readImagePreview(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(
        new Error(
          t("composer.attachments.readImageFailed", {
            name: (file as File).name || t("composer.attachments.imageFallbackName"),
          }),
        ),
      );
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.readAsDataURL(file);
  });
}

export function outgoingAttachments(
  images: readonly ImageAttachment[],
  attachments: readonly QueueAttachment[],
): QueueAttachment[] {
  return [...images.flatMap((img) => (img.uploaded ? [img.uploaded] : [])), ...attachments];
}

export function messageSendOptions(
  messageId: string,
  queue: boolean,
  images: readonly ImageAttachment[],
  attachments: readonly QueueAttachment[],
): { messageId: string; activeTurnBehavior?: "queue"; attachments?: QueueAttachment[] } {
  const sent = outgoingAttachments(images, attachments);
  return {
    messageId,
    ...(queue ? { activeTurnBehavior: "queue" as const } : {}),
    ...(sent.length > 0 ? { attachments: sent } : {}),
  };
}

export function imagePreviewRefs(images: readonly ImageAttachment[]): UserImageRef[] | undefined {
  if (images.length === 0) return undefined;
  return images.map((img) => ({
    id: img.uploaded?.id ?? img.id,
    path: img.previewUrl,
    fileName: img.name,
    mimeType: img.mimeType,
  }));
}
