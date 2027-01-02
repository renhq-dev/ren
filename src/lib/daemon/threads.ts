import type { RenAgent, RenWorkspace } from "@ren/client";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@ren/protocol/agent-labels";
import { getActiveTranslator, type Translator } from "../i18n/messages.ts";
import { parseHostKey, toHostKey, type HostIdInput, type HostKey } from "./hostRef";

export function isTurnActive(status: RenAgent["status"] | null | undefined): boolean {
  return status === "running" || status === "initializing";
}

export function readParentThreadId(
  thread: Omit<RenAgent, "labels"> & { labels?: RenAgent["labels"] },
  location: RenWorkspace | null,
  primaryHostId?: HostIdInput | null,
): HostKey | null {
  const ownHostId = parseHostKey(thread.id).hostId;
  const labelParent = thread.labels?.[PARENT_AGENT_ID_LABEL];
  if (typeof labelParent === "string" && labelParent.trim()) {
    const rawParent = labelParent.trim();
    const labelParentServer = thread.labels?.[PARENT_SERVER_ID_LABEL];
    const explicitHost = typeof labelParentServer === "string" && labelParentServer.trim();
    if (explicitHost && primaryHostId === null) return null;
    return toHostKey(explicitHost || ownHostId, rawParent, primaryHostId);
  }
  const metadataParentId = location?.metadata?.parentAgentId;
  if (typeof metadataParentId === "string" && metadataParentId.trim()) {
    const resolved = toHostKey(ownHostId, metadataParentId.trim(), primaryHostId);
    if (resolved !== thread.id) return resolved;
  }
  return null;
}

export type ThreadStatusKind =
  | "needs_input"
  | "failed"
  | "working"
  | "waiting"
  | "finished"
  | "idle";

type ThreadStatusLabelKey =
  | "threads.status.needsInput"
  | "threads.status.failed"
  | "threads.status.working"
  | "threads.status.waiting"
  | "threads.status.finished"
  | "threads.status.idle";

type ThreadStatusSentenceKey =
  | "threads.statusSentence.needsInput"
  | "threads.statusSentence.failed"
  | "threads.statusSentence.working"
  | "threads.statusSentence.waiting"
  | "threads.statusSentence.finished"
  | "threads.statusSentence.idle";

export const THREAD_STATUS_KEYS: Readonly<Record<ThreadStatusKind, ThreadStatusLabelKey>> = {
  needs_input: "threads.status.needsInput",
  failed: "threads.status.failed",
  working: "threads.status.working",
  waiting: "threads.status.waiting",
  finished: "threads.status.finished",
  idle: "threads.status.idle",
};

const THREAD_STATUS_SENTENCE_KEYS: Readonly<Record<ThreadStatusKind, ThreadStatusSentenceKey>> = {
  needs_input: "threads.statusSentence.needsInput",
  failed: "threads.statusSentence.failed",
  working: "threads.statusSentence.working",
  waiting: "threads.statusSentence.waiting",
  finished: "threads.statusSentence.finished",
  idle: "threads.statusSentence.idle",
};

export type ThreadInk = "primary" | "secondary" | "muted" | "danger";

export const THREAD_STATUS_INK: Record<ThreadStatusKind, ThreadInk> = {
  needs_input: "primary",
  failed: "danger",
  working: "secondary",
  waiting: "secondary",
  finished: "primary",
  idle: "muted",
};

export function formatThreadStatusLabel(
  kind: ThreadStatusKind,
  translator: Translator = getActiveTranslator(),
): string {
  return translator.t(THREAD_STATUS_KEYS[kind]);
}

function formatThreadStatusSentence(
  kind: ThreadStatusKind,
  translator: Translator = getActiveTranslator(),
): string {
  return translator.t(THREAD_STATUS_SENTENCE_KEYS[kind]);
}

export function activeStatusLabel(
  kind: ThreadStatusKind,
  translator: Translator = getActiveTranslator(),
): string | null {
  return kind === "idle" ? null : formatThreadStatusLabel(kind, translator);
}

