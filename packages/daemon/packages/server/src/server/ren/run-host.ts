import type { RemoteOwner } from "@ren/protocol/ren/run-origin";
import type { RenAgentConfig } from "@ren/client";
import type { AgentProfile } from "@ren/protocol/agent-profile";
import type { ProviderSnapshotEntry } from "@ren/protocol/agent-types";
import { z } from "zod";
import type {
  DaemonBackgroundWorkInput,
  DaemonBackgroundWorkKey,
} from "../agent/background-work/index.js";
import {
  resolveWorkspaceDisplayName,
  type PersistedWorkspaceRecord,
} from "../workspace-registry.js";

export interface BackgroundRunHost {
  isThreadActive(threadId: string): Promise<boolean>;
  onThreadDeleted(listener: (threadId: string) => void): () => void;
  setBackgroundWork(work: DaemonBackgroundWorkInput): void;
  removeBackgroundWork(key: DaemonBackgroundWorkKey): void;
}

export type Selection = Pick<
  AgentProfile,
  "provider" | "model" | "thinkingOptionId" | "modeId" | "options" | "systemPrompt"
>;
export interface Origin {
  cwd: string;
  workspaceId?: string | undefined;
  config: Selection;
  denyTools: boolean;
}
export interface AgentSelectionHost {
  runOrigin(agentId: string): Promise<Origin>;
  runWorkspace(
    id: string,
  ): Promise<Pick<PersistedWorkspaceRecord, "cwd" | "archivedAt" | "title" | "displayName"> | null>;
  profiles(): AgentProfile[];
  runProvider(provider: string, cwd: string): Promise<ProviderSnapshotEntry>;
  canUseTools(provider: string, names: readonly string[]): boolean;
}

export class RunError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

export type AgentRunHost = BackgroundRunHost & AgentSelectionHost;

export async function resolveWorkspace(host: AgentSelectionHost, workspaceId: string) {
  const target = await host.runWorkspace(workspaceId);
  if (!target || target.archivedAt) throw new RunError("UNKNOWN_WORKSPACE", workspaceId);
  return { workspaceId, cwd: target.cwd, name: resolveWorkspaceDisplayName(target) };
}

export function resolveProfile(host: AgentSelectionHost, id: string) {
  const found = host.profiles().find((p) => p.id === id);
  if (!found) throw new RunError("UNKNOWN_PROFILE", id);
  return found;
}

export async function resolveProvider(host: AgentSelectionHost, name: string, cwd: string) {
  const entry = await host.runProvider(name, cwd).catch(() => null);
  if (!entry?.enabled || entry.status !== "ready") throw new RunError("PROVIDER_UNAVAILABLE", name);
  return entry;
}

const modelId = z.string().trim().min(1).max(256);

export async function resolveAgentSelection(
  host: AgentSelectionHost,
  selected: Selection,
  cwd: string,
) {
  const entry = await resolveProvider(host, selected.provider, cwd);
  const model = selected.model ?? entry.models?.find((m) => m.isDefault)?.id;
  if (!model) throw new RunError("MODEL_REQUIRED", selected.provider);
  if (selected.provider.includes("/") || !modelId.safeParse(model).success)
    throw new RunError("INVALID_SELECTION", selected.provider);
  const config: RenAgentConfig = {
    provider: `${selected.provider}/${model}`,
    options: selected.options,
    modeId: selected.modeId,
    thinkingOptionId: selected.thinkingOptionId,
    systemPrompt: selected.systemPrompt,
  };
  return { entry, model, config };
}

export type RunOwner = string | RemoteOwner;

export function ownerParams(owner?: RunOwner) {
  const id = typeof owner === "string" ? owner : (owner?.originAgentId ?? null);
  return [id, id, typeof owner === "object" ? owner.originServerId : null] as const;
}

export function runOwner(run: {
  originAgentId: string;
  originServerId?: string | undefined;
}): RunOwner {
  const { originAgentId, originServerId } = run;
  return originServerId ? { originAgentId, originServerId } : originAgentId;
}

export function runParent(owner: RunOwner) {
  return typeof owner === "string"
    ? owner
    : { agentId: owner.originAgentId, serverId: owner.originServerId };
}
