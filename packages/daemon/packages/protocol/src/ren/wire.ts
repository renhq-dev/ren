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

export const renRequests = [
  ProjectDefaultBaseBranchSetRequestSchema,
  PathInspectRequestSchema,
] as const;

export const renResponses = [
  ProjectDefaultBaseBranchSetResponseSchema,
  PathInspectResponseSchema,
] as const;
