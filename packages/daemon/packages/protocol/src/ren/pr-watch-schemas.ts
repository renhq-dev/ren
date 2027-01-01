import { z } from "zod";
import { WAKE_EVENTS, END_REASONS } from "./plugin-rpc-values.js";

export const CheckStateSchema = z.enum([
  "pending",
  "success",
  "failure",
  "neutral",
  "skipped",
  "cancelled",
]);

export const PrStateSchema = z.enum(["open", "merged", "closed"]);
export const PrActivityTypeSchema = z.enum(["review", "review_comment", "comment"]);
export const WakeEventKindSchema = z.enum(WAKE_EVENTS);
export const EndReasonSchema = z.enum(END_REASONS);

const EventRefFields = {
  repo: z.string(),
  number: z.number(),
  title: z.string(),
};

export const TargetBriefSchema = z.object({
  name: z.string(),
  url: z.string().nullable(),
});

export const CheckBriefSchema = z.object({
  name: z.string(),
  url: z.string().nullable(),
  description: z.string().nullable(),
});

export const WakeEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("check_failed"),
    ...EventRefFields,
    headSha: z.string().nullable(),
    pending: z.number(),
    check: CheckBriefSchema,
  }),
  z.object({
    kind: z.literal("checks_finished"),
    ...EventRefFields,
    headSha: z.string().nullable(),
    passed: z.number(),
    failed: z.array(CheckBriefSchema),
    other: z.array(CheckBriefSchema.extend({ state: CheckStateSchema })),
  }),
  z.object({
    kind: z.literal("review_or_comment"),
    ...EventRefFields,
    author: z.string(),
    type: PrActivityTypeSchema,
    state: z.string().nullable(),
    path: z.string().nullable(),
    line: z.number().nullable(),
    url: z.string().nullable(),
    excerpt: z.string(),
  }),
  z.object({
    kind: z.literal("ready_to_merge"),
    ...EventRefFields,
    headSha: z.string().nullable(),
    mergeState: z.string(),
  }),
  z.object({
    kind: z.literal("conflicts"),
    ...EventRefFields,
    headSha: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("merged_or_closed"),
    ...EventRefFields,
    state: z.enum(["merged", "closed"]),
    mergeCommitSha: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("workflow_finished"),
    ...EventRefFields,
    workflow: z.string(),
    conclusion: z.string(),
    runId: z.number(),
    url: z.string().nullable(),
    sha: z.string(),
  }),
  z.object({
    kind: z.literal("after_merge"),
    ...EventRefFields,
    target: z.string(),
    sha: z.string(),
    finished: z.array(TargetBriefSchema),
    failed: z.array(TargetBriefSchema),
    missing: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("watch_error"),
    ...EventRefFields,
    message: z.string(),
  }),
]);

export const PrStatusSchema = z.object({
  url: z.string(),
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  state: PrStateSchema,
  isDraft: z.boolean(),
  headSha: z.string().nullable(),
  checks: z.object({
    total: z.number(),
    passed: z.number(),
    pending: z.number(),
    failed: z.array(CheckBriefSchema),
    other: z.number(),
    ignored: z.number(),
  }),
  reviewDecision: z.string().nullable(),
  comments: z.number(),
  mergeStateStatus: z.string().nullable(),
  mergeable: z.string().nullable(),
  autoMerge: z.boolean(),
  inMergeQueue: z.boolean(),
  workflowRun: z
    .object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      url: z.string().nullable(),
    })
    .nullable(),
  fetchedAt: z.string(),
  error: z.string().nullable(),
});

export const WakeViewSchema = z.object({
  seq: z.number(),
  messageId: z.string(),
  at: z.string(),
  events: z.array(WakeEventSchema),
  ending: EndReasonSchema.nullable(),
});

export const WatchedStatusSchema = PrStatusSchema.extend({
  watching: z.boolean(),
  afterMerge: z.array(z.string()).nullable(),
});

export const WatchViewSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  prs: z.array(z.string()),
  wakeOn: z.array(WakeEventKindSchema),
  workflow: z.string().nullable(),
  ignore: z.array(z.string()),
  startedAt: z.string(),
  status: z.enum(["active", "ended"]),
  endReason: EndReasonSchema.nullable(),
  endedAt: z.string().nullable(),
  endDetail: z.string().nullable(),
  statuses: z.array(WatchedStatusSchema),
  wakes: z.array(WakeViewSchema),
});

export const WatchSnapshotSchema = z.object({ watches: z.array(WatchViewSchema) });
