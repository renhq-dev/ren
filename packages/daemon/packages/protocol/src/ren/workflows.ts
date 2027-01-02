import { z } from "zod";
import { RunFilesSchema } from "./run-origin.js";

export const WORKFLOWS_PLUGIN_ID = "ren-workflows";

const Title = z.string().trim().min(1).max(120);
const Id = z.string().min(1).max(256);
export const WorkflowLaunchInputSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  workspaceId: z.string().trim().min(1).max(256).optional(),
  name: z.string().min(1).optional(),
  script: z.string().min(1).optional(),
  scriptPath: z.string().min(1).optional(),
  args: z.unknown().optional(),
  resumeRunId: z.string().min(1).optional(),
  validateOnly: z.boolean().optional(),
});

export const WorkflowMetaSchema = z.object({
  name: Title,
  description: z.string().max(600),
  phases: z
    .array(z.object({ title: Title, detail: z.string().max(240).optional() }))
    .max(32)
    .default([]),
});
export const WorkflowBadgeSchema = z.object({
  label: z.string().min(1).max(80),
  tone: z.enum(["ok", "warn", "danger", "neutral"]).optional(),
});
export const WorkflowDisplaySchema = z.object({
  verdict: WorkflowBadgeSchema.optional(),
  summary: z.string().max(1200).optional(),
  badge: z
    .object({
      text: z.string().max(120),
      copy: z.string().max(512).optional(),
      mono: z.boolean().optional(),
    })
    .optional(),
  items: z
    .array(
      z.object({
        tag: WorkflowBadgeSchema.optional(),
        title: z.string().min(1).max(240),
        titleMono: z.boolean().optional(),
        meta: z.string().max(240).optional(),
        detail: z.string().max(1200).optional(),
      }),
    )
    .max(32)
    .optional(),
});
export const WorkflowStatusSchema = z.enum([
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "stopped",
]);
const Progress = z.object({
  id: Id,
  status: WorkflowStatusSchema,
  phase: Title.optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
});
export const WorkflowCallSchema = Progress.extend({
  callIndex: z.number().int().nonnegative(),
  completionIndex: z.number().int().nonnegative().optional(),
  label: Title.optional(),
  profileId: Id.optional(),
  provider: Id,
  model: Id.optional(),
  childThreadId: Id.optional(),
  summaryBadge: WorkflowBadgeSchema.optional(),
  cached: z.boolean().optional(),
});
export const WorkflowPhaseSchema = z.object({
  title: Title,
  detail: z.string().max(240).optional(),
  status: z.union([WorkflowStatusSchema, z.literal("pending")]),
});
const WorkflowProgress = WorkflowMetaSchema.extend({
  title: Title.optional(),
  phases: z.array(WorkflowPhaseSchema),
  startedAt: z.string(),
  originAgentId: Id,
  originServerId: Id.optional(),
  files: RunFilesSchema.optional(),
  completedCalls: z.number().int().nonnegative(),
  totalCalls: z.number().int().nonnegative(),
});
export const WorkflowRunSchema = WorkflowProgress.extend({
  ...Progress.shape,
  errorSummary: z.string().optional(),
  resumeFromCallIndex: z.number().int().nonnegative().optional(),
  resumeRunId: Id.optional(),
  cachedCallCount: z.number().int().nonnegative(),
  calls: z.array(WorkflowCallSchema),
  display: WorkflowDisplaySchema.optional(),
  result: z.unknown().optional(),
  resultOmitted: z.boolean().optional(),
});
export const WorkflowFilterSchema = z.object({
  agentId: Id.optional(),
  originServerId: Id.optional(),
  runId: Id.optional(),
});
export const WorkflowSnapshotSchema = z.object({ runs: z.array(WorkflowRunSchema) });
export const WorkflowTemplateSchema = WorkflowMetaSchema.extend({
  scriptPath: z.string(),
  scope: z.enum(["repo", "user"]),
});
export const WorkflowListSchema = z.object({
  runs: z.array(
    WorkflowRunSchema.pick({
      id: true,
      name: true,
      title: true,
      status: true,
      startedAt: true,
      finishedAt: true,
      phase: true,
    }),
  ),
  templates: z.array(WorkflowTemplateSchema).optional(),
});
export const WorkflowRunInputSchema = z.object({ runId: Id });
export const WorkflowHistoryInputSchema = WorkflowRunInputSchema.extend({
  cursor: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(20).optional(),
  includePrompts: z.boolean().optional(),
});
export const WorkflowHistoryEntrySchema = z.discriminatedUnion("kind", [
  WorkflowCallSchema.extend({
    kind: z.literal("call"),
    prompt: z.string().optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    result: z.unknown().optional(),
  }),
  z.object({ kind: z.literal("log"), message: z.string(), at: z.string() }),
  z.object({ kind: z.literal("result"), result: z.unknown() }),
]);
export const WorkflowHistorySchema = z.object({
  entries: z.array(WorkflowHistoryEntrySchema),
  nextCursor: z.number().nullable(),
});
export const WorkflowLaunchSchema = WorkflowProgress.extend({
  runId: Id,
  status: z.literal("running"),
});
export type WorkflowMeta = z.output<typeof WorkflowMetaSchema>;
export type WorkflowRun = z.output<typeof WorkflowRunSchema>;
export type WorkflowCall = z.output<typeof WorkflowCallSchema>;
export type WorkflowHistoryEntry = z.output<typeof WorkflowHistoryEntrySchema>;
export type WorkflowHistory = z.output<typeof WorkflowHistorySchema>;
export type WorkflowTemplate = z.output<typeof WorkflowTemplateSchema>;
export type WorkflowSnapshot = z.output<typeof WorkflowSnapshotSchema>;
export type WorkflowDisplay = z.output<typeof WorkflowDisplaySchema>;
export type WorkflowBadge = z.output<typeof WorkflowBadgeSchema>;
export type WorkflowLaunch = z.output<typeof WorkflowLaunchSchema>;

export function wakeMessageId(runId: string): string {
  return `workflow:${runId}:terminal`;
}

export function parseWakeMessageId(messageId: string | null | undefined): { runId: string } | null {
  const match = /^workflow:([^:\s]+):terminal$/.exec(messageId ?? "");
  return match?.[1] ? { runId: match[1] } : null;
}
