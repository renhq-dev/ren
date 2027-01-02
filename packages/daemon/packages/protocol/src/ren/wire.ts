import { z } from "zod";
import { MAX_HOST_CHANNEL_FRAME_BYTES } from "../binary-frames/host-route.js";
import { DaemonPermissionSchema } from "../daemon-permissions.js";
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

export const RunningProviderSubagentsEntrySchema = z.object({
  parentAgentId: z.string(),
  subagentIds: z.array(z.string()),
});
export type RunningProviderSubagentsEntry = z.infer<typeof RunningProviderSubagentsEntrySchema>;

export const ProviderSubagentsListRunningRequestSchema = z.object({
  type: z.literal("agent.provider_subagents.list_running.request"),
  requestId: z.string(),
});
export type ProviderSubagentsListRunningRequest = z.infer<
  typeof ProviderSubagentsListRunningRequestSchema
>;

export const ProviderSubagentsListRunningResponseSchema = z.object({
  type: z.literal("agent.provider_subagents.list_running.response"),
  payload: z.object({
    requestId: z.string(),
    running: z.array(RunningProviderSubagentsEntrySchema),
    error: z.string().nullable(),
  }),
});
export type ProviderSubagentsListRunningResponse = z.infer<
  typeof ProviderSubagentsListRunningResponseSchema
>;

export const ProviderSubagentsListBatchRequestSchema = z.object({
  type: z.literal("agent.provider_subagents.list_batch.request"),
  requestId: z.string(),
  parentAgentIds: z.array(z.string()).max(1000),
});
export type ProviderSubagentsListBatchRequest = z.infer<
  typeof ProviderSubagentsListBatchRequestSchema
>;

export const ReverseHostRouteSchema = z.object({ routeId: z.uuid() });
const reverseRequestId = z.string().min(1).max(256);
const reverseFrame = ReverseHostRouteSchema.extend({
  data: z.string().max(Math.ceil(MAX_HOST_CHANNEL_FRAME_BYTES / 3) * 4 + 128),
  binary: z.boolean(),
});
const reverseClose = ReverseHostRouteSchema.extend({
  code: z.enum(["host_offline", "resource_limit", "permission_denied", "server_id_mismatch"]),
});

export const renRequests = [
  z.object({
    type: z.literal("ren.reverse_host.register.request"),
    requestId: reverseRequestId,
    serverId: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[^:\s\p{Cc}]+$/u),
    label: z.string().max(256),
    version: z.string().max(256).nullable(),
  }),
  z.object({
    type: z.literal("ren.reverse_host.unregister.request"),
    requestId: reverseRequestId,
  }),
  reverseFrame.extend({ type: z.literal("ren.reverse_host.frame.request") }),
  reverseClose.extend({ type: z.literal("ren.reverse_host.close.request") }),
  AgentPromptsRequestSchema,
  ProviderSubagentsListRunningRequestSchema,
  ProviderSubagentsListBatchRequestSchema,
  ProjectDefaultBaseBranchSetRequestSchema,
  PathInspectRequestSchema,
] as const;

export const renResponses = [
  z.object({
    type: z.literal("ren.reverse_host.register.response"),
    payload: z.object({ requestId: reverseRequestId }),
  }),
  z.object({
    type: z.literal("ren.reverse_host.unregister.response"),
    payload: z.object({ requestId: reverseRequestId }),
  }),
  z.object({
    type: z.literal("ren.reverse_host.open"),
    payload: ReverseHostRouteSchema.extend({ permissions: z.array(DaemonPermissionSchema) }),
  }),
  z.object({
    type: z.literal("ren.reverse_host.frame"),
    payload: reverseFrame.extend({ subscriptionId: z.string().min(1).optional() }),
  }),
  z.object({ type: z.literal("ren.reverse_host.close"), payload: reverseClose }),
  AgentPromptsResponseSchema,
  ProviderSubagentsListRunningResponseSchema,
  ProjectDefaultBaseBranchSetResponseSchema,
  PathInspectResponseSchema,
] as const;
