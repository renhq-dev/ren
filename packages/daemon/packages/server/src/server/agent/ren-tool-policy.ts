import type { ProviderRenToolsPolicy } from "@ren/protocol/provider-config";
import type { BuiltInToolGroup } from "@ren/protocol/tool-groups";

import type { ResolvedDaemonToolsConfig } from "../tools-config.js";
import {
  BUILTIN_TOOL_METADATA,
  isBuiltInToolGroup,
  isToolAllowedInScope,
  type BuiltInToolName,
} from "./tools/tool-metadata.js";

interface ProviderRenToolSettings {
  renTools?: ProviderRenToolsPolicy;
}

export function resolveRenToolPolicy(
  providerId: string,
  providerSettings: Readonly<Record<string, ProviderRenToolSettings>> | undefined,
): ProviderRenToolsPolicy | undefined {
  return providerSettings?.[providerId]?.renTools;
}

export function isRenToolEnabled(
  policy: ProviderRenToolsPolicy | undefined,
  toolName: string,
): boolean {
  if (!isRenToolPolicyEnabled(policy)) {
    return false;
  }
  return !policy?.disabledTools?.includes(toolName);
}

export function isRenToolPolicyEnabled(policy: ProviderRenToolsPolicy | undefined): boolean {
  return policy?.enabled !== false;
}

export function offersBuiltinTool(
  name: BuiltInToolName,
  catalog: {
    scope: "agent" | "top-level";
    toolsConfig: ResolvedDaemonToolsConfig;
    policy: ProviderRenToolsPolicy | undefined;
  },
): boolean {
  const { scope, toolsConfig, policy } = catalog;
  const metadata = BUILTIN_TOOL_METADATA[name];
  if (!isToolAllowedInScope(metadata.scope, scope)) return false;
  if (scope === "agent" && !toolsConfig.enabled) return false;
  if (isBuiltInToolGroup(metadata.group) && !toolsConfig.groups[metadata.group]) return false;
  return isRenToolEnabled(policy, name);
}

/** Whether an agent's catalog carries at least one of the group's tools. */
export function offersAnyAgentToolInGroup(
  group: BuiltInToolGroup,
  catalog: {
    toolsConfig: ResolvedDaemonToolsConfig;
    policy: ProviderRenToolsPolicy | undefined;
  },
): boolean {
  return (Object.keys(BUILTIN_TOOL_METADATA) as BuiltInToolName[]).some(
    (name) =>
      BUILTIN_TOOL_METADATA[name].group === group &&
      offersBuiltinTool(name, { scope: "agent", ...catalog }),
  );
}
