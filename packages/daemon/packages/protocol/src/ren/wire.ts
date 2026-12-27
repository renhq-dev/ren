import { z } from "zod";
import { AgentMessageSchema } from "../agent-message.js";

export const AgentNotificationSchema = z.object({
  event: z.enum(["finished", "errored", "permission-required", "closed"]),
  canceled: z.boolean().optional(),
  sender: AgentMessageSchema.shape.sender,
  body: z.string(),
});
export type AgentNotification = z.infer<typeof AgentNotificationSchema>;

export const AgentWaitingPeerSchema = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  serverId: z.string().nullable().optional(),
});
export type AgentWaitingPeer = z.infer<typeof AgentWaitingPeerSchema>;

export const AgentSubscriptionTargetSchema = AgentWaitingPeerSchema.extend({
  serverId: z.string().optional(),
});
export type AgentSubscriptionTarget = z.infer<typeof AgentSubscriptionTargetSchema>;

export const agentPeerFields = {
  waitingPeers: z.array(AgentWaitingPeerSchema).optional(),
  subscribedTo: z.array(AgentSubscriptionTargetSchema).optional(),
};

export const queuedNotificationFields = {
  canceled: z.boolean().optional(),
  body: z.string().optional(),
};

export const buildFields = {
  renBuild: z.string().nullable().optional(),
  renBuiltAt: z.string().nullable().optional(),
};

export const ProjectDefaultBaseBranchSetRequestSchema = z.object({
  type: z.literal("project.default_base_branch.set.request"),
  projectId: z.string(),
  defaultBaseBranch: z.string().nullable(),
  requestId: z.string(),
});

export const ProjectDefaultBaseBranchSetResponseSchema = z.object({
  type: z.literal("project.default_base_branch.set.response"),
  payload: z.object({
    requestId: z.string(),
    projectId: z.string(),
    accepted: z.boolean(),
    defaultBaseBranch: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

export type ProjectDefaultBaseBranchSetResponse = z.infer<
  typeof ProjectDefaultBaseBranchSetResponseSchema
>;

export const PathInspectRequestSchema = z.object({
  type: z.literal("path.inspect.request"),
  path: z.string(),
  requestId: z.string(),
});
export type PathInspectRequest = z.infer<typeof PathInspectRequestSchema>;

export const PathInspectResponseSchema = z.object({
  type: z.literal("path.inspect.response"),
  payload: z.object({
    requestId: z.string(),
    path: z.string(),
    exists: z.boolean(),
    isDirectory: z.boolean(),
    isGit: z.boolean(),
    branch: z.string().nullable(),
    repoRoot: z.string().nullable(),
    error: z.string().nullable(),
  }),
});
export type PathInspectResponse = z.infer<typeof PathInspectResponseSchema>;

export const AgentPromptsRequestSchema = z.object({
  type: z.literal("agent.timeline.prompts.request"),
  requestId: z.string(),
  agentId: z.string(),
  beforeSeq: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().max(100).optional(),
});
export type AgentPromptsRequest = z.infer<typeof AgentPromptsRequestSchema>;

const AgentPromptPageSchema = z.object({
  epoch: z.string(),
  prompts: z.array(
    z.object({
      seqStart: z.number().int().nonnegative(),
      text: z.string(),
      messageId: z.string().optional(),
    }),
  ),
  hasOlder: z.boolean(),
  nextBeforeSeq: z.number().int().nonnegative().nullable(),
});
export type AgentPromptPage = z.infer<typeof AgentPromptPageSchema>;

export const AgentPromptsResponseSchema = z.object({
  type: z.literal("agent.timeline.prompts.response"),
  payload: z.object({
    requestId: z.string(),
    page: AgentPromptPageSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export type AgentPromptsResponse = z.infer<typeof AgentPromptsResponseSchema>;

export const renRequests = [
  AgentPromptsRequestSchema,
  ProjectDefaultBaseBranchSetRequestSchema,
  PathInspectRequestSchema,
] as const;

export const renResponses = [
  AgentPromptsResponseSchema,
  ProjectDefaultBaseBranchSetResponseSchema,
  PathInspectResponseSchema,
] as const;
