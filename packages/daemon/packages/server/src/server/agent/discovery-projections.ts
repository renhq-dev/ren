import { isOpenAgentTabLabel } from "@ren/protocol/agent-labels";
import { resolveWorkspaceIsolation } from "@ren/protocol/workspace-isolation";
import { z } from "zod";
import type { AgentSnapshotPayload, WorkspaceDescriptorPayload } from "../messages.js";
import { AgentStatusEnum } from "./mcp-shared.js";

export const WorkspaceDiscoveryItemSchema = z.object({
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  project: z.string().nullable(),
  name: z.string(),
  branch: z.string().optional(),
  cwd: z.string(),
  isolation: z.enum(["local", "worktree", "managed"]),
  updatedAt: z.string(),
  background: z.literal(true).optional(),
  hasMetadata: z.literal(true).optional(),
});

export const WorkspaceInspectPayloadSchema = z.object({
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  project: z.string().nullable(),
  name: z.string(),
  title: z.string().nullable(),
  cwd: z.string(),
  isolation: z.enum(["local", "worktree", "managed"]),
  kind: z.enum(["directory", "local_checkout", "worktree"]),
  branch: z.string().nullable(),
  baseBranch: z.string().nullable(),
  background: z.boolean(),
  parentWorkspaceId: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()),
  status: z.enum(["needs_input", "failed", "running", "waiting", "attention", "done"]),
  activityAt: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  lastUserMessageAt: z.string().nullable(),
});

export const AgentDiscoveryItemSchema = z.object({
  agentId: z.string(),
  title: z.string(),
  status: AgentStatusEnum,
  waitingOn: z.number().int().positive().optional(),
  provider: z.string(),
  workspaceId: z.string().optional(),
  cwd: z.string(),
  updatedAt: z.string(),
  requiresAttention: z.literal(true).optional(),
  attentionReason: z.string().optional(),
  background: z.literal(true).optional(),
  archivedAt: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional(),
});

export type WorkspaceDiscoveryItem = z.infer<typeof WorkspaceDiscoveryItemSchema>;
export type WorkspaceInspectPayload = z.infer<typeof WorkspaceInspectPayloadSchema>;
export type AgentDiscoveryItem = z.infer<typeof AgentDiscoveryItemSchema>;

export function toWorkspaceMcpListItem(
  workspace: WorkspaceDescriptorPayload,
): WorkspaceDiscoveryItem {
  const branch = workspace.gitRuntime?.currentBranch ?? workspace.branch ?? undefined;
  const hasMetadata = Boolean(workspace.metadata && Object.keys(workspace.metadata).length > 0);
  return {
    workspaceId: workspace.id,
    projectId: workspace.projectId,
    project: workspace.projectDisplayName,
    name: workspace.name,
    ...(branch ? { branch } : {}),
    cwd: workspace.workspaceDirectory ?? workspace.projectRootPath ?? "",
    isolation: resolveWorkspaceIsolation(workspace),
    updatedAt: workspace.updatedAt ?? workspace.activityAt ?? workspace.createdAt ?? "",
    ...(workspace.background ? { background: true as const } : {}),
    ...(hasMetadata ? { hasMetadata: true as const } : {}),
  };
}

export function toWorkspaceMcpInspectPayload(
  workspace: WorkspaceDescriptorPayload,
): WorkspaceInspectPayload {
  return {
    workspaceId: workspace.id,
    projectId: workspace.projectId,
    project: workspace.projectDisplayName,
    name: workspace.name,
    title: workspace.title ?? null,
    cwd: workspace.workspaceDirectory ?? workspace.projectRootPath ?? "",
    isolation: resolveWorkspaceIsolation(workspace),
    kind: workspace.workspaceKind === "checkout" ? "local_checkout" : workspace.workspaceKind,
    branch: workspace.gitRuntime?.currentBranch ?? workspace.branch ?? null,
    baseBranch: workspace.baseBranch ?? null,
    background: workspace.background === true,
    ...(workspace.parentWorkspaceId ? { parentWorkspaceId: workspace.parentWorkspaceId } : {}),
    metadata: workspace.metadata ?? {},
    status: workspace.status,
    activityAt: workspace.activityAt ?? null,
    createdAt: workspace.createdAt ?? null,
    updatedAt: workspace.updatedAt ?? null,
    lastUserMessageAt: workspace.lastUserMessageAt ?? null,
  };
}

export function toAgentMcpListItem(agent: AgentSnapshotPayload): AgentDiscoveryItem {
  const model = agent.runtimeInfo?.model ?? agent.model;
  const visibleLabels = Object.fromEntries(
    Object.entries(agent.labels ?? {}).filter(([key]) => !isOpenAgentTabLabel(key)),
  );
  return {
    agentId: agent.id,
    title: agent.title ?? "",
    status: agent.status,
    ...(agent.waitingOn ? { waitingOn: agent.waitingOn } : {}),
    provider: model ? `${agent.provider}/${model}` : agent.provider,
    ...(agent.workspaceId ? { workspaceId: agent.workspaceId } : {}),
    cwd: agent.cwd,
    updatedAt: agent.updatedAt,
    ...(agent.requiresAttention ? { requiresAttention: true as const } : {}),
    ...(agent.attentionReason ? { attentionReason: agent.attentionReason } : {}),
    ...(agent.background ? { background: true as const } : {}),
    ...(agent.archivedAt ? { archivedAt: agent.archivedAt } : {}),
    ...(Object.keys(visibleLabels).length > 0 ? { labels: visibleLabels } : {}),
  };
}
