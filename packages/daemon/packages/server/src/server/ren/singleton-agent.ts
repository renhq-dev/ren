import { SINGLETON_KEY_LABEL } from "@ren/protocol/ren/singleton";
import type { AgentManager, ManagedAgent } from "../agent/agent-manager.js";
import type { AgentMode, AgentProvider } from "../agent/agent-sdk-types.js";
import {
  MAX_AGENT_QUERY_LIMIT,
  type AgentQueryPosition,
  type AgentStorage,
  type StoredAgentRecord,
} from "../agent/agent-storage.js";

type AgentStatus = StoredAgentRecord["lastStatus"];

const LIVE_SINGLETON_STATUSES = new Set<AgentStatus>(["initializing", "idle", "running"]);

export type LiveSingletonMatch =
  | {
      kind: "live";
      id: string;
      agent: ManagedAgent;
      provider: AgentProvider;
      status: AgentStatus;
      cwd: string;
      workspaceId?: string;
      currentModeId: string | null;
      availableModes: AgentMode[];
      lastSettledTurnId: string | null;
      updatedAt: string;
      createdAtMs: number;
    }
  | {
      kind: "stored";
      id: string;
      record: StoredAgentRecord;
      provider: AgentProvider;
      status: AgentStatus;
      cwd: string;
      workspaceId?: string;
      currentModeId: string | null;
      availableModes: AgentMode[];
      lastSettledTurnId: string | null;
      updatedAt: string;
      createdAtMs: number;
    };

type SingletonAcquireOutcome<TReused, TCreated> =
  | { reused: true; value: TReused }
  | { reused: false; value: TCreated };

export interface SingletonAgentCoordinator {
  acquireOrCreate<TReused, TCreated>(input: {
    key: string;
    callerAgentId?: string;
    reuse: (existing: LiveSingletonMatch) => Promise<TReused>;
    create: (
      singletonLabels: Record<string, string>,
      onRegistered: (agentId: string) => void,
    ) => Promise<TCreated>;
    getCreatedId?: (created: TCreated) => string | undefined;
  }): Promise<SingletonAcquireOutcome<TReused, TCreated>>;
}

export interface SingletonAgentCoordinatorDeps {
  agentManager: Pick<AgentManager, "listAgents" | "updateAgentMetadata">;
  agentStorage: Pick<AgentStorage, "get" | "listActive" | "queryRows">;
}

function isLiveStatus(status: AgentStatus): boolean {
  return LIVE_SINGLETON_STATUSES.has(status);
}

function toLiveMatch(agent: ManagedAgent): LiveSingletonMatch {
  return {
    kind: "live",
    id: agent.id,
    agent,
    provider: agent.provider,
    status: agent.lifecycle,
    cwd: agent.cwd,
    ...(agent.workspaceId ? { workspaceId: agent.workspaceId } : {}),
    currentModeId: agent.currentModeId,
    availableModes: agent.availableModes,
    lastSettledTurnId: agent.lastSettledTurnId ?? null,
    updatedAt: agent.updatedAt.toISOString(),
    createdAtMs: agent.createdAt.getTime(),
  };
}

function toStoredMatch(record: StoredAgentRecord): LiveSingletonMatch {
  return {
    kind: "stored",
    id: record.id,
    record,
    provider: record.provider,
    status: record.lastStatus,
    cwd: record.cwd,
    ...(record.workspaceId ? { workspaceId: record.workspaceId } : {}),
    currentModeId: record.lastModeId ?? record.runtimeInfo?.modeId ?? record.config?.modeId ?? null,
    availableModes: record.lastAvailableModes ?? [],
    lastSettledTurnId: record.lastSettledTurnId ?? null,
    updatedAt: record.updatedAt,
    createdAtMs: Date.parse(record.createdAt) || 0,
  };
}

export function createSingletonAgentCoordinator(
  deps: SingletonAgentCoordinatorDeps,
): SingletonAgentCoordinator {
  const tails = new Map<string, Promise<void>>();

  async function withKey<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = previous.then(() => gate);
    tails.set(key, next);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (tails.get(key) === next) {
        tails.delete(key);
      }
    }
  }

  async function findLiveSingleton(key: string): Promise<LiveSingletonMatch | null> {
    const matches: LiveSingletonMatch[] = [];
    const seen = new Set<string>();

    for (const agent of deps.agentManager.listAgents({ includeInternal: false })) {
      seen.add(agent.id);
      if (agent.labels[SINGLETON_KEY_LABEL] !== key) continue;
      if (!isLiveStatus(agent.lifecycle)) continue;
      const stored = await deps.agentStorage.get(agent.id);
      if (stored?.archivedAt) continue;
      matches.push(toLiveMatch(agent));
    }

    const storedRecords = await deps.agentStorage.listActive();
    for (const record of storedRecords) {
      if (seen.has(record.id)) continue;
      if (record.internal || record.archivedAt) continue;
      if (record.labels[SINGLETON_KEY_LABEL] !== key) continue;
      if (!isLiveStatus(record.lastStatus)) continue;
      matches.push(toStoredMatch(record));
    }

    if (matches.length === 0) return null;
    matches.sort(
      (left, right) => left.createdAtMs - right.createdAtMs || left.id.localeCompare(right.id),
    );
    return matches[0] ?? null;
  }

  async function retirePreviousOwners(key: string, winnerId: string): Promise<void> {
    const toRetire = new Set<string>();
    for (const agent of deps.agentManager.listAgents({ includeInternal: false })) {
      if (agent.id !== winnerId && agent.labels[SINGLETON_KEY_LABEL] === key) {
        toRetire.add(agent.id);
      }
    }
    let after: AgentQueryPosition | undefined;
    do {
      const batch = await deps.agentStorage.queryRows({
        filter: { archived: "include", labels: { [SINGLETON_KEY_LABEL]: key } },
        order: { kind: "sort", specs: [{ key: "created_at", direction: "desc" }] },
        limit: MAX_AGENT_QUERY_LIMIT,
        ...(after ? { after } : {}),
      });
      for (const { id } of batch.rows) {
        if (id !== winnerId) toRetire.add(id);
      }
      after = batch.endPosition ?? undefined;
    } while (after);
    for (const id of toRetire) {
      try {
        await deps.agentManager.updateAgentMetadata(id, {
          labels: { [SINGLETON_KEY_LABEL]: null },
        });
      } catch {
        continue;
      }
    }
  }

  return {
    async acquireOrCreate({ key, callerAgentId, reuse, create, getCreatedId }) {
      const normalized = key.trim();
      return withKey(normalized, async () => {
        const existing = await findLiveSingleton(normalized);
        if (existing && existing.id !== callerAgentId) {
          return { reused: true as const, value: await reuse(existing) };
        }
        let registeredId: string | undefined;
        try {
          const value = await create({ [SINGLETON_KEY_LABEL]: normalized }, (id) => {
            registeredId = id;
          });
          if (!registeredId && getCreatedId) {
            registeredId = getCreatedId(value);
          }
          return { reused: false as const, value };
        } finally {
          if (registeredId) {
            await retirePreviousOwners(normalized, registeredId);
          }
        }
      });
    },
  };
}
