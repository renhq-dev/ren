import { createKeyedSignal } from "../interaction/reactive";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import { hostIdFromKey, rawIdFromKey } from "../daemon/hostRef";
import type { ThreadLinkOrigin } from "../daemon/threadLinks";
import { readStoredItem, writeStoredItem } from "../platform/browserStorage";
import { onVisibilityChange } from "../platform/wake";
import { isInsideSurrogatePair, isRecord, isSafeRecordKey } from "@ren/protocol/ren/records";
import {
  attachFiles,
  attachImages,
  isUploadPending,
  partitionFiles,
  readyFiles,
  removeAttachment,
  removeImage,
  type FileAttachmentEntry,
  type FileDraft,
  type FileDraftTarget,
  type ReadyFiles,
} from "./fileAttachments";
import {
  hasPotentialWireMention,
  hydrateDraftFromWireText,
  serializeMentionsForWire,
  type DraftMentionBinding,
} from "./mentionWire";
import type { RoutedRenDaemonClient } from "../daemon/daemon";
import { mergeQueueAttachments, type QueueAttachment } from "./queue";

const DRAFTS_STORAGE_KEY = "ren.drafts.v1";
const DRAFT_PERSIST_DEBOUNCE_MS = 250;
const MAX_STORED_DRAFTS = 50;
const MAX_DRAFT_CHARS = 32_768;

function sliceUtf16Safe(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const end = isInsideSurrogatePair(text, maxLength) ? maxLength - 1 : maxLength;
  return text.slice(0, end);
}

function normalizeMentions(
  text: string,
  bindings: readonly DraftMentionBinding[],
): DraftMentionBinding[] {
  if (bindings.length === 0 || text.length === 0) return [];
  const valid = bindings
    .filter(
      (b) =>
        Number.isInteger(b.start) &&
        Number.isInteger(b.end) &&
        b.label.length > 0 &&
        b.start >= 0 &&
        b.start < b.end &&
        b.end <= text.length &&
        b.end - b.start === b.label.length + 1 &&
        !isInsideSurrogatePair(text, b.start) &&
        !isInsideSurrogatePair(text, b.end) &&
        text.slice(b.start, b.end) === `@${b.label}`,
    )
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out: DraftMentionBinding[] = [];
  let prevEnd = 0;
  for (const b of valid) {
    if (b.start < prevEnd) continue;
    out.push(b);
    prevEnd = b.end;
  }
  return out;
}

export interface DraftContent {
  text: string;
  mentions: DraftMentionBinding[];
}

function normalizeDraftHost<T extends DraftContent>(draft: T, primary: string): T {
  const isPrimary = (binding: DraftMentionBinding) => hostIdFromKey(binding.threadId) === primary;
  if (!draft.mentions.some(isPrimary)) return draft;
  return {
    ...draft,
    mentions: draft.mentions.map((binding) =>
      isPrimary(binding) ? { ...binding, threadId: rawIdFromKey(binding.threadId) } : binding,
    ),
  };
}

interface FailedSendSnapshot extends DraftContent, ReadyFiles {
  messageId?: string;
}

interface RejectedSendReceipt {
  messageId: string;
  restoredIntoDraft: boolean;
}

export interface ThreadDraft extends FileDraft, DraftContent {
  failedSends: readonly FailedSendSnapshot[];
  rejectedSend: RejectedSendReceipt | null;
}

export const NEW_THREAD = Symbol("new-thread");
type DraftKey = string | typeof NEW_THREAD;
type DraftMap = Record<string, ThreadDraft> & { [NEW_THREAD]?: ThreadDraft };

export const EMPTY_DRAFT: ThreadDraft = {
  text: "",
  mentions: [],
  images: [],
  attachments: [],
  error: null,
  failedSends: [],
  rejectedSend: null,
};

function shiftMentions(
  bindings: readonly DraftMentionBinding[],
  offset: number,
): DraftMentionBinding[] {
  if (offset === 0 || bindings.length === 0) return [...bindings];
  return bindings.map((b) => ({ ...b, start: b.start + offset, end: b.end + offset }));
}

export function trimWithMentions(
  text: string,
  bindings: readonly DraftMentionBinding[],
): DraftContent {
  const leading = text.length - text.trimStart().length;
  const trimmed = text.trim();
  if (!trimmed) return { text: "", mentions: [] };
  const shifted = bindings.map((b) => ({ ...b, start: b.start - leading, end: b.end - leading }));
  return { text: trimmed, mentions: normalizeMentions(trimmed, shifted) };
}

