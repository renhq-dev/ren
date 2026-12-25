import type {
  CheckState,
  EndReason,
  PrActivityType,
  PrState,
  PrStatus,
  WakeEvent,
  WakeEventKind,
  WakeView,
} from "@ren/protocol/ren/pr-watch";

export interface PrCheck {
  key: string;
  name: string;
  workflow: string | null;
  state: CheckState;
  url: string | null;
  description: string | null;
}

export interface PrActivity {
  id: string;
  type: PrActivityType;
  author: string;
  state: string | null;
  body: string;
  path: string | null;
  line: number | null;
  url: string | null;
}

export interface PrSnapshot {
  url: string;
  repo: string;
  number: number;
  title: string;
  state: PrState;
  isDraft: boolean;
  author: string | null;
  headSha: string | null;
  baseRef: string | null;
  mergeable: string | null;
  mergeStateStatus: string | null;
  reviewDecision: string | null;
  autoMerge: boolean;
  inMergeQueue: boolean;
  commentCount: number;
  mergeCommitSha: string | null;
  checks: PrCheck[];
  hiddenChecks: { count: number; state: "pending" | "failure" } | null;
  activity: PrActivity[];
}

export interface WorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
  headSha: string;
}

export type TargetState = "pending" | "success" | "failure";

export interface CommitTarget {
  name: string;
  state: TargetState;
  url: string | null;
}

export interface CommitTargets {
  oid: string;
  targets: CommitTarget[];
  parent: { oid: string; targets: CommitTarget[] } | null;
}

export interface PrCursor {
  baselined: boolean;
  head: string | null;
  failedKeys: string[];
  finishedChecks: string | null;
  seenActivity: string[];
  ready: boolean | null;
  conflicting: boolean | null;
  state: PrState | null;
  mergeCommitSha: string | null;
  mergedAt: number | null;
  workflowRunId: number | null;
  afterMerge: string[] | null;
  afterMergeBase: string | null;
  done: boolean;
}

export interface WakeRecord extends WakeView {
  sent: boolean;
}

export interface Watch {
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
  seq: number;
  cursors: Partial<Record<string, PrCursor>>;
  statuses: Partial<Record<string, PrStatus>>;
  pending: { events: WakeEvent[]; firstAt: number; ending: EndReason | null } | null;
  wakes: WakeRecord[];
}

export interface WatchStateFile {
  version: 1;
  watches: Watch[];
}
