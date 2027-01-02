import { z } from "zod";
import { RunFilesSchema } from "./run-origin.js";

export const SWARM_PLUGIN_ID = "ren-swarm";
export const SWARM_WAIT_DEFAULT_TIMEOUT_SEC = 90;
export const SWARM_WAIT_MAX_TIMEOUT_SEC = 150;
export const SWARM_POST_BODY_MAX_CHARS = 8192;
export const SWARM_DONE_SUMMARY_MAX_CHARS = 4096;

function boundedText(max: number, label: string) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max, {
      error: (issue) =>
        `${label} too long: received ${typeof issue.input === "string" ? issue.input.length : "invalid"} chars, max ${max}`,
    });
}

const Id = z.string().trim().min(1).max(256);
const Count = z.number().int().nonnegative();
const Body = boundedText(SWARM_POST_BODY_MAX_CHARS, "Body");
const Paths = z.array(z.string().min(1).max(1024)).min(1).max(128);
export const SwarmStartSchema = z.strictObject({
  name: Id.max(120),
  goal: z.string().trim().min(1).max(32768),
  workspaceId: Id.optional(),
  expectedBranch: Id.optional(),
  peers: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/),
        profileId: Id.optional(),
      }),
    )
    .min(2)
    .max(8),
});
export const SwarmPostSchema = z.strictObject({
  body: Body.optional(),
  attachments: Paths.max(4).optional(),
});
export const SwarmClaimSchema = z.strictObject({
  paths: Paths,
  note: boundedText(512, "Note").optional(),
  ttlSec: z.number().int().min(1).max(3600).optional(),
});
export const SwarmReleaseSchema = z.strictObject({ paths: Paths.optional() });
export const SwarmCommitInputSchema = z.strictObject({
  paths: Paths,
  message: boundedText(SWARM_POST_BODY_MAX_CHARS, "Message"),
  keepClaims: z.boolean().optional(),
  allowUnread: z.boolean().optional(),
});
export const SwarmWaitInputSchema = z.strictObject({
  timeoutSec: z.number().int().min(1).max(SWARM_WAIT_MAX_TIMEOUT_SEC).optional(),
});
export const SwarmDoneInputSchema = z.strictObject({
  summary: boundedText(SWARM_DONE_SUMMARY_MAX_CHARS, "Summary").optional(),
});
export const SwarmCommitSchema = z.object({
  sha: z.string(),
  shortSha: z.string(),
  subject: z.string(),
  files: z.array(z.string()),
});
export const SwarmAttachmentSchema = z.object({
  name: z.string(),
  path: z.string(),
  size: Count,
});
const Message = z.object({
  id: Count,
  sender: Id,
  createdAt: z.string(),
  body: z.string(),
});
export const SwarmMessageSchema = z.discriminatedUnion("kind", [
  Message.extend({ kind: z.literal("user"), sender: z.literal("user") }),
  Message.extend({ kind: z.literal("chat"), attachments: z.array(SwarmAttachmentSchema) }),
  Message.extend({ kind: z.enum(["claim", "release"]), paths: z.array(z.string()) }),
  Message.extend({ kind: z.literal("done") }),
  Message.extend({ kind: z.literal("commit"), ...SwarmCommitSchema.shape }),
]);
export const SwarmPeerSchema = z.object({
  name: Id,
  agentId: Id,
  profileId: Id.optional(),
  provider: Id,
  model: Id,
  status: z.enum(["active", "signed_off", "stopped"]),
  activity: z.enum(["needs_input", "failed", "working", "waiting", "idle"]).optional(),
  lastActivityAt: z.string().optional(),
  stalledSince: z.string().optional(),
  idleNudgedAt: z.string().optional(),
  cancelledAt: z.string().optional(),
  summary: z.string().optional(),
  lastReadId: Count,
  lastReadAt: z.string(),
  unreadCount: Count,
  commitCount: Count,
});
export const SwarmClaimEntrySchema = z.object({
  peer: Id,
  path: z.string(),
  note: z.string().optional(),
  expiresAt: z.string(),
});
export const SwarmRunSchema = z.object({
  id: Id,
  originAgentId: Id,
  originServerId: Id.optional(),
  files: RunFilesSchema.optional(),
  workspaceId: Id,
  worktree: z.string(),
  attentionReason: z.enum(["permission", "error"]).optional(),
  worktreeAvailable: z.boolean().optional(),
  branch: z.string(),
  baseCommit: z.string(),
  name: Id,
  status: z.enum(["active", "finished", "stopped"]),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  peers: z.array(SwarmPeerSchema),
  signedOffCount: Count,
  claims: z.array(SwarmClaimEntrySchema),
  messageCount: Count,
  commitCount: Count,
  recentCommits: z.array(SwarmCommitSchema),
});
export const SwarmFilterSchema = z.object({
  agentId: Id.optional(),
  originServerId: Id.optional(),
  runId: Id.optional(),
});
export const SwarmSnapshotSchema = z.object({ runs: z.array(SwarmRunSchema) });
export const SwarmRunUpsertEventSchema = z.object({
  type: z.literal("upsert"),
  run: SwarmRunSchema,
});
export const SwarmRunDeleteEventSchema = z.object({
  type: z.literal("delete"),
  runIds: z.array(Id),
});
export const SwarmStateEventSchema = z.union([
  SwarmRunUpsertEventSchema,
  SwarmRunDeleteEventSchema,
  SwarmSnapshotSchema,
]);
export const SwarmRunInputSchema = z.strictObject({ runId: Id });
export const SwarmGoalSchema = z.object({
  goal: z.string(),
  worktreeAvailable: z.boolean().optional(),
});
export const SwarmNoteSchema = SwarmRunInputSchema.extend({ body: Body });
export const SwarmMessagesInputSchema = SwarmRunInputSchema.extend({
  cursor: Count.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const SwarmMessagesSchema = z.object({
  messages: z.array(SwarmMessageSchema),
  nextCursor: Count.nullable(),
});
export type SwarmStart = z.output<typeof SwarmStartSchema>;
export type SwarmPost = z.output<typeof SwarmPostSchema>;
export type SwarmClaim = z.output<typeof SwarmClaimSchema>;
export type SwarmCommitInput = z.output<typeof SwarmCommitInputSchema>;
export type SwarmCommit = z.output<typeof SwarmCommitSchema>;
export type SwarmAttachment = z.output<typeof SwarmAttachmentSchema>;
export type SwarmPeer = z.output<typeof SwarmPeerSchema>;
export type SwarmMessage = z.output<typeof SwarmMessageSchema>;
export type SwarmRun = z.output<typeof SwarmRunSchema>;
export type SwarmGoal = z.output<typeof SwarmGoalSchema>;
export type SwarmSnapshot = z.output<typeof SwarmSnapshotSchema>;
export type SwarmStateEvent = z.output<typeof SwarmStateEventSchema>;
export type SwarmMessages = z.output<typeof SwarmMessagesSchema>;

export function wakeMessageId(runId: string): string {
  return `swarm:${runId}:terminal`;
}