export function joinDrafts(
  first: { text: string; mentions: readonly DraftMentionBinding[] },
  second: { text: string; mentions: readonly DraftMentionBinding[] },
  separator = "\n",
): DraftContent {
  const hasFirst = first.text.trim().length > 0;
  const hasSecond = second.text.trim().length > 0;
  if (hasFirst && hasSecond) {
    const a = trimWithMentions(first.text, first.mentions);
    const b = trimWithMentions(second.text, second.mentions);
    return {
      text: `${a.text}${separator}${b.text}`,
      mentions: [...a.mentions, ...shiftMentions(b.mentions, a.text.length + separator.length)],
    };
  }
  if (hasFirst)
    return { text: first.text, mentions: normalizeMentions(first.text, first.mentions) };
  if (hasSecond)
    return { text: second.text, mentions: normalizeMentions(second.text, second.mentions) };
  return { text: first.text || second.text, mentions: [] };
}

export function restoreFailedSend(cur: ThreadDraft): ThreadDraft {
  const [first, ...rest] = cur.failedSends;
  if (!first) return cur;
  let merged: DraftContent = first;
  let attachments: FileAttachmentEntry[] = first.attachments;
  const images = [...first.images];
  for (const next of [...rest, cur]) {
    merged = joinDrafts(merged, next);
    images.push(...next.images);
    attachments = mergeQueueAttachments(attachments, next.attachments);
  }
  return { ...EMPTY_DRAFT, ...merged, images, attachments };
}

export function restoreRejectedSend(
  cur: ThreadDraft,
  sent: FailedSendSnapshot,
  error: string,
): ThreadDraft {
  const restoredIntoDraft = !cur.text.trim() && !cur.images.length && !cur.attachments.length;
  const rejectedSend = sent.messageId ? { messageId: sent.messageId, restoredIntoDraft } : null;
  if (!restoredIntoDraft) {
    return { ...cur, error, rejectedSend, failedSends: [...cur.failedSends, sent] };
  }
  return {
    ...cur,
    text: sent.text,
    mentions: normalizeMentions(sent.text, sent.mentions),
    images: sent.images,
    attachments: sent.attachments,
    error,
    rejectedSend,
  };
}

export function reconcileConfirmedSend(
  cur: ThreadDraft,
  confirmedIds: ReadonlySet<string>,
): ThreadDraft {
  const failedSends = cur.failedSends.filter(
    (entry) => !entry.messageId || !confirmedIds.has(entry.messageId),
  );
  if (cur.rejectedSend && confirmedIds.has(cur.rejectedSend.messageId)) {
    const draft = cur.rejectedSend.restoredIntoDraft ? EMPTY_DRAFT : cur;
    return { ...draft, failedSends, error: null, rejectedSend: null };
  }
  return failedSends.length === cur.failedSends.length ? cur : { ...cur, failedSends };
}

export interface SentMessage {
  text: string;
  attachments?: readonly QueueAttachment[] | undefined;
}

export function mergeSentMessage(
  cur: ThreadDraft,
  message: SentMessage,
  threads: readonly Pick<RenAgent, "id">[],
  origin?: ThreadLinkOrigin,
): { draft: ThreadDraft; selectFrom: number | null } {
  const hydrated = hydrateDraftFromWireText(message.text.trim(), threads, origin);
  const incoming = hydrated.text.trim();
  const merged = joinDrafts(cur, { text: hydrated.text, mentions: hydrated.bindings }, "\n\n");
  const appended = cur.text.trim().length > 0 && incoming.length > 0;
  return {
    draft: {
      ...cur,
      text: merged.text,
      mentions: merged.mentions,
      attachments: mergeQueueAttachments(cur.attachments, message.attachments ?? []),
      error: null,
      rejectedSend: null,
    },
    selectFrom: appended ? merged.text.length - incoming.length : null,
  };
}

export function appendDraftText(cur: ThreadDraft, rawText: string): ThreadDraft | null {
  const incoming = rawText.replace(/\r\n?/g, "\n").trim();
  if (!incoming) return null;
  if (cur.text.trim().length === 0) {
    const text = sliceUtf16Safe(incoming, MAX_DRAFT_CHARS).trimEnd();
    if (!text) return null;
    return {
      ...cur,
      text,
      mentions: [],
      error: null,
      rejectedSend: null,
    };
  }
  const separator = "\n\n";
  const remaining = MAX_DRAFT_CHARS - cur.text.length - separator.length;
  if (remaining <= 0) return null;
  const appended = sliceUtf16Safe(incoming, remaining).trimEnd();
  if (!appended) return null;
  return {
    ...cur,
    text: cur.text + separator + appended,
    mentions: normalizeMentions(cur.text, cur.mentions),
    error: null,
    rejectedSend: null,
  };
}

