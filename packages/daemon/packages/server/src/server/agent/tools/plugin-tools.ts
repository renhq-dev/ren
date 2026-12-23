import { z } from "zod";
import type { DaemonPermission } from "@ren/protocol/messages";
import type { ProviderRenToolsPolicy } from "@ren/protocol/provider-config";
import type { AgentManager } from "../agent-manager.js";
import { isRenToolEnabled } from "../ren-tool-policy.js";
import type { RenToolDefinition } from "./types.js";
import { addModelVisibleStructuredContent } from "./ren-tool-serialization.js";

const PLUGIN_TOOL_PERMISSION: DaemonPermission = "workspace.write";

export function registerPluginTools(options: {
  agentManager: AgentManager;
  callerAgentId?: string;
  scope: "agent" | "top-level";
  toolsEnabled?: boolean;
  tools: Map<string, RenToolDefinition>;
  builtinNames: Set<string>;
  policy?: ProviderRenToolsPolicy;
}): void {
  const {
    agentManager,
    callerAgentId,
    scope,
    toolsEnabled = true,
    tools,
    builtinNames,
    policy,
  } = options;
  if (scope !== "agent" || !callerAgentId || !toolsEnabled) return;
  for (const tool of agentManager.getPluginTools(callerAgentId)) {
    if (builtinNames.has(tool.name)) {
      throw new Error(
        `Agent tool ${tool.name} from plugin ${tool.pluginId} collides with ren tool ${tool.name}`,
      );
    }
    if (!isRenToolEnabled(policy, tool.name)) continue;
    tools.set(tool.name, {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      group: "plugin",
      scope: "agent",
      permission: PLUGIN_TOOL_PERMISSION,
      inputSchema: z.fromJSONSchema(tool.inputSchema),
      async handler(input, { signal }) {
        const result = await agentManager.executePluginTool({
          pluginId: tool.pluginId,
          toolName: tool.name,
          agentId: callerAgentId,
          input,
          signal,
        });
        return addModelVisibleStructuredContent({
          content: result.text === undefined ? [] : [{ type: "text", text: result.text }],
          structuredContent: result.structuredContent,
          isError: result.isError,
        });
      },
    });
  }
}
