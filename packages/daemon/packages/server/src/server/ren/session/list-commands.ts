import type { Logger } from "pino";
import { ensureAgentLoaded, type EnsureAgentLoadedDeps } from "../../agent/agent-loading.js";
import type { AgentManager, ManagedAgent } from "../../agent/agent-manager.js";
import type { AgentSessionConfig, AgentSlashCommand } from "../../agent/agent-sdk-types.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { SessionInboundMessage } from "../../messages.js";
import { buildSessionConfig } from "../../persistence-hooks.js";
import { buildDraftAgentSessionConfig } from "../../session/provider/provider-catalog-session.js";

type AgentCommandsSource =
  | { kind: "live"; agent: ManagedAgent }
  | { kind: "draft"; config: AgentSessionConfig };

async function loadAgentCommands(
  agentId: string,
  deps: EnsureAgentLoadedDeps,
): Promise<AgentCommandsSource | null> {
  const live = deps.agentManager.getAgent(agentId);
  if (!live) {
    await deps.agentManager.waitForAgentClose?.(agentId);
    await deps.agentManager.reconcilePendingProviderSwitch?.(agentId);
  }
  const record = await deps.agentStorage.get(agentId);
  if (record?.archivedAt) return null;
  if (live && !record) return { kind: "live", agent: live };
  if (!record) return null;
  if (!live && !record.launchEnv) {
    const config = buildSessionConfig(record, {
      validProviders: deps.validProviders ?? deps.agentManager.getRegisteredProviderIds(),
    });
    if (config?.model) return { kind: "draft", config };
  }
  return { kind: "live", agent: await ensureAgentLoaded(agentId, deps) };
}

export async function listCommands(
  {
    agentId,
    draftConfig,
  }: Pick<
    Extract<SessionInboundMessage, { type: "list_commands_request" }>,
    "agentId" | "draftConfig"
  >,
  dependencies: { agentManager: AgentManager; agentStorage: AgentStorage; logger: Logger },
): Promise<AgentSlashCommand[]> {
  const { agentManager } = dependencies;
  if (draftConfig) {
    return agentManager.listDraftCommands(
      buildDraftAgentSessionConfig({
        provider: draftConfig.provider,
        cwd: draftConfig.cwd,
        ...(draftConfig.modeId !== undefined ? { modeId: draftConfig.modeId } : {}),
        ...(draftConfig.model !== undefined ? { model: draftConfig.model } : {}),
        ...(draftConfig.thinkingOptionId !== undefined
          ? { thinkingOptionId: draftConfig.thinkingOptionId }
          : {}),
        ...(draftConfig.featureValues !== undefined
          ? { featureValues: draftConfig.featureValues }
          : {}),
        ...(draftConfig.providerOptions !== undefined
          ? { providerOptions: draftConfig.providerOptions }
          : {}),
      }),
    );
  }
  if (agentId === undefined) throw new Error("Listing commands needs an agentId or a draftConfig");
  const source = await loadAgentCommands(agentId, dependencies);
  if (!source) throw new Error(`Agent not found: ${agentId}`);
  if (source.kind === "draft") return agentManager.listDraftCommands(source.config);
  if (!source.agent.session?.listCommands) {
    throw new Error("Agent does not support listing commands");
  }
  return source.agent.session.listCommands();
}
