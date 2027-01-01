import { createSignal, getOwner } from "solid-js";
import type { RenAgent, RenAgentQueueItem, RenAgentQueuePromoteResult } from "@ren/client";
import { isTurnActive } from "../daemon/threads";
import { createByteLru } from "../byteLru";
import { t } from "../i18n/runtime";
import { createFreshKeys } from "../timeline/arrivals";
import {
  buildOptimisticQueueAttachments,
  extractUploadedImageRefs,
  landsAsUserMessage,
  type QueueAttachment,
} from "./queue";
import {
  parseUserFiles,
  type TimelineItem,
  type UserItem,
  type UserImageRef,
} from "../timeline/timeline";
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

type PromoteSettlement =
  | { kind: "accepted" }
  | { kind: "ignored" }
  | { kind: "rolledBack"; error?: string };

interface SendNowEntry {
  readonly key: string;
  readonly threadId: string;
  readonly id: string;
  phase: "notice" | "launching" | "mounted" | "landed";
  queue: "held" | "queued" | "dispatching" | null;
  settled: boolean;
}

interface PendingOptimisticMessage {
  id: string;
  item: UserItem;
  state: "sending" | "sent";
  startWorking: boolean;
}

type StartSendOptions = Omit<PendingOptimisticMessage, "state"> & { threadId: string };

interface StartSendNowOptions {
  threadId: string;
  item: RenAgentQueueItem;
  delayMs: number;
  startWorking: boolean;
}

interface StartQueueOptions {
  id: string;
  threadId: string;
  text: string;
  images?: readonly UserImageRef[] | undefined;
  attachments?: readonly QueueAttachment[] | undefined;
  providerSwitch?: RenAgentQueueItem["providerSwitch"] | undefined;
}

interface SendNowHandle {
  settle: (receipt: PromoteReceipt) => PromoteSettlement;
}

export type OptimisticStore = ReturnType<typeof createOptimisticStore>;

const POST_ACK_TTL_MS = 12_000;
const POST_ACK_QUEUE_TTL_MS = 1_500;
export const EMPTY_QUEUE: readonly RenAgentQueueItem[] = [];
const EMPTY_MASK: ReadonlySet<string> = new Set();

const sendNowKey = (threadId: string, id: string) => `sendNow:${threadId}:${id}`;

function readPromoteReceipt(id: string, receipt: PromoteReceipt): PromoteSettlement {
  if (receipt.kind === "error") return { kind: "rolledBack", error: receipt.message };
  const { result, serverItemState } = receipt;
  if (!result.promoted && result.reason !== "already_dispatching")
    return { kind: "rolledBack", error: queueNotFoundError() };
  if (
    result.promoted &&
    serverItemState === "queued" &&
    result.dispatchedIds?.includes(id) === false
  )
    return { kind: "rolledBack" };
  return { kind: "accepted" };
}

function rememberRecent(seen: Set<string>, ids: readonly string[], limit: number) {
  for (const id of ids) {
    seen.delete(id);
    seen.add(id);
  }
  for (const id of seen) {
    if (seen.size <= limit) break;
    seen.delete(id);
  }
}

type ThreadRows<T> = Partial<Record<string, T[]>>;

