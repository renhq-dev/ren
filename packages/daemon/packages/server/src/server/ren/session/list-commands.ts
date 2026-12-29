import type { Logger } from "pino";
import { loadAgentCommands } from "../../agent/agent-loading.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentSlashCommand } from "../../agent/agent-sdk-types.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { SessionInboundMessage } from "../../messages.js";
import type { DaemonCaller } from "../../authorization/index.js";
import { buildSessionConfig } from "../../persistence-hooks.js";
import { buildDraftAgentSessionConfig } from "../../session/provider/provider-catalog-session.js";

export async function listCommands(
  {
    agentId,
    draftConfig,
  }: Pick<
    Extract<SessionInboundMessage, { type: "list_commands_request" }>,
    "agentId" | "draftConfig"
  >,
  dependencies: {
    agentManager: AgentManager;
    agentStorage: AgentStorage;
    logger: Logger;
    caller?: DaemonCaller;
  },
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
  const source = await loadAgentCommands(agentId, {
    ...dependencies,
    listStoredCommands(record) {
      if (record.launchEnv) return undefined;
      const config = buildSessionConfig(record, {
        validProviders: agentManager.getRegisteredProviderIds(),
      });
      return config?.model ? agentManager.listDraftCommands(config) : undefined;
    },
  });
  if (source.kind === "not_found") throw new Error(`Agent not found: ${agentId}`);
  if (source.kind === "unsupported") throw new Error("Agent does not support listing commands");
  return source.commands;
}