export function parseSavedDrafts(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Record<string, string> = {};
    let count = 0;
    for (const [id, val] of Object.entries(parsed)) {
      if (count >= MAX_STORED_DRAFTS) break;
      if (
        typeof id === "string" &&
        isSafeRecordKey(id) &&
        typeof val === "string" &&
        val.length > 0
      ) {
        out[id] = sliceUtf16Safe(val, MAX_DRAFT_CHARS);
        count++;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function loadSavedDrafts(): Record<string, string> {
  return parseSavedDrafts(readStoredItem(DRAFTS_STORAGE_KEY));
}

export function serializeDrafts(
  drafts: Readonly<Record<string, { text: string; mentions?: DraftMentionBinding[] }>>,
  primaryHostId?: string | null,
): string {
  const out: Record<string, string> = {};
  const entries = Object.entries(drafts).filter(
    ([id, d]) => isSafeRecordKey(id) && d.text.length > 0,
  );
  const sliced = entries.slice(-MAX_STORED_DRAFTS);
  for (const [id, d] of sliced) {
    out[id] = sliceUtf16Safe(
      serializeMentionsForWire(d.text, d.mentions ?? [], primaryHostId),
      MAX_DRAFT_CHARS,
    );
  }
  return JSON.stringify(out);
}

function buildInitialDrafts(primaryHostId: string | null): Record<string, ThreadDraft> {
  const out: Record<string, ThreadDraft> = {};
  for (const [id, raw] of Object.entries(loadSavedDrafts())) {
    const hydrated = hydrateDraftFromWireText(raw, [], { primaryHostId, sourceHostId: "" });
    out[id] = { ...EMPTY_DRAFT, text: hydrated.text, mentions: hydrated.bindings };
  }
  return out;
}

export type DraftStore = ReturnType<typeof createDraftStore>;

export function createDraftStore(input: {
  primaryHostId: Accessor<string | null>;
  threads: Accessor<readonly Pick<RenAgent, "id">[]>;
  initialText: string;
  shown: Accessor<boolean>;
  handoff: Accessor<unknown>;
  sessionId: Accessor<number>;
  onTextChange: (wire: string) => void;
  onFilesChanged: () => void;
}) {
  const { primaryHostId } = input;
  const initialDrafts = buildInitialDrafts(untrack(primaryHostId));
  let latestDrafts = initialDrafts;
  const [drafts, setDrafts] = createSignal<DraftMap>((prev = initialDrafts) =>
    input.handoff() ? { ...prev, [NEW_THREAD]: EMPTY_DRAFT } : prev,
  );
  const [wire, setWire] = createKeyedSignal(input.handoff, (created): string | null =>
    created ? null : input.initialText,
  );
  const hydrated = createMemo<{ wire: string; content: DraftContent } | null>((prev) => {
    const raw = wire();
    if (raw === null) return null;
    if (prev?.wire === raw && (!hasPotentialWireMention(prev.content.text) || !input.shown()))
      return prev;
    const { text, bindings } = hydrateDraftFromWireText(raw, input.threads(), {
      primaryHostId: primaryHostId(),
      sourceHostId: "",
    });
    return { wire: raw, content: { text, mentions: bindings } };
  });
  createEffect(primaryHostId, (primary) => {
    if (!primary) return;
    setDrafts((current) => {
      const next = Object.fromEntries(
        Object.entries(current).map(([id, draft]) => [id, normalizeDraftHost(draft, primary)]),
      );
      latestDrafts = next;
      return { ...current, ...next };
    });
  });
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  let updateSeq = 0;

  const isDocumentHidden = (): boolean => {
    if (typeof document === "undefined") return false;
    const { visibilityState, hidden } = document as Partial<
      Pick<Document, "visibilityState" | "hidden">
    >;
    return typeof visibilityState === "string" ? visibilityState === "hidden" : Boolean(hidden);
  };

  const clearPersistTimer = () => {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
  };

  const flushPersist = () => {
    clearPersistTimer();
    if (!dirty) return;
    const serialized = serializeDrafts(latestDrafts, untrack(primaryHostId));
    dirty = !writeStoredItem(DRAFTS_STORAGE_KEY, serialized === "{}" ? null : serialized);
  };

  const schedulePersist = (immediate: boolean) => {
    dirty = true;
    if (immediate) {
      flushPersist();
      return;
    }
    clearPersistTimer();
    persistTimer = setTimeout(flushPersist, DRAFT_PERSIST_DEBOUNCE_MS);
  };

  onCleanup(flushPersist);
  const readDraft = (map: DraftMap, id: DraftKey): ThreadDraft =>
    Object.hasOwn(map, id) ? (map[id] ?? EMPTY_DRAFT) : EMPTY_DRAFT;

  const update = (id: DraftKey, updater: (cur: ThreadDraft) => ThreadDraft) => {
    if (id === NEW_THREAD) {
      return readDraft(
        setDrafts((prev) => ({ ...prev, [id]: updater(readDraft(prev, id)) })),
        id,
      );
    }
    const pending = { seq: 0, immediate: false };
    const updatedDrafts = setDrafts((prev) => {
      const cur = readDraft(prev, id);
      const updated = updater(cur);
      const next = { ...prev };
      const mentionsChanged =
        updated.mentions !== cur.mentions &&
        (updated.mentions.length > 0 || cur.mentions.length > 0);
      if (updated.text !== cur.text || mentionsChanged) {
        delete next[id];
        pending.seq = ++updateSeq;
        pending.immediate = updated.text.length === 0 || isDocumentHidden();
        dirty = true;
      } else if (updated.text.length === 0 && dirty) {
        pending.seq = ++updateSeq;
        pending.immediate = true;
      }
      next[id] = updated;
      latestDrafts = next;
      return next;
    });
    if (dirty && pending.seq === updateSeq) schedulePersist(pending.immediate);
    return readDraft(updatedDrafts, id);
  };

  const launchDraft = createMemo(() => readDraft(drafts(), NEW_THREAD));
  const newThread = createMemo(() => {
    const draft = launchDraft();
    const content = hydrated()?.content;
    const current = content ? { ...draft, ...content } : draft;
    const primary = primaryHostId();
    return primary ? normalizeDraftHost(current, primary) : current;
  });
  const snapshot = (id: DraftKey) => (id === NEW_THREAD ? newThread() : readDraft(drafts(), id));
  const resetNewThread = (text = "") => {
    setWire(text);
    update(NEW_THREAD, () => EMPTY_DRAFT);
  };
  const commitText = (id: DraftKey, text: string, mentions: DraftMentionBinding[] = []) => {
    update(id, (cur) => ({ ...cur, text, mentions, error: null, rejectedSend: null }));
    if (id === NEW_THREAD) {
      setWire(null);
      input.onTextChange(serializeMentionsForWire(text, mentions, primaryHostId()));
    }
  };
  const setError = (id: DraftKey, error: string | null) =>
    update(id, (cur) => ({ ...cur, error, rejectedSend: null }));
  type Files = Omit<FileDraft, "error">;
  const setFiles = (change: (files: Files) => Files) =>
    update(NEW_THREAD, (cur) => ({ ...cur, ...change(cur) }));
  const settledCount = (draft: FileDraft) =>
    draft.attachments.filter((att) => att.type !== "upload").length;
  const fileTarget = (id: DraftKey): FileDraftTarget => {
    const session = id === NEW_THREAD ? input.sessionId() : null;
    const current = () => session === null || input.sessionId() === session;
    return {
      isPending: (uploadId) => current() && isUploadPending(snapshot(id), uploadId),
      update: (updater) => {
        if (!current()) return;
        const previous = id === NEW_THREAD ? launchDraft() : null;
        const updated = update(id, (cur) => {
          const next = updater(cur);
          const receipt = cur.rejectedSend;
          const rejectedSend =
            receipt && next.error === cur.error
              ? { messageId: receipt.messageId, restoredIntoDraft: false }
              : null;
          return { ...cur, ...next, rejectedSend };
        });
        if (
          previous &&
          (updated.images !== previous.images || settledCount(updated) !== settledCount(previous))
        )
          input.onFilesChanged();
      },
    };
  };

  const reconcileConfirmed = (id: string, confirmedIds: ReadonlySet<string>): boolean => {
    const cur = readDraft(latestDrafts, id);
    const next = reconcileConfirmedSend(cur, confirmedIds);
    if (next === cur) return false;
    update(id, (latest) => reconcileConfirmedSend(latest, confirmedIds));
    return true;
  };

  return {
    snapshot,
    update,
    commitText,
    setError,
    fileTarget,
    resetNewThread,
    newThread,
    setFiles,
    reconcileConfirmed,
    flushPersist,
    sessionId: input.sessionId,
    threads: input.threads,
    primaryHostId,
  };
}

export function createDraftEditor(
  store: DraftStore,
  input: {
    threadId: Accessor<string | null>;
    newThread: Accessor<boolean>;
    client: Accessor<RoutedRenDaemonClient | null>;
    creating: Accessor<boolean>;
  },
) {
  const { snapshot, update, setError, primaryHostId, reconcileConfirmed, flushPersist } = store;
  const key = createMemo((): DraftKey | null =>
    input.newThread() ? NEW_THREAD : input.threadId(),
  );
  createEffect(key, flushPersist, { defer: true });
  const stopVisibility = onVisibilityChange((hidden) => {
    if (hidden) flushPersist();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flushPersist);
  }
  onCleanup(() => {
    stopVisibility();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", flushPersist);
    }
    flushPersist();
  });

  const active = createMemo(() => {
    const id = key();
    return id === null ? EMPTY_DRAFT : snapshot(id);
  });
  const text = () => active().text;
  const mentions = () => active().mentions;
  const images = createMemo(() => active().images);
  const attachments = createMemo(() => active().attachments);
  const uploading = () => !readyFiles(active());
  const draftError = () => active().error;
  const hasFailedSend = () => active().failedSends.length > 0;
  const [readingByKey, setReadingByKey] = createSignal(new Map<string | number, number>());
  const readingFor = (id: string | number) => readingByKey().has(id);
  const readKey = () => (key() === NEW_THREAD ? store.sessionId() : input.threadId());
  const reading = () => {
    const id = readKey();
    return id !== null && readingFor(id);
  };
  const hasContent = () =>
    text().trim().length > 0 || images().length > 0 || attachments().length > 0;
  const fileTarget = () => {
    const id = key();
    return id === null || input.creating() ? null : store.fileTarget(id);
  };

  const addImages = async (key: string | number, imageFiles: File[], target: FileDraftTarget) => {
    const setReading = (delta: number) =>
      setReadingByKey((prev) => {
        const next = new Map(prev);
        const count = (prev.get(key) ?? 0) + delta;
        if (count) next.set(key, count);
        else next.delete(key);
        return next;
      });
    let pending = true;
    const doneReading = () => {
      if (!pending) return;
      pending = false;
      setReading(-1);
    };
    setReading(1);
    try {
      await attachImages(input.client(), imageFiles, target, doneReading);
    } finally {
      doneReading();
    }
  };

  const addFiles = (files: Iterable<File>) => {
    const key = readKey();
    const target = fileTarget();
    if (key === null || !target) return;
    const split = partitionFiles(files);
    void attachFiles(input.client(), split.others, target);
    if (split.images.length > 0) void addImages(key, split.images, target);
  };

  const dropImage = (imageId: string) => {
    if (input.creating()) return;
    fileTarget()?.update((draft) => removeImage(draft, imageId));
  };

  const dropAttachment = (att: FileAttachmentEntry) => {
    fileTarget()?.update((draft) => removeAttachment(draft, att));
  };

  const restoreFailed = (): boolean => {
    const id = input.threadId();
    if (!id || !hasFailedSend()) return false;
    update(id, restoreFailedSend);
    return true;
  };

  const dismissError = (): boolean => {
    if (!draftError() && !hasFailedSend()) return false;
    const id = key();
    if (id !== null)
      update(id, (cur) => ({ ...cur, failedSends: [], error: null, rejectedSend: null }));
    return true;
  };

  const restoreMessage = (
    targetId: string,
    message: SentMessage,
  ): { selectFrom: number | null } | null => {
    if (!message.text.trim() && !message.attachments?.length) return null;
    let selectFrom: number | null = null;
    update(targetId, (cur) => {
      const merged = mergeSentMessage(cur, message, store.threads(), {
        sourceHostId: hostIdFromKey(targetId) ?? "",
        primaryHostId: primaryHostId(),
      });
      selectFrom = merged.selectFrom;
      return merged.draft;
    });
    return { selectFrom };
  };

  return {
    text,
    mentions,
    images,
    attachments,
    error: draftError,
    hasFailedSend,
    reading,
    readingFor,
    uploading,
    hasContent,
    snapshot,
    update,
    setError,
    setComposerError: (message: string | null) => {
      const id = key();
      if (id !== null) setError(id, message);
    },
    commitText: (text: string, mentions: DraftMentionBinding[]) => {
      const id = key();
      if (id !== null) store.commitText(id, text, mentions);
    },
    addFiles,
    dropImage,
    dropAttachment,
    restoreFailed,
    dismissError,
    restoreMessage,
    reconcileConfirmed,
  };
}
