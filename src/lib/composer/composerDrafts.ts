import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  useContext,
  type Accessor,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import { hostIdFromKey, PrimaryHostContext, rawIdFromKey } from "../daemon/hostRef";
import type { ThreadLinkOrigin } from "../daemon/threadLinks";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { readStoredItem, writeStoredItem } from "../platform/browserStorage";
import { onVisibilityChange } from "../platform/wake";
import { isInsideSurrogatePair, isRecord, isSafeRecordKey } from "@ren/protocol/ren/records";
import {
  attachFiles,
  attachImages,
  cancelUpload,
  hasPendingUploads,
  isUploadPending,
  partitionFiles,
  removeAttachment,
  removeImage,
  type FileDraft,
  type FileDraftTarget,
} from "./fileAttachments";
import type { ImageAttachment } from "./images";
import {
  hydrateDraftFromWireText,
  serializeMentionsForWire,
  type DraftMentionBinding,
} from "./mentions";
import type { RoutedRenDaemonClient } from "../daemon/daemon";
import { isImageQueueAttachment, mergeQueueAttachments, type QueueAttachment } from "./queue";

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

export function normalizeDraftHost<T extends DraftContent>(draft: T, primary: string): T {
  const isPrimary = (binding: DraftMentionBinding) => hostIdFromKey(binding.threadId) === primary;
  if (!draft.mentions.some(isPrimary)) return draft;
  return {
    ...draft,
    mentions: draft.mentions.map((binding) =>
      isPrimary(binding) ? { ...binding, threadId: rawIdFromKey(binding.threadId) } : binding,
    ),
  };
}

interface FailedSendSnapshot extends DraftContent, Pick<FileDraft, "images" | "attachments"> {
  messageId?: string;
  entries?: readonly FailedSendSnapshot[];
}

interface RejectedSendReceipt {
  messageId: string;
  restoredIntoDraft: boolean;
}

export interface ThreadDraft extends FileDraft, DraftContent {
  failedSend: FailedSendSnapshot | null;
  rejectedSend?: RejectedSendReceipt | null | undefined;
}

export interface NewThreadDraftSource extends FileDraft {
  sessionId: number;
  text: string;
  mentions?: DraftMentionBinding[];
  onTextChange: (text: string, mentions?: DraftMentionBinding[]) => void;
  onError: (message: string | null) => void;
  onUpdateFiles: (updater: (draft: FileDraft) => FileDraft, sessionId: number) => void;
  isUploadPending: (uploadId: string) => boolean;
}

interface ActiveDraft {
  key: string | number | null;
  content: () => DraftContent;
  files: () => FileDraft;
  failedSend: () => FailedSendSnapshot | null;
  commit: (text: string, mentions: DraftMentionBinding[]) => void;
  setError: (message: string | null) => void;
  dismissError: () => void;
  fileTarget: () => FileDraftTarget | null;
}

export const EMPTY_DRAFT: ThreadDraft = {
  text: "",
  mentions: [],
  images: [],
  attachments: [],
  uploads: [],
  error: null,
  failedSend: null,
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
  const failed = cur.failedSend;
  if (!failed) return cur;
  const merged = joinDrafts(failed, cur);
  return {
    ...cur,
    text: merged.text,
    mentions: merged.mentions,
    images: [...failed.images, ...cur.images],
    attachments: mergeQueueAttachments(failed.attachments, cur.attachments),
    error: null,
    failedSend: null,
    rejectedSend: null,
  };
}

function leafFailedSends(failed: FailedSendSnapshot): readonly FailedSendSnapshot[] {
  return failed.entries && failed.entries.length > 0 ? failed.entries : [failed];
}

function combineFailedSends(entries: readonly FailedSendSnapshot[]): FailedSendSnapshot | null {
  const first = entries[0];
  if (!first) return null;
  if (entries.length === 1) return first;
  let combined: DraftContent = {
    text: first.text,
    mentions: normalizeMentions(first.text, first.mentions),
  };
  const images: ImageAttachment[] = [...first.images];
  let attachments: QueueAttachment[] = [...first.attachments];
  for (const next of entries.slice(1)) {
    combined = joinDrafts(combined, next);
    images.push(...next.images);
    attachments = mergeQueueAttachments(attachments, next.attachments);
  }
  const messageId = entries.find((entry) => entry.messageId !== undefined)?.messageId;
  return {
    text: combined.text,
    mentions: combined.mentions,
    images,
    attachments,
    ...(messageId !== undefined ? { messageId } : {}),
    entries,
  };
}

export function restoreRejectedSend(
  cur: ThreadDraft,
  sent: FailedSendSnapshot,
  error: string,
): ThreadDraft {
  const draftIsEmpty =
    !cur.text.trim() &&
    cur.images.length === 0 &&
    cur.attachments.length === 0 &&
    !hasPendingUploads(cur);
  const rejectedSend = sent.messageId
    ? { messageId: sent.messageId, restoredIntoDraft: draftIsEmpty }
    : null;
  if (draftIsEmpty) {
    return {
      text: sent.text,
      mentions: normalizeMentions(sent.text, sent.mentions),
      images: sent.images,
      attachments: sent.attachments,
      uploads: [],
      error,
      failedSend: cur.failedSend,
      rejectedSend,
    };
  }
  const prevFailed = cur.failedSend;
  const failedSend = prevFailed ? combineFailedSends([...leafFailedSends(prevFailed), sent]) : sent;
  return { ...cur, error, failedSend, rejectedSend };
}

