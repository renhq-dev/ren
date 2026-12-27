import { batch, createSignal } from "solid-js";
import type { RenAgentQueueItem, RenAgentQueuePromoteResult } from "@ren/client";
import { createByteLru } from "../byteLru";
import { t } from "../i18n/runtime";
import { createFreshKeys } from "../timeline/arrivals";
import {
  buildOptimisticQueueAttachments,
  extractUploadedImageRefs,
  type QueueAttachment,
} from "./queue";
import { parseUserFiles, type TimelineItem, type UserImageRef } from "../timeline/timeline";
import { isMessageEcho } from "../timeline/timelineReconcile";

export const PROMOTE_HANDOFF_DELAY_MS = 45;
export const queueNotFoundError = (): string => t("composer.queue.notFound");

type PromoteReceipt =
  | {
      kind: "result";
      result: RenAgentQueuePromoteResult;
      serverItemState: RenAgentQueueItem["state"] | null;
    }
  | { kind: "error"; message: string };

interface PromoteSettlement {
  accepted: boolean;
  rolledBack: boolean;
  error?: string;
}

interface SendNowEntry {
  readonly key: string;
  readonly threadId: string;
  readonly id: string;
  readonly landsAsUserMessage: boolean;
  phase: "launching" | "mounted" | "landed";
  masked: boolean;
  sawDispatching: boolean;
  wasHeld: boolean;
  accepted: boolean;
}

interface PendingOptimisticMessage {
  id: string;
  item: TimelineItem;
  state: "sending" | "sent";
  startWorking: boolean;
}

interface SendNowHandle {
  settle: (receipt: PromoteReceipt) => PromoteSettlement;
}

export interface OptimisticStore {
  messagesFor(threadId: string | null): PendingOptimisticMessage[];
  queueFor(threadId: string | null): readonly RenAgentQueueItem[];
  sendingNowMaskFor(threadId: string | null): ReadonlySet<string>;
  isStarting(threadId: string | null): boolean;
  startingThreadIds(): ReadonlySet<string>;
  lastSend(): { readonly threadId: string; readonly seq: number } | null;
  startSend(options: {
    id: string;
    threadId: string;
    item: TimelineItem;
    startWorking: boolean;
  }): void;
  startSendNow(options: {
    threadId: string;
    item: RenAgentQueueItem;
    delayMs: number;
    startWorking: boolean;
    landsAsUserMessage?: boolean;
    serverItem?: RenAgentQueueItem | null;
  }): SendNowHandle;
  syncQueueSnapshot(threadId: string, items: readonly RenAgentQueueItem[]): void;
  ackSend(threadId: string, id: string): void;
  rejectSend(threadId: string, id: string): void;
  confirmMessages(threadId: string, ids: readonly string[]): void;
  confirmPromotedItems(threadId: string, items: readonly TimelineItem[]): void;
  recordConfirmedIds(threadId: string, ids: readonly string[]): void;
  confirmedIdsFor(threadId: string | null): ReadonlySet<string>;
  clearStarting(threadId: string): void;
  startQueue(options: {
    id: string;
    threadId: string;
    text: string;
    images?: readonly UserImageRef[] | undefined;
    attachments?: readonly QueueAttachment[] | undefined;
    providerSwitch?: RenAgentQueueItem["providerSwitch"] | undefined;
  }): void;
  imagePreviewsFor(id: string): readonly UserImageRef[] | undefined;
  ackQueue(threadId: string, id: string): void;
  dismissQueue(threadId: string, id: string): void;
  rejectQueue(threadId: string, id: string): void;
  confirmQueueIds(threadId: string, ids: readonly string[]): void;
  takeFreshSend(key: string): boolean;
  matchPromotedLanding<T extends TimelineItem>(
    threadId: string,
    items: readonly T[],
  ): { landed: T | null; replacedKeys: ReadonlySet<string> };
  dispose(): void;
}

const POST_ACK_TTL_MS = 12_000;
const POST_ACK_QUEUE_TTL_MS = 1_500;
const EMPTY_MASK: ReadonlySet<string> = new Set();

const sendNowKey = (threadId: string, id: string) => `sendNow:${threadId}:${id}`;

function readPromoteReceipt(
  id: string,
  receipt: PromoteReceipt,
): { accepted: boolean; error?: string } {
  if (receipt.kind === "error") return { accepted: false, error: receipt.message };
  const { result, serverItemState } = receipt;
  if (result.promoted) {
    const stayedQueued =
      serverItemState === "queued" && result.dispatchedIds?.includes(id) === false;
    return { accepted: !stayedQueued };
  }
  if (result.reason === "already_dispatching") return { accepted: true };
  return { accepted: false, error: queueNotFoundError() };
}

