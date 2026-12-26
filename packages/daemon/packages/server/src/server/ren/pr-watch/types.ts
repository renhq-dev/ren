import type { CheckState, PrActivityType, PrState, PrStatus } from "@ren/protocol/ren/pr-watch";
import type { z } from "zod";
import type { PrCursorSchema, WakeRecordSchema, WatchSchema } from "./store.js";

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

export type PrCursor = z.infer<typeof PrCursorSchema>;

export type WakeRecord = z.infer<typeof WakeRecordSchema>;

export type Watch = Omit<z.infer<typeof WatchSchema>, "cursors" | "statuses"> & {
  cursors: Partial<Record<string, PrCursor>>;
  statuses: Partial<Record<string, PrStatus>>;
};

export interface WatchStateFile {
  version: 1;
  watches: Watch[];
}
