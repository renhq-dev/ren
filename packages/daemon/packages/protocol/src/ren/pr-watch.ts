export const PR_WATCH_PLUGIN_ID = "ren-pr-watch";

export const WAKE_EVENTS = [
  "check_failed",
  "checks_finished",
  "review_or_comment",
  "ready_to_merge",
  "conflicts",
  "merged_or_closed",
  "workflow_finished",
  "after_merge",
] as const;

export type WakeEventKind = (typeof WAKE_EVENTS)[number];

export const END_REASONS = [
  "merged",
  "closed",
  "workflow_finished",
  "after_merge",
  "stopped",
  "archived",
  "replaced",
  "error",
] as const;

export type EndReason = (typeof END_REASONS)[number];

export type CheckState = "pending" | "success" | "failure" | "neutral" | "skipped" | "cancelled";

export type PrState = "open" | "merged" | "closed";

export type PrActivityType = "review" | "review_comment" | "comment";

export interface PrRef {
  repo: string;
  number: number;
}

export interface EventRef extends PrRef {
  title: string;
}

interface TargetBrief {
  name: string;
  url: string | null;
}

export interface CheckBrief {
  name: string;
  url: string | null;
  description: string | null;
}

export type WakeEvent =
  | ({ kind: "check_failed"; headSha: string | null; pending: number } & EventRef & {
        check: CheckBrief;
      })
  | ({
      kind: "checks_finished";
      headSha: string | null;
      passed: number;
      failed: CheckBrief[];
      other: (CheckBrief & { state: CheckState })[];
    } & EventRef)
  | ({
      kind: "review_or_comment";
      author: string;
      type: PrActivityType;
      state: string | null;
      path: string | null;
      line: number | null;
      url: string | null;
      excerpt: string;
    } & EventRef)
  | ({ kind: "ready_to_merge"; headSha: string | null; mergeState: string } & EventRef)
  | ({ kind: "conflicts"; headSha: string | null } & EventRef)
  | ({
      kind: "merged_or_closed";
      state: "merged" | "closed";
      mergeCommitSha: string | null;
    } & EventRef)
  | ({
      kind: "workflow_finished";
      workflow: string;
      conclusion: string;
      runId: number;
      url: string | null;
      sha: string;
    } & EventRef)
  | ({
      kind: "after_merge";
      target: string;
      sha: string;
      finished: TargetBrief[];
      failed: TargetBrief[];
      missing: string[];
    } & EventRef)
  | ({ kind: "watch_error"; message: string } & EventRef);

export interface PrStatus {
  url: string;
  repo: string;
  number: number;
  title: string;
  state: PrState;
  isDraft: boolean;
  headSha: string | null;
  checks: {
    total: number;
    passed: number;
    pending: number;
    failed: CheckBrief[];
    other: number;
    ignored: number;
  };
  reviewDecision: string | null;
  comments: number;
  mergeStateStatus: string | null;
  mergeable: string | null;
  autoMerge: boolean;
  inMergeQueue: boolean;
  workflowRun: {
    name: string;
    status: string;
    conclusion: string | null;
    url: string | null;
  } | null;
  fetchedAt: string;
  error: string | null;
}

export interface WakeView {
  seq: number;
  messageId: string;
  at: string;
  events: WakeEvent[];
  ending: EndReason | null;
}

export interface WatchedStatus extends PrStatus {
  watching: boolean;
  afterMerge: string[] | null;
}

export interface WatchView {
  id: string;
  agentId: string;
  prs: string[];
  wakeOn: WakeEventKind[];
  workflow: string | null;
  ignore: string[];
  startedAt: string;
  status: "active" | "ended";
  endReason: EndReason | null;
  endedAt: string | null;
  endDetail: string | null;
  statuses: WatchedStatus[];
  wakes: WakeView[];
}

export interface WatchSnapshot {
  watches: WatchView[];
}

const MESSAGE_PREFIX = "pr-watch:";

export function wakeMessageId(watchId: string, seq: number): string {
  return `${MESSAGE_PREFIX}${watchId}:${seq}`;
}

export function parseWakeMessageId(
  messageId: string | null | undefined,
): { watchId: string; seq: number } | null {
  if (typeof messageId !== "string" || !messageId.startsWith(MESSAGE_PREFIX)) return null;
  const sep = messageId.lastIndexOf(":");
  if (sep <= MESSAGE_PREFIX.length) return null;
  const watchId = messageId.slice(MESSAGE_PREFIX.length, sep);
  if (/[\r\n]/.test(watchId)) return null;
  const seqRaw = messageId.slice(sep + 1);
  if (!/^[1-9]\d*$/.test(seqRaw)) return null;
  const seq = Number(seqRaw);
  return Number.isSafeInteger(seq) ? { watchId, seq } : null;
}

export function prWatchWorkId(watchId: string, prUrl: string): string {
  return `${watchId}:${prUrl}`;
}