export function reconcileConfirmedSend(
  cur: ThreadDraft,
  confirmedIds: ReadonlySet<string>,
): ThreadDraft {
  if (confirmedIds.size === 0) return cur;
  const rejectedSend = cur.rejectedSend;
  const rejectedMatch =
    rejectedSend !== null && rejectedSend !== undefined && confirmedIds.has(rejectedSend.messageId);
  const prevFailedEntries = cur.failedSend ? leafFailedSends(cur.failedSend) : [];
  const remainingFailedEntries = prevFailedEntries.filter(
    (entry) => entry.messageId === undefined || !confirmedIds.has(entry.messageId),
  );
  const failedMatch = remainingFailedEntries.length !== prevFailedEntries.length;
  if (!rejectedMatch && !failedMatch) return cur;
  const nextFailedSend = failedMatch ? combineFailedSends(remainingFailedEntries) : cur.failedSend;

  if (rejectedMatch && rejectedSend.restoredIntoDraft) {
    return {
      ...cur,
      text: "",
      mentions: [],
      images: [],
      attachments: [],
      error: null,
      failedSend: nextFailedSend,
      rejectedSend: null,
    };
  }

  return {
    ...cur,
    error: rejectedMatch ? null : cur.error,
    failedSend: nextFailedSend,
    rejectedSend: rejectedMatch ? null : cur.rejectedSend,
  };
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

const EMPTY_MENTIONS: DraftMentionBinding[] = [];

export function createComposerDrafts(input: {
  threadId: Accessor<string | null>;
  draft: Accessor<NewThreadDraftSource | null>;
  threads: Accessor<readonly RenAgent[]>;
  client: Accessor<RoutedRenDaemonClient | null>;
  creating: Accessor<boolean>;
}) {
  const primaryHostId = useContext(PrimaryHostContext);
  const initialDrafts = buildInitialDrafts(untrack(primaryHostId));
  let latestDrafts = initialDrafts;
  const [drafts, setDrafts] = createSignal<Record<string, ThreadDraft>>(initialDrafts);
  createEffect(primaryHostId, (primary) => {
    if (!primary) return;
    setDrafts((current) => {
      const next = Object.fromEntries(
        Object.entries(current).map(([id, draft]) => [id, normalizeDraftHost(draft, primary)]),
      );
      latestDrafts = next;
      return next;
    });
  });
  const [readingByKey, setReadingByKey] = createSignal(new Map<string | number, number>());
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

  const stopVisibility = onVisibilityChange((hidden) => {
    if (hidden) flushPersist();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flushPersist);
  }
  createEffect(
    () => [input.threadId(), input.draft() !== null] as const,
    () => {
      flushPersist();
    },
    { defer: true },
  );
  onCleanup(() => {
    stopVisibility();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", flushPersist);
    }
    flushPersist();
  });

  const readDraft = (map: Readonly<Record<string, ThreadDraft>>, id: string): ThreadDraft =>
    Object.hasOwn(map, id) ? (map[id] ?? EMPTY_DRAFT) : EMPTY_DRAFT;

  const update = (id: string, updater: (cur: ThreadDraft) => ThreadDraft) => {
    const pending = { seq: 0, immediate: false };
    setDrafts((prev) => {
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
  };

  const snapshot = (id: string): ThreadDraft => readDraft(drafts(), id);

  const newThreadDraft = (d: NewThreadDraftSource): ActiveDraft => ({
    key: d.sessionId,
    content: () => ({ text: d.text, mentions: d.mentions ?? EMPTY_MENTIONS }),
    files: () => d,
    failedSend: () => null,
    commit: (text, mentions) => {
      d.onTextChange(text, mentions);
      d.onError(null);
    },
    setError: (message) => d.onError(message),
    dismissError: () => d.onError(null),
    fileTarget: () => {
      const startSession = d.sessionId;
      return {
        update: (updater) => d.onUpdateFiles(updater, startSession),
        isPending: d.isUploadPending,
      };
    },
  });

  const threadDraft = (id: string | null): ActiveDraft => {
    const read = () => (id ? snapshot(id) : EMPTY_DRAFT);
    const patch = (updater: (cur: ThreadDraft) => Partial<ThreadDraft>) => {
      if (id) update(id, (cur) => ({ ...cur, ...updater(cur) }));
    };
    return {
      key: id,
      content: read,
      files: read,
      failedSend: () => read().failedSend,
      commit: (text, mentions) =>
        patch(() => ({ text, mentions, error: null, rejectedSend: null })),
      setError: (error) => patch(() => ({ error, rejectedSend: null })),
      dismissError: () => patch(() => ({ failedSend: null, error: null, rejectedSend: null })),
      fileTarget: () =>
        id && !input.creating()
          ? {
              update: (updater) =>
                patch((cur) => {
                  const next = updater(cur);
                  if (!cur.rejectedSend) return next;
                  if (next.error !== cur.error) {
                    return { ...next, rejectedSend: null };
                  }
                  if (cur.rejectedSend.restoredIntoDraft) {
                    return {
                      ...next,
                      rejectedSend: {
                        messageId: cur.rejectedSend.messageId,
                        restoredIntoDraft: false,
                      },
                    };
                  }
                  return next;
                }),
              isPending: (uploadId) => isUploadPending(snapshot(id), uploadId),
            }
          : null,
    };
  };

  const active = createMemo((): ActiveDraft => {
    const d = input.draft();
    return d ? newThreadDraft(d) : threadDraft(input.threadId());
  });

  const text = () => active().content().text;
  const mentions = () => active().content().mentions;
  const images = () => active().files().images;
  const attachments = () => active().files().attachments;
  const uploads = () => active().files().uploads;
  const uploading = () => hasPendingUploads(active().files());
  const imageAttachments = createMemo(() => attachments().filter(isImageQueueAttachment));
  const fileAttachments = createMemo(() =>
    attachments().filter((att) => !isImageQueueAttachment(att)),
  );
  const draftError = () => active().files().error;
  const failedSend = () => active().failedSend();
  const readingFor = (key: string | number) => readingByKey().has(key);
  const reading = () => {
    const { key } = active();
    return key !== null && readingFor(key);
  };
  const hasContent = () =>
    text().trim().length > 0 || images().length > 0 || attachments().length > 0 || uploading();

  const setError = (id: string, message: string | null) => {
    update(id, (cur) => ({ ...cur, error: message, rejectedSend: null }));
  };

  const reconcileConfirmed = (id: string, confirmedIds: ReadonlySet<string>): boolean => {
    const cur = readDraft(latestDrafts, id);
    const next = reconcileConfirmedSend(cur, confirmedIds);
    if (next === cur) return false;
    update(id, (latest) => reconcileConfirmedSend(latest, confirmedIds));
    return true;
  };

  const [stoppingIds, setStoppingIds] = createSignal<ReadonlySet<string>>(new Set());
  const isStopping = (id: string) => stoppingIds().has(id);
  const setStopping = (id: string, stopping: boolean) =>
    setStoppingIds((ids) => {
      const next = new Set(ids);
      if (stopping) next.add(id);
      else next.delete(id);
      return next;
    });

  const stopThread = async (id: string) => {
    const client = input.client();
    if (!client || isStopping(id)) return;
    setStopping(id, true);
    setError(id, null);
    let stopError: string | null = null;
    try {
      await client.cancelAgent(id);
    } catch (err) {
      stopError = errorText(err, { fallback: t("composer.error.stopFailed") });
    } finally {
      if (stopError !== null) setError(id, stopError);
      setStopping(id, false);
    }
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
    const { key, fileTarget } = active();
    const target = fileTarget();
    if (key === null || !target) return;
    const split = partitionFiles(files);
    void attachFiles(input.client(), split.others, target);
    if (split.images.length > 0) void addImages(key, split.images, target);
  };

  const dropImage = (imageId: string) => {
    if (input.creating()) return;
    active()
      .fileTarget()
      ?.update((draft) => removeImage(draft, imageId));
  };

  const dropAttachment = (att: QueueAttachment) => {
    active()
      .fileTarget()
      ?.update((draft) => removeAttachment(draft, att));
  };

  const dropUpload = (uploadId: string) => {
    active()
      .fileTarget()
      ?.update((draft) => cancelUpload(draft, uploadId));
  };

  const restoreFailed = (): boolean => {
    const id = input.threadId();
    if (!id || !failedSend()) return false;
    update(id, restoreFailedSend);
    return true;
  };

  const dismissError = (): boolean => {
    if (!draftError() && !failedSend()) return false;
    active().dismissError();
    return true;
  };

  const restoreMessage = (
    targetId: string,
    message: SentMessage,
  ): { selectFrom: number | null } | null => {
    if (!message.text.trim() && !message.attachments?.length) return null;
    let selectFrom: number | null = null;
    update(targetId, (cur) => {
      const merged = mergeSentMessage(cur, message, input.threads(), {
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
    uploads,
    imageAttachments,
    fileAttachments,
    error: draftError,
    failedSend,
    reading,
    readingFor,
    uploading,
    hasContent,
    snapshot,
    update,
    setError,
    setComposerError: (message: string | null) => active().setError(message),
    stopThread,
    isStopping,
    commitText: (nextText: string, nextMentions: DraftMentionBinding[]) =>
      active().commit(nextText, nextMentions),
    addFiles,
    dropImage,
    dropAttachment,
    dropUpload,
    restoreFailed,
    dismissError,
    restoreMessage,
    reconcileConfirmed,
  };
}
