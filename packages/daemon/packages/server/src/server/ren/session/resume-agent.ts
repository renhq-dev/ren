import type { Logger } from "pino";
import type { DaemonCaller } from "../../authorization/index.js";
import { ensureAgentLoaded } from "../../agent/agent-loading.js";
import type { AgentManager, ManagedAgent } from "../../agent/agent-manager.js";
import { unarchiveAgentState } from "../../agent/agent-prompt.js";
import type { AgentPersistenceHandle, AgentSessionConfig } from "../../agent/agent-sdk-types.js";
import type { AgentStorage, StoredAgentRecord } from "../../agent/agent-storage.js";
import {
  buildConfigOverrides,
  extractAttention,
  extractTimestamps,
  resolveStoredAgentUpdatedAt,
  withStoredClaudePromptSnapshot,
} from "../../persistence-hooks.js";
import type { WorkspaceProvisioningService } from "../../session/workspace-provisioning/workspace-provisioning-service.js";
import type { PersistedWorkspaceRecord } from "../../workspace-registry.js";

interface ResumeAgentHost {
  caller?: DaemonCaller;
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  logger: Logger;
  workspaceProvisioning: Pick<WorkspaceProvisioningService, "runInImportWorkspace">;
  restoreArchivedWorkspace(workspaceId: string): Promise<void>;
  refreshAgent(agentId: string): Promise<{ snapshot: ManagedAgent }>;
  registerWorkspace(workspace: PersistedWorkspaceRecord): Promise<void>;
}

type Overrides = Partial<AgentSessionConfig> | undefined;

export async function resumeAgent(
  host: ResumeAgentHost,
  handle: AgentPersistenceHandle,
  overrides: Overrides,
  agentId: string | undefined,
): Promise<ManagedAgent> {
  const matched = await findAgentByHandle(host, handle, agentId);
  if (!matched) return resumeUnrecordedAgent(host, handle, overrides);
  if (matched.archivedAt) {
    return restoreArchivedAgent(host, matched, matched.archivedAt, handle, overrides);
  }
  if (agentId) return reopenActiveAgent(host, matched, handle, overrides);
  return host.agentManager.resumeAgentFromPersistence(
    withStoredClaudePromptSnapshot(handle, matched.persistence),
    { ...buildConfigOverrides(matched), ...overrides },
    undefined,
    {
      ...(matched.workspaceId !== undefined ? { workspaceId: matched.workspaceId } : {}),
      ...(matched.internal !== undefined ? { internal: matched.internal } : {}),
      approveProjectResources: true,
      ...(host.caller ? { caller: host.caller } : {}),
    },
    { purpose: "interactive", authoritativeConfig: true },
  );
}

async function findAgentByHandle(
  { agentStorage }: ResumeAgentHost,
  handle: AgentPersistenceHandle,
  agentId: string | undefined,
): Promise<StoredAgentRecord | null> {
  const records = await agentStorage.listByProviderSession(handle.provider, handle.sessionId);
  if (agentId) {
    const requested = records.find((record) => record.id === agentId);
    if (!requested) throw new Error(`Agent not found: ${agentId}`);
    return requested;
  }
  return records.reduce<StoredAgentRecord | null>((latest, candidate) => {
    if (!latest) return candidate;
    const updatedDelta =
      Date.parse(resolveStoredAgentUpdatedAt(candidate)) -
      Date.parse(resolveStoredAgentUpdatedAt(latest));
    if (updatedDelta !== 0) return updatedDelta > 0 ? candidate : latest;
    return Date.parse(candidate.createdAt) > Date.parse(latest.createdAt) ? candidate : latest;
  }, null);
}

async function restoreArchivedAgent(
  host: ResumeAgentHost,
  record: StoredAgentRecord,
  archivedAt: string,
  handle: AgentPersistenceHandle,
  overrides: Overrides,
): Promise<ManagedAgent> {
  if (record.workspaceId) await host.restoreArchivedWorkspace(record.workspaceId);
  try {
    if (!overrides || Object.keys(overrides).length === 0) {
      return (await host.refreshAgent(record.id)).snapshot;
    }
    await unarchiveAgentState(host.agentStorage, host.agentManager, record.id);
    return await reopenAgentWithOverrides(host, record, handle, overrides);
  } catch (error) {
    await host.agentManager.archiveSnapshot(record.id, archivedAt);
    throw error;
  }
}

async function reopenActiveAgent(
  host: ResumeAgentHost,
  record: StoredAgentRecord,
  handle: AgentPersistenceHandle,
  overrides: Overrides,
): Promise<ManagedAgent> {
  if (overrides && Object.keys(overrides).length > 0) {
    return reopenAgentWithOverrides(host, record, handle, overrides);
  }
  return ensureAgentLoaded(record.id, { ...host, purpose: "interactive" });
}

async function reopenAgentWithOverrides(
  { agentManager, caller }: ResumeAgentHost,
  record: StoredAgentRecord,
  handle: AgentPersistenceHandle,
  overrides: Partial<AgentSessionConfig>,
): Promise<ManagedAgent> {
  if (agentManager.getAgent(record.id)) {
    return agentManager.reloadAgentSession(record.id, overrides, caller ? { caller } : undefined);
  }
  return agentManager.resumeAgentFromPersistence(
    withStoredClaudePromptSnapshot(handle, record.persistence),
    { ...buildConfigOverrides(record), ...overrides },
    record.id,
    {
      ...extractTimestamps(record),
      ...(caller ? { caller } : {}),
      attention: extractAttention(record),
      approveProjectResources: true,
    },
    { purpose: "interactive", authoritativeConfig: true },
  );
}

async function resumeUnrecordedAgent(
  host: ResumeAgentHost,
  handle: AgentPersistenceHandle,
  overrides: Overrides,
): Promise<ManagedAgent> {
  const cwd = overrides?.cwd ?? handle.metadata?.cwd;
  if (typeof cwd !== "string" || !cwd) {
    throw new Error("Unable to resume agent: missing working directory");
  }
  const placement = await host.workspaceProvisioning.runInImportWorkspace({ cwd }, (workspace) =>
    host.agentManager.resumeAgentFromPersistence(
      withStoredClaudePromptSnapshot(handle, null),
      overrides,
      undefined,
      {
        workspaceId: workspace.workspaceId,
        approveProjectResources: true,
        ...(host.caller ? { caller: host.caller } : {}),
      },
      { purpose: "interactive" },
    ),
  );
  if (placement.createdWorkspace) await host.registerWorkspace(placement.createdWorkspace);
  return placement.value;
}
