import type { RenAgent } from "@ren/client";

export type ThreadStatusKind =
  | "needs_input"
  | "failed"
  | "working"
  | "waiting"
  | "finished"
  | "idle";

export const THREAD_STATUS_LABELS: Record<ThreadStatusKind, string> = {
  needs_input: "needs input",
  failed: "failed",
  working: "working",
  waiting: "waiting",
  finished: "finished",
  idle: "idle",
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

export function activeStatusLabel(kind: ThreadStatusKind): string | null {
  return kind === "idle" ? null : THREAD_STATUS_LABELS[kind];
}

export function getThreadStatusKind(
  thread: Pick<
    RenAgent,
    "status" | "pendingPermissions" | "requiresAttention" | "attentionReason" | "waitingOn"
  >,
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
  workingThreadIds?: ReadonlySet<string>;
  waitingThreadIds?: ReadonlySet<string>;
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
    default:
      return kind satisfies never;
  }
}

export function sortThreads(threads: readonly RenAgent[]): RenAgent[] {
  return [...threads].slice().sort((a, b) => {
    const rankDiff = statusRank(getThreadStatusKind(a)) - statusRank(getThreadStatusKind(b));
    if (rankDiff !== 0) return rankDiff;
    const aTime = a.updatedAt ?? a.createdAt ?? "";
    const bTime = b.updatedAt ?? b.createdAt ?? "";
    return bTime.localeCompare(aTime);
  });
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
): string {
  if (newThreadOpen) return "New thread – ren";
  if (!thread) return "ren";
  return `${threadDisplayName(thread)} – ren`;
}
