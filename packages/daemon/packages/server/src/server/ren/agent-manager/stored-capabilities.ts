import type { AgentManager } from "../../agent/agent-manager.js";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentProvider,
} from "../../agent/agent-sdk-types.js";
import type { StoredAgentRecord } from "../../agent/agent-storage.js";
import { toAgentPersistenceHandle } from "../../persistence-hooks.js";

export function storedCapabilities(
  record: StoredAgentRecord,
  manager: Pick<AgentManager, "getRegisteredProviderIds" | "effectiveOptionsFor">,
  clients: ReadonlyMap<AgentProvider, AgentClient>,
  fallback: AgentCapabilityFlags,
): AgentCapabilityFlags {
  if (record.capabilities) return { ...record.capabilities };
  const handle = toAgentPersistenceHandle(manager.getRegisteredProviderIds(), record.persistence);
  const client = handle ? clients.get(handle.provider) : undefined;
  if (!handle || !client) return { ...fallback };
  const options = manager.effectiveOptionsFor(
    handle.provider,
    record.config?.providerOptions ?? undefined,
  );
  return { ...(client.resolveCapabilities?.(options) ?? client.capabilities) };
}