export function optimisticUserItem({
  id,
  text,
  timestamp = new Date().toISOString(),
  images,
  files,
  forkOrigin,
}: {
  id: string;
  text: string;
  timestamp?: string;
  images: TimelineItem["images"];
  files: TimelineItem["files"];
  forkOrigin?: TimelineItem["forkOrigin"];
}): TimelineItem {
  return {
    key: `user:${id}`,
    type: "user_message",
    messageId: id,
    clientMessageId: id,
    timestamp,
    text,
    ...(images?.length ? { images } : {}),
    ...(files ? { files } : {}),
    ...(forkOrigin ? { forkOrigin } : {}),
  };
}

function promotedTimelineItem(
  item: RenAgentQueueItem,
  previews: readonly UserImageRef[] | undefined,
): TimelineItem {
  const uploaded = extractUploadedImageRefs(item.attachments);
  const images =
    uploaded.length > 0
      ? uploaded.map((image) => previews?.find((local) => local.id === image.id) ?? image)
      : previews && [...previews];
  return optimisticUserItem({
    id: item.id,
    text: item.text,
    images,
    files: parseUserFiles(item.attachments),
  });
}

export function createOptimisticStore(): OptimisticStore {
  const [messagesByThread, setMessagesByThread] = createSignal<
    Partial<Record<string, PendingOptimisticMessage[]>>
  >({});
  const [queueByThread, setQueueByThread] = createSignal<
    Partial<Record<string, RenAgentQueueItem[]>>
  >({});
  const [lastSend, setLastSend] = createSignal<{
    readonly threadId: string;
    readonly seq: number;
  } | null>(null);
  const [sendingNowMaskByThread, setSendingNowMaskByThread] = createSignal<
    Partial<Record<string, ReadonlySet<string>>>
  >({});
  const [confirmedByThread, setConfirmedByThread] = createSignal<
    Partial<Record<string, ReadonlySet<string>>>
  >({});

  const sendNowEntries = new Map<string, SendNowEntry>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const MAX_SENT_IMAGES = 40;
  const sentImagesById = createByteLru<readonly UserImageRef[]>({ maxEntries: MAX_SENT_IMAGES });
  const ackedQueueIds = new Set<string>();
  const observedQueueIds = new Set<string>();
  const MAX_OBSERVED_QUEUE_IDS = 200;
  const freshSends = createFreshKeys();

  const rememberImages = (id: string, images?: readonly UserImageRef[]) => {
    if (!images || images.length === 0) return;
    sentImagesById.set(id, images);
  };

  const clearTimer = (key: string) => {
    const id = timers.get(key);
    if (id !== undefined) {
      clearTimeout(id);
      timers.delete(key);
    }
  };

  const scheduleCleanup = (key: string, delayMs: number, fn: () => void) => {
    clearTimer(key);
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        fn();
      }, delayMs),
    );
  };

  const removeMessages = (threadId: string, ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    for (const id of ids) clearTimer(`msg:${threadId}:${id}`);
    setMessagesByThread((prev) => {
      const list = prev[threadId];
      if (!list || list.length === 0) return prev;
      const filtered = list.filter((m) => !ids.has(m.id));
      if (filtered.length === list.length) return prev;
      const next = { ...prev };
      if (filtered.length === 0) delete next[threadId];
      else next[threadId] = filtered;
      return next;
    });
  };

  const removeQueueIds = (threadId: string, ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    for (const id of ids) {
      clearTimer(`queue:${threadId}:${id}`);
      ackedQueueIds.delete(id);
    }
    setQueueByThread((prev) => {
      const list = prev[threadId];
      if (!list || list.length === 0) return prev;
      const filtered = list.filter((q) => !ids.has(q.id));
      if (filtered.length === list.length) return prev;
      const next = { ...prev };
      if (filtered.length === 0) delete next[threadId];
      else next[threadId] = filtered;
      return next;
    });
  };

  const startSend = (
    { id, threadId, item, startWorking }: Parameters<OptimisticStore["startSend"]>[0],
    draftThreadLinks = true,
  ) => {
    freshSends.add(item.key);
    rememberImages(id, item.images);
    const entry: PendingOptimisticMessage = {
      id,
      item: draftThreadLinks ? { ...item, draftThreadLinks } : item,
      state: "sending",
      startWorking,
    };
    setMessagesByThread((prev) => ({
      ...prev,
      [threadId]: [...(prev[threadId] ?? []), entry],
    }));
    setLastSend((prev) => ({ threadId, seq: (prev?.seq ?? 0) + 1 }));
  };

  const ackSend = (
    threadId: string,
    id: string,
    expire = () => removeMessages(threadId, new Set([id])),
  ) => {
    setMessagesByThread((prev) => {
      const list = prev[threadId];
      if (!list?.some((m) => m.id === id && m.state !== "sent")) return prev;
      return { ...prev, [threadId]: list.map((m) => (m.id === id ? { ...m, state: "sent" } : m)) };
    });
    scheduleCleanup(`msg:${threadId}:${id}`, POST_ACK_TTL_MS, expire);
  };

  const setMasked = (entry: SendNowEntry, masked: boolean) => {
    if (entry.masked === masked) return;
    entry.masked = masked;
    setSendingNowMaskByThread((prev) => {
      const ids = new Set(prev[entry.threadId]);
      if (masked) ids.add(entry.id);
      else ids.delete(entry.id);
      return { ...prev, [entry.threadId]: ids };
    });
  };

  const forgetIfDone = (entry: SendNowEntry) => {
    if (entry.phase === "landed" && entry.accepted && !entry.masked)
      sendNowEntries.delete(entry.key);
  };

  const landSendNow = (entry: SendNowEntry) => {
    clearTimer(entry.key);
    if (entry.phase === "mounted") removeMessages(entry.threadId, new Set([entry.id]));
    entry.phase = "landed";
    forgetIfDone(entry);
  };

  const dropSendNow = (entry: SendNowEntry) => {
    landSendNow(entry);
    setMasked(entry, false);
    sendNowEntries.delete(entry.key);
  };

  const landEchoes = <T extends TimelineItem>(
    threadId: string,
    items: readonly T[],
  ): { landed: T | null; replacedKeys: Set<string> } => {
    let landed: T | null = null;
    const replacedKeys = new Set<string>();
    batch(() => {
      for (const entry of sendNowEntries.values()) {
        if (entry.threadId !== threadId || !entry.landsAsUserMessage || entry.phase === "landed")
          continue;
        const echo = items.find((item) => isMessageEcho(item, entry.id));
        if (!echo) continue;
        if (entry.phase === "launching") landed = echo;
        else replacedKeys.add(echo.key);
        landSendNow(entry);
      }
    });
    return { landed, replacedKeys };
  };

  const recordConfirmedIds = (threadId: string, ids: readonly string[]) => {
    if (ids.length === 0) return;
    batch(() => {
      setConfirmedByThread((prev) => {
        const existing = prev[threadId];
        let hasNew = false;
        for (const id of ids) {
          if (!existing?.has(id)) {
            hasNew = true;
            break;
          }
        }
        if (!hasNew) return prev;
        const next = new Set(existing);
        for (const id of ids) next.add(id);
        return { ...prev, [threadId]: next };
      });
      removeQueueIds(threadId, new Set(ids));
    });
  };

  return {
    messagesFor(threadId) {
      if (!threadId) return [];
      return messagesByThread()[threadId] ?? [];
    },
    queueFor(threadId) {
      if (!threadId) return [];
      return queueByThread()[threadId] ?? [];
    },
    sendingNowMaskFor(threadId) {
      if (!threadId) return EMPTY_MASK;
      return sendingNowMaskByThread()[threadId] ?? EMPTY_MASK;
    },
    isStarting(threadId) {
      if (!threadId) return false;
      return (messagesByThread()[threadId] ?? []).some((m) => m.startWorking);
    },
    startingThreadIds() {
      return new Set(
        Object.entries(messagesByThread())
          .filter(([, list]) => Boolean(list?.some((m) => m.startWorking)))
          .map(([threadId]) => threadId),
      );
    },
    lastSend,
    startSend,
    startSendNow({ threadId, item, delayMs, startWorking, landsAsUserMessage = true, serverItem }) {
      const { id } = item;
      const queued = serverItem ?? item;
      const previews = sentImagesById.get(id);
      const entry: SendNowEntry = {
        key: sendNowKey(threadId, id),
        threadId,
        id,
        landsAsUserMessage,
        phase: "launching",
        masked: false,
        sawDispatching: queued.state === "dispatching",
        wasHeld: queued.held,
        accepted: false,
      };
      const ackBubble = () => ackSend(threadId, id, () => landSendNow(entry));
      const mountBubble = () =>
        batch(() => {
          entry.phase = "mounted";
          startSend(
            { id, threadId, item: promotedTimelineItem(item, previews), startWorking },
            !serverItem,
          );
          if (entry.accepted) ackBubble();
        });
      batch(() => {
        const previous = sendNowEntries.get(entry.key);
        if (previous) dropSendNow(previous);
        sendNowEntries.set(entry.key, entry);
        setMasked(entry, true);
        if (!landsAsUserMessage) return;
        if (delayMs > 0) scheduleCleanup(entry.key, delayMs, mountBubble);
        else mountBubble();
      });

      return {
        settle(receipt) {
          if (sendNowEntries.get(entry.key) !== entry)
            return { accepted: false, rolledBack: false };
          const { accepted, error } = readPromoteReceipt(id, receipt);
          if (!accepted) {
            if (entry.phase === "landed") {
              entry.accepted = true;
              forgetIfDone(entry);
              return { accepted: false, rolledBack: false };
            }
            batch(() => dropSendNow(entry));
            return { accepted: false, rolledBack: true, ...(error ? { error } : {}) };
          }
          entry.accepted = true;
          if (entry.phase === "mounted") ackBubble();
          else forgetIfDone(entry);
          return { accepted, rolledBack: false };
        },
      };
    },
    syncQueueSnapshot(threadId, items) {
      batch(() => {
        for (const entry of sendNowEntries.values()) {
          if (entry.threadId !== threadId || !entry.masked) continue;
          const row = items.find((it) => it.id === entry.id);
          if (!row) {
            setMasked(entry, false);
            if (!entry.landsAsUserMessage) entry.phase = "landed";
            forgetIfDone(entry);
          } else if (row.state === "dispatching") {
            entry.sawDispatching = true;
            entry.wasHeld = false;
          } else if (entry.sawDispatching || (row.held && !entry.wasHeld)) {
            dropSendNow(entry);
          }
        }
      });
    },
    ackSend: (threadId, id) => ackSend(threadId, id),
    rejectSend(threadId, id) {
      sentImagesById.delete(id);
      removeMessages(threadId, new Set([id]));
    },
    confirmMessages(threadId, ids) {
      if (ids.length === 0) return;
      batch(() => {
        for (const id of ids) {
          const entry = sendNowEntries.get(sendNowKey(threadId, id));
          if (entry?.phase === "mounted") landSendNow(entry);
        }
        removeMessages(threadId, new Set(ids));
      });
    },
    confirmPromotedItems: (threadId, items) => void landEchoes(threadId, items),
    recordConfirmedIds,
    confirmedIdsFor(threadId) {
      if (!threadId) return EMPTY_MASK;
      return confirmedByThread()[threadId] ?? EMPTY_MASK;
    },
    clearStarting(threadId) {
      setMessagesByThread((prev) => {
        const list = prev[threadId];
        if (!list?.some((m) => m.startWorking)) return prev;
        return {
          ...prev,
          [threadId]: list.map((m) => (m.startWorking ? { ...m, startWorking: false } : m)),
        };
      });
    },
    startQueue({ id, threadId, text, images, attachments, providerSwitch }) {
      const allPreviewImages = [...(images ?? []), ...extractUploadedImageRefs(attachments)];
      rememberImages(id, allPreviewImages);
      if (confirmedByThread()[threadId]?.has(id)) return;
      const optimisticAttachments = buildOptimisticQueueAttachments(images, attachments);
      const item: RenAgentQueueItem = {
        id,
        seq: Number.MAX_SAFE_INTEGER,
        enqueuedAt: new Date().toISOString(),
        text,
        ...(optimisticAttachments ? { attachments: optimisticAttachments } : {}),
        sender: { kind: "user" },
        held: false,
        state: "queued",
        ...(providerSwitch ? { providerSwitch } : {}),
      };
      setQueueByThread((prev) => ({
        ...prev,
        [threadId]: [...(prev[threadId] ?? []), item],
      }));
    },
    imagePreviewsFor: (id) => sentImagesById.get(id),
    ackQueue(threadId, id) {
      if (observedQueueIds.has(id) || confirmedByThread()[threadId]?.has(id)) {
        removeQueueIds(threadId, new Set([id]));
        return;
      }
      ackedQueueIds.add(id);
      const row = queueByThread()[threadId]?.find((q) => q.id === id);
      if (row?.providerSwitch) return;
      scheduleCleanup(`queue:${threadId}:${id}`, POST_ACK_QUEUE_TTL_MS, () => {
        removeQueueIds(threadId, new Set([id]));
      });
    },
    dismissQueue(threadId, id) {
      removeQueueIds(threadId, new Set([id]));
    },
    rejectQueue(threadId, id) {
      sentImagesById.delete(id);
      removeQueueIds(threadId, new Set([id]));
    },
    confirmQueueIds(threadId, ids) {
      recordConfirmedIds(threadId, ids);
      for (const id of ids) {
        observedQueueIds.delete(id);
        observedQueueIds.add(id);
      }
      for (const id of observedQueueIds) {
        if (observedQueueIds.size <= MAX_OBSERVED_QUEUE_IDS) break;
        observedQueueIds.delete(id);
      }
      const acked = (queueByThread()[threadId] ?? [])
        .map((q) => q.id)
        .filter((id) => ackedQueueIds.has(id));
      removeQueueIds(threadId, new Set([...ids, ...acked]));
    },
    takeFreshSend: (key) => freshSends.take(key),
    matchPromotedLanding: landEchoes,
    dispose() {
      for (const timerId of timers.values()) {
        clearTimeout(timerId);
      }
      timers.clear();
      sendNowEntries.clear();
      setSendingNowMaskByThread({});
      setConfirmedByThread({});
      sentImagesById.clear();
    },
  };
}