function filterRows<T>(
  prev: ThreadRows<T>,
  threadId: string,
  keep: (row: T) => boolean,
): ThreadRows<T> {
  const list = prev[threadId];
  if (!list?.length) return prev;
  const rows = list.filter(keep);
  if (rows.length === list.length) return prev;
  const next = { ...prev };
  if (rows.length) next[threadId] = rows;
  else delete next[threadId];
  return next;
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
  images: UserItem["images"];
  files: UserItem["files"];
  forkOrigin?: UserItem["forkOrigin"];
}): UserItem {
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
): UserItem {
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

type PendingMessages = ThreadRows<PendingOptimisticMessage>;

function clearStarting(prev: PendingMessages, threadId: string): PendingMessages {
  const list = prev[threadId];
  if (!list?.some((m) => m.startWorking)) return prev;
  return {
    ...prev,
    [threadId]: list.map((m) => (m.startWorking ? { ...m, startWorking: false } : m)),
  };
}

export function createOptimisticStore(threads?: () => readonly RenAgent[]) {
  const [messagesByThread, setMessagesByThread] = createSignal((prev: PendingMessages = {}) => {
    const listed = threads?.();
    if (!listed || !Object.keys(prev).length) return prev;
    let next = prev;
    for (const thread of listed) {
      if (isTurnActive(thread.status)) next = clearStarting(next, thread.id);
    }
    return next;
  });
  const [queueByThread, setQueueByThread] = createSignal<ThreadRows<RenAgentQueueItem>>({});
  const [lastSend, setLastSend] = createSignal<{
    readonly threadId: string;
    readonly seq: number;
  } | null>(null);
  const [sendingNowMaskByThread, setSendingNowMaskByThread] = createSignal<
    Partial<Record<string, ReadonlySet<string>>>
  >({});
  const confirmedByThread = createByteLru<ReadonlySet<string>>({ maxEntries: 32 });
  const [confirmedRevision, setConfirmedRevision] = createSignal(0);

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
    clearTimeout(timers.get(key));
    timers.delete(key);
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
    setMessagesByThread((prev) => filterRows(prev, threadId, (row) => !ids.has(row.id)));
  };

  const removeQueueIds = (threadId: string, ids: ReadonlySet<string>, includeAcked = false) => {
    for (const id of ids) {
      clearTimer(`queue:${threadId}:${id}`);
      ackedQueueIds.delete(id);
    }
    setQueueByThread((prev) =>
      filterRows(prev, threadId, ({ id }) => {
        if (includeAcked && ackedQueueIds.delete(id)) {
          clearTimer(`queue:${threadId}:${id}`);
          return false;
        }
        return !ids.has(id);
      }),
    );
  };

  const mountSend = ({ id, threadId, item, startWorking }: StartSendOptions) => {
    freshSends.add(item.key);
    rememberImages(id, item.images);
    const entry: PendingOptimisticMessage = {
      id,
      item,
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

  const setQueueState = (entry: SendNowEntry, queue: SendNowEntry["queue"]) => {
    const masked = queue !== null;
    const wasMasked = entry.queue !== null;
    entry.queue = queue;
    if (masked === wasMasked) return;
    setSendingNowMaskByThread((prev) => {
      const ids = new Set(prev[entry.threadId]);
      if (masked) ids.add(entry.id);
      else ids.delete(entry.id);
      const next = { ...prev };
      if (ids.size) next[entry.threadId] = ids;
      else delete next[entry.threadId];
      return next;
    });
  };

  const forgetIfDone = (entry: SendNowEntry) => {
    if (entry.phase === "landed" && entry.settled && !entry.queue) sendNowEntries.delete(entry.key);
  };

  const landSendNow = (entry: SendNowEntry) => {
    clearTimer(entry.key);
    if (entry.phase === "mounted") removeMessages(entry.threadId, new Set([entry.id]));
    entry.phase = "landed";
    forgetIfDone(entry);
  };

  const dropSendNow = (entry: SendNowEntry) => {
    landSendNow(entry);
    setQueueState(entry, null);
    sendNowEntries.delete(entry.key);
  };

  const landEchoes = <T extends TimelineItem>(
    threadId: string,
    items: readonly T[],
  ): { landed: T | null; replacedKeys: ReadonlySet<string> } => {
    let landed: T | null = null;
    const replacedKeys = new Set<string>();
    for (const entry of sendNowEntries.values()) {
      if (entry.threadId !== threadId || entry.phase === "notice" || entry.phase === "landed")
        continue;
      const echo = items.find((item) => isMessageEcho(item, entry.id));
      if (!echo) continue;
      if (entry.phase === "launching") landed = echo;
      else replacedKeys.add(echo.key);
      landSendNow(entry);
    }
    return { landed, replacedKeys };
  };

  const recordConfirmedIds = (threadId: string, ids: readonly string[], fromQueue = false) => {
    if (!ids.length && !fromQueue) return;
    const existing = ids.length ? confirmedByThread.get(threadId) : undefined;
    const recent = ids.slice(-MAX_OBSERVED_QUEUE_IDS);
    if (recent.some((id) => !existing?.has(id))) {
      const next = new Set(existing);
      rememberRecent(next, recent, 2 * MAX_OBSERVED_QUEUE_IDS);
      confirmedByThread.set(threadId, next);
      setConfirmedRevision((n) => n + 1);
    }
    if (fromQueue) rememberRecent(observedQueueIds, ids, MAX_OBSERVED_QUEUE_IDS);
    removeQueueIds(threadId, new Set(ids), fromQueue);
  };

  return {
    messagesFor(threadId: string | null) {
      if (!threadId) return [];
      return messagesByThread()[threadId] ?? [];
    },
    queueFor(threadId: string | null): readonly RenAgentQueueItem[] {
      if (!threadId) return EMPTY_QUEUE;
      return queueByThread()[threadId] ?? EMPTY_QUEUE;
    },
    sendingNowMaskFor(threadId: string | null): ReadonlySet<string> {
      if (!threadId) return EMPTY_MASK;
      return sendingNowMaskByThread()[threadId] ?? EMPTY_MASK;
    },
    isStarting(threadId: string | null) {
      if (!threadId) return false;
      return (messagesByThread()[threadId] ?? []).some((m) => m.startWorking);
    },
    startingThreadIds(): ReadonlySet<string> {
      return new Set(
        Object.entries(messagesByThread())
          .filter(([, list]) => Boolean(list?.some((m) => m.startWorking)))
          .map(([threadId]) => threadId),
      );
    },
    lastSend,
    startSend: ({ item, ...options }: StartSendOptions) =>
      mountSend({ ...options, item: { ...item, draftThreadLinks: true } }),
    startSendNow({ threadId, item, delayMs, startWorking }: StartSendNowOptions): SendNowHandle {
      const { id } = item;
      const previews = sentImagesById.get(id);
      const entry: SendNowEntry = {
        key: sendNowKey(threadId, id),
        threadId,
        id,
        phase: landsAsUserMessage(item) ? "launching" : "notice",
        queue: null,
        settled: false,
      };
      const ackBubble = () => ackSend(threadId, id, () => landSendNow(entry));
      const mountBubble = () => {
        entry.phase = "mounted";
        mountSend({ id, threadId, item: promotedTimelineItem(item, previews), startWorking });
        if (entry.settled) ackBubble();
      };
      const previous = sendNowEntries.get(entry.key);
      if (previous) dropSendNow(previous);
      sendNowEntries.set(entry.key, entry);
      setQueueState(
        entry,
        item.state === "dispatching" ? "dispatching" : item.held ? "held" : "queued",
      );
      if (entry.phase === "launching") {
        if (delayMs > 0) scheduleCleanup(entry.key, delayMs, mountBubble);
        else mountBubble();
      }

      return {
        settle(receipt) {
          if (sendNowEntries.get(entry.key) !== entry) return { kind: "ignored" };
          const outcome = readPromoteReceipt(id, receipt);
          if (outcome.kind === "rolledBack" && entry.phase !== "landed") {
            dropSendNow(entry);
            return outcome;
          }
          entry.settled = true;
          if (entry.phase === "mounted") ackBubble();
          else forgetIfDone(entry);
          return outcome.kind === "accepted" ? outcome : { kind: "ignored" };
        },
      };
    },
    syncQueueSnapshot(threadId: string, items: readonly RenAgentQueueItem[]): ReadonlySet<string> {
      const masked = new Set<string>();
      for (const entry of sendNowEntries.values()) {
        if (entry.threadId !== threadId || !entry.queue) continue;
        const row = items.find((it) => it.id === entry.id);
        if (!row) {
          setQueueState(entry, null);
          if (entry.phase === "notice") entry.phase = "landed";
          forgetIfDone(entry);
          continue;
        }
        if (row.state === "dispatching") entry.queue = "dispatching";
        else if (entry.queue === "dispatching" || (row.held && entry.queue !== "held")) {
          dropSendNow(entry);
          continue;
        }
        masked.add(entry.id);
      }
      return masked.size > 0 ? masked : EMPTY_MASK;
    },
    ackSend: (threadId: string, id: string) => ackSend(threadId, id),
    rejectSend(threadId: string, id: string) {
      sentImagesById.delete(id);
      removeMessages(threadId, new Set([id]));
    },
    confirmMessages(threadId: string, ids: readonly string[]) {
      if (ids.length === 0) return;
      for (const id of ids) {
        const entry = sendNowEntries.get(sendNowKey(threadId, id));
        if (entry?.phase === "mounted") landSendNow(entry);
      }
      removeMessages(threadId, new Set(ids));
    },
    confirmPromotedItems: (threadId: string, items: readonly TimelineItem[]): void =>
      void landEchoes(threadId, items),
    recordConfirmedIds,
    confirmedIdsFor(threadId: string | null): ReadonlySet<string> {
      if (!threadId) return EMPTY_MASK;
      confirmedRevision();
      return confirmedByThread.peek(threadId) ?? EMPTY_MASK;
    },
    clearStarting(threadId: string) {
      setMessagesByThread((prev) => clearStarting(prev, threadId));
    },
    startQueue({ id, threadId, text, images, attachments, providerSwitch }: StartQueueOptions) {
      const allPreviewImages = [...(images ?? []), ...extractUploadedImageRefs(attachments)];
      rememberImages(id, allPreviewImages);
      if (confirmedByThread.peek(threadId)?.has(id)) return;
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
    imagePreviewsFor: (id: string) => sentImagesById.get(id),
    ackQueue({
      threadId,
      id,
      providerSwitch,
    }: Pick<StartQueueOptions, "threadId" | "id" | "providerSwitch">) {
      if (observedQueueIds.has(id) || confirmedByThread.peek(threadId)?.has(id)) {
        removeQueueIds(threadId, new Set([id]));
        return;
      }
      ackedQueueIds.add(id);
      if (providerSwitch) return;
      scheduleCleanup(`queue:${threadId}:${id}`, POST_ACK_QUEUE_TTL_MS, () => {
        removeQueueIds(threadId, new Set([id]));
      });
    },
    dismissQueue(threadId: string, id: string) {
      removeQueueIds(threadId, new Set([id]));
    },
    rejectQueue(threadId: string, id: string) {
      sentImagesById.delete(id);
      removeQueueIds(threadId, new Set([id]));
    },
    confirmQueueIds: (threadId: string, ids: readonly string[]) =>
      recordConfirmedIds(threadId, ids, true),
    takeFreshSend: (key: string) => freshSends.take(key),
    matchPromotedLanding: landEchoes,
    dispose() {
      for (const timerId of timers.values()) {
        clearTimeout(timerId);
      }
      timers.clear();
      sendNowEntries.clear();
      ackedQueueIds.clear();
      observedQueueIds.clear();
      confirmedByThread.clear();
      sentImagesById.clear();
      if (!getOwner()) {
        setSendingNowMaskByThread({});
        setConfirmedRevision((n) => n + 1);
      }
    },
  };
}
