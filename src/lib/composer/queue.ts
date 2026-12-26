import type { RenAgentQueueItem } from "@ren/client";
import { i18n, t } from "../i18n/runtime";
import { isVideoPath } from "../links";
import { resolveImageSrc } from "../media/imageLoad";
import { isLocalVideoUrl } from "../platform/edgeContract";
import { senderThreadKey } from "../daemon/hostRef";
import {
  toThreadMessage,
  userVideoSrc,
  type ThreadMessage,
  type UserImageRef,
} from "../timeline/timeline";

export type QueueAttachment = NonNullable<RenAgentQueueItem["attachments"]>[number];

export type QueueAttachmentKind = "image" | "video" | "file" | "text";

interface QueueAttachmentDisplay {
  kind: QueueAttachmentKind;
  label: string;
  title: string;
  sizeLabel?: string | undefined;
  imageSrc?: string | undefined;
  videoSrc?: string | undefined;
}

export function isImageQueueAttachment(att: QueueAttachment): boolean {
  return (
    att.type === "uploaded_file" &&
    (att.role === "image" || att.mimeType.toLowerCase().startsWith("image/"))
  );
}

export function isVideoQueueAttachment(att: QueueAttachment): boolean {
  return (
    att.type === "uploaded_file" &&
    !isImageQueueAttachment(att) &&
    (att.mimeType.toLowerCase().startsWith("video/") ||
      isVideoPath(att.path) ||
      isVideoPath(att.fileName))
  );
}

export function isForkTranscript(att: QueueAttachment): boolean {
  return att.type === "text" && att.contextKind === "chat_history";
}

export function canRoundTripEdit(item: RenAgentQueueItem): boolean {
  if (item.state !== "queued") return false;
  if (item.sender.kind !== "user") return false;
  if (item.providerSwitch) return false;
  return Boolean(item.text.trim() || item.attachments?.length);
}

export function landsAsUserMessage(item: RenAgentQueueItem): boolean {
  return item.sender.kind === "user";
}

export function queuedThreadMessage(
  item: RenAgentQueueItem,
  hostId: string | null = null,
  primaryHostId: string | null = null,
): ThreadMessage | null {
  const message = readQueuedThreadMessage(item);
  if (!message) return null;
  const { senderServerId: _origin, ...rest } = message;
  return { ...rest, senderId: senderThreadKey(message, hostId, primaryHostId) };
}

function readQueuedThreadMessage({ sender, text }: RenAgentQueueItem): ThreadMessage | undefined {
  if (sender.kind !== "agent_message" && sender.kind !== "agent_notification") return undefined;
  const { agentId: id, title, serverId } = sender;
  return sender.kind === "agent_message"
    ? toThreadMessage({ id, title, serverId }, "message", text)
    : toThreadMessage({ id, title, serverId }, sender.event, sender.body ?? text, sender.canceled);
}

function sameAttachments(a?: readonly QueueAttachment[], b?: readonly QueueAttachment[]): boolean {
  if (a === b) return true;
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  if (listA.length === 0) return true;
  return JSON.stringify(listA) === JSON.stringify(listB);
}

function sameSwitch(
  a: RenAgentQueueItem["providerSwitch"],
  b: RenAgentQueueItem["providerSwitch"],
): boolean {
  return a?.provider === b?.provider && (a?.modeId ?? null) === (b?.modeId ?? null);
}

function senderServer(sender: RenAgentQueueItem["sender"]): string | undefined {
  return "serverId" in sender ? sender.serverId : undefined;
}

export function sameQueue(
  a: readonly RenAgentQueueItem[],
  b: readonly RenAgentQueueItem[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.state !== right.state ||
      left.text !== right.text ||
      left.held !== right.held ||
      left.sender.kind !== right.sender.kind ||
      senderServer(left.sender) !== senderServer(right.sender) ||
      !sameSwitch(left.providerSwitch, right.providerSwitch) ||
      !sameAttachments(left.attachments, right.attachments)
    ) {
      return false;
    }
  }
  return true;
}

