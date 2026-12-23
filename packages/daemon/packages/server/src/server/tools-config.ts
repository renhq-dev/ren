import type { MutableDaemonToolGroups } from "@ren/protocol/messages";
import { DEFAULT_DAEMON_TOOL_GROUPS, type BuiltInToolGroup } from "@ren/protocol/tool-groups";

export type ResolvedDaemonToolGroups = Record<BuiltInToolGroup, boolean>;

export interface ResolvedDaemonToolsConfig {
  enabled: boolean;
  groups: ResolvedDaemonToolGroups;
}

export function normalizeDaemonToolGroups(
  groups?: MutableDaemonToolGroups,
): ResolvedDaemonToolGroups {
  return {
    orchestration: groups?.orchestration ?? DEFAULT_DAEMON_TOOL_GROUPS.orchestration,
    schedules: groups?.schedules ?? DEFAULT_DAEMON_TOOL_GROUPS.schedules,
  };
}

export function resolveDaemonTools(tools?: {
  enabled?: boolean;
  groups?: MutableDaemonToolGroups;
}): ResolvedDaemonToolsConfig {
  return { enabled: tools?.enabled ?? true, groups: normalizeDaemonToolGroups(tools?.groups) };
}