export function activeStatusSentence(
  kind: ThreadStatusKind,
  translator: Translator = getActiveTranslator(),
): string | null {
  return kind === "idle" ? null : formatThreadStatusSentence(kind, translator);
}

export function getThreadStatusKind(
  thread: Pick<RenAgent, "status" | "requiresAttention" | "attentionReason" | "waitingOn"> & {
    pendingPermissions?: RenAgent["pendingPermissions"];
  },
  manualUnread = false,
): ThreadStatusKind {
  if (
    (thread.pendingPermissions && thread.pendingPermissions.length > 0) ||
    (thread.requiresAttention && thread.attentionReason === "permission")
  ) {
    return "needs_input";
  }
  if (
    thread.status === "error" ||
    (thread.requiresAttention && thread.attentionReason === "error")
  ) {
    return "failed";
  }
  if (thread.status === "running" || thread.status === "initializing") {
    return "working";
  }
  if ((thread.waitingOn ?? 0) > 0) {
    return "waiting";
  }
  if (thread.requiresAttention || manualUnread) {
    return "finished";
  }
  return "idle";
}

export interface ThreadStatusFloors {
  workingThreadIds?: ReadonlySet<string> | undefined;
  waitingThreadIds?: ReadonlySet<string> | undefined;
}

export function applyThreadStatusFloors(
  kind: ThreadStatusKind,
  threadId: string,
  floors: ThreadStatusFloors,
): ThreadStatusKind {
  if (kind === "needs_input" || kind === "failed") return kind;
  if (floors.workingThreadIds?.has(threadId)) return "working";
  if (kind !== "working" && floors.waitingThreadIds?.has(threadId)) return "waiting";
  return kind;
}

export function statusRank(kind: ThreadStatusKind): number {
  switch (kind) {
    case "needs_input":
      return 0;
    case "failed":
      return 1;
    case "finished":
      return 2;
    case "working":
    case "waiting":
      return 3;
    case "idle":
      return 4;
  }
}

export function compareIsoDesc(a: string, b: string): number {
  return a > b ? -1 : a < b ? 1 : 0;
}

export function compareThreadOrder(a: RenAgent, b: RenAgent): number {
  const rankDiff = statusRank(getThreadStatusKind(a)) - statusRank(getThreadStatusKind(b));
  if (rankDiff !== 0) return rankDiff;
  return compareIsoDesc(a.updatedAt, b.updatedAt);
}

export function sortThreads(threads: readonly RenAgent[]): RenAgent[] {
  return threads.toSorted(compareThreadOrder);
}

export function upsertThread(threads: readonly RenAgent[], incoming: RenAgent): RenAgent[] {
  const idx = threads.findIndex((a) => a.id === incoming.id);
  const next =
    idx === -1 ? [incoming, ...threads] : threads.map((a, i) => (i === idx ? incoming : a));
  return sortThreads(next);
}

export const MAX_THREAD_TITLE_LENGTH = 200;

export function normalizeThreadTitle(input: string): string | null {
  const trimmed = input.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function threadDisplayName(thread: Pick<RenAgent, "id" | "title">): string {
  const title = thread.title?.trim();
  return title && title.length > 0 ? title : thread.id.slice(0, 8);
}

export function buildThreadNameMap(
  threads: readonly Pick<RenAgent, "id" | "title">[] | undefined,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (!threads) return map;
  for (const thread of threads) {
    map.set(thread.id, threadDisplayName(thread));
  }
  return map;
}

export function sameThreadNames(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, name] of a) {
    if (b.get(id) !== name) return false;
  }
  return true;
}

export function formatDocumentTitle(
  thread: Pick<RenAgent, "id" | "title"> | null,
  newThreadOpen: boolean,
  translator: Translator = getActiveTranslator(),
): string {
  if (newThreadOpen) return translator.t("threads.documentTitle.newThread");
  if (!thread) return translator.t("threads.documentTitle.app");
  return translator.t("threads.documentTitle.thread", { title: threadDisplayName(thread) });
}