export function formatBytes(bytes: number | undefined): string | undefined {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return undefined;
  const tr = i18n();
  if (bytes < 1024) return tr.t("composer.bytes.b", { value: tr.format.number(bytes) });
  if (bytes < 1024 * 1024) {
    return tr.t("composer.bytes.kb", { value: tr.format.number(Math.round(bytes / 1024)) });
  }
  return tr.t("composer.bytes.mb", {
    value: tr.format.number(bytes / (1024 * 1024), {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }),
  });
}

export function describeQueueAttachment(
  att: QueueAttachment,
  remote = false,
): QueueAttachmentDisplay {
  switch (att.type) {
    case "uploaded_file": {
      const label = att.fileName.trim() || t("composer.attachments.attachedFile");
      const isImage = isImageQueueAttachment(att);
      const isVideo = !isImage && isVideoQueueAttachment(att);
      const sizeLabel = (isImage || isVideo) && att.size === 0 ? undefined : formatBytes(att.size);
      const title = sizeLabel
        ? t("composer.attachments.withSize", { label, size: sizeLabel })
        : label;
      if (isImage) {
        const imageSrc = resolveImageSrc(att.path, remote);
        return {
          kind: "image",
          label,
          title,
          ...(imageSrc ? { imageSrc } : {}),
        };
      }
      if (isVideo) {
        const rawSrc = userVideoSrc({ fileName: label, path: att.path, kind: "video" });
        const videoSrc = rawSrc && (!remote || !isLocalVideoUrl(rawSrc)) ? rawSrc : undefined;
        return {
          kind: "video",
          label,
          title,
          sizeLabel,
          ...(videoSrc ? { videoSrc } : {}),
        };
      }
      return {
        kind: "file",
        label,
        title,
        sizeLabel,
      };
    }
    case "text": {
      if (isForkTranscript(att)) {
        const sizeLabel = formatBytes(new TextEncoder().encode(att.text).length);
        return {
          kind: "text",
          label: t("composer.attachments.transcript"),
          title: sizeLabel
            ? t("composer.attachments.transcriptWithSize", { size: sizeLabel })
            : t("composer.attachments.transcript"),
          sizeLabel,
        };
      }
      const label = att.title?.trim() || t("composer.attachments.pastedText");
      return {
        kind: "text",
        label,
        title: label,
      };
    }
    default: {
      const label = t("composer.attachments.attachment");
      return { kind: "file", label, title: label };
    }
  }
}

export function mergeQueueAttachments(
  existing: readonly QueueAttachment[],
  incoming: readonly QueueAttachment[],
): QueueAttachment[] {
  if (incoming.length === 0) return [...existing];
  const seenFileIds = new Set<string>();
  for (const att of existing) {
    if (att.type === "uploaded_file" && att.id) seenFileIds.add(att.id);
  }
  const out = [...existing];
  for (const att of incoming) {
    if (att.type === "uploaded_file" && att.id && seenFileIds.has(att.id)) continue;
    if (att.type === "uploaded_file" && att.id) seenFileIds.add(att.id);
    out.push(att);
  }
  return out;
}

export function buildOptimisticQueueAttachments(
  images?: readonly UserImageRef[],
  attachments?: readonly QueueAttachment[],
): QueueAttachment[] | undefined {
  const fromImages: QueueAttachment[] = (images ?? []).map((img) => ({
    type: "uploaded_file",
    id: img.id,
    fileName: img.fileName || "image.png",
    mimeType: img.mimeType || "image/png",
    size: 0,
    path: img.path,
    role: "image",
  }));
  const merged = mergeQueueAttachments(fromImages, attachments ?? []);
  return merged.length > 0 ? merged : undefined;
}

export function extractUploadedImageRefs(attachments?: readonly QueueAttachment[]): UserImageRef[] {
  if (!attachments || attachments.length === 0) return [];
  const out: UserImageRef[] = [];
  for (const att of attachments) {
    if (att.type === "uploaded_file" && isImageQueueAttachment(att) && att.path) {
      out.push({
        id: att.id || att.path,
        path: att.path,
        fileName: att.fileName,
        mimeType: att.mimeType,
      });
    }
  }
  return out;
}
