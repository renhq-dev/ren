import type {
  CheckBrief,
  CheckState,
  PrActivityType,
  PrStatus,
  TargetBrief,
} from "@ren/protocol/ren/pr-watch";
import type { z } from "zod";
import type { PrCursorSchema, WakeRecordSchema, WatchSchema } from "./store.js";

export interface PrCheck extends CheckBrief {
  key: string;
  workflow: string | null;
  state: CheckState;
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

export interface PrSnapshot extends Omit<
  PrStatus,
  "checks" | "comments" | "workflowRun" | "fetchedAt" | "error"
> {
  author: string | null;
  baseRef: string | null;
  commentCount: number;
  mergeCommitSha: string | null;
  checks: PrCheck[];
  hiddenChecks: { count: number; state: "pending" | "failure" } | null;
  activity: PrActivity[];
}

export interface WorkflowRun extends NonNullable<PrStatus["workflowRun"]> {
  id: number;
  headSha: string;
}

export type TargetState = "pending" | "success" | "failure";

export interface CommitTarget extends TargetBrief {
  state: TargetState;
}

export interface CommitTargets {
  oid: string;
  targets: CommitTarget[];
  parent: Pick<CommitTargets, "oid" | "targets"> | null;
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
