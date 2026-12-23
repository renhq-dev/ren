import {
  BUILTIN_TOOL_GROUPS,
  type BuiltInToolGroup,
  type DaemonPermission,
} from "@ren/protocol/messages";
import { REN_TOOL_METADATA } from "../../ren/tool-metadata.js";
import type { RenToolGroup, RenToolScope } from "./types.js";

export interface RenToolMetadata {
  readonly group: RenToolGroup;
  readonly scope: RenToolScope;
  readonly permission: DaemonPermission;
}

const BUILTIN_TOOL_GROUP_SET: ReadonlySet<string> = new Set(BUILTIN_TOOL_GROUPS);

export function isBuiltInToolGroup(group: RenToolGroup): group is BuiltInToolGroup {
  return BUILTIN_TOOL_GROUP_SET.has(group);
}

export function isToolAllowedInScope(
  toolScope: RenToolScope,
  catalogScope: "agent" | "top-level",
): boolean {
  return toolScope === "both" || toolScope === catalogScope;
}

export const BUILTIN_TOOL_METADATA = {
  // Orchestration (hosts, workspaces, agents, prompts, permissions, providers, terminals)
  list_hosts: { group: "orchestration", scope: "both", permission: "daemon.read" },
  create_workspace: { group: "orchestration", scope: "both", permission: "workspace.manage" },
  list_workspaces: { group: "orchestration", scope: "both", permission: "workspace.read" },
  inspect_workspace: { group: "orchestration", scope: "both", permission: "workspace.read" },
  archive_workspace: { group: "orchestration", scope: "both", permission: "workspace.manage" },
  update_workspace: { group: "orchestration", scope: "both", permission: "workspace.manage" },
  create_agent: { group: "orchestration", scope: "both", permission: "workspace.write" },
  send_agent_prompt: { group: "orchestration", scope: "both", permission: "workspace.write" },
  subscribe_agent: { group: "orchestration", scope: "agent", permission: "workspace.read" },
  unsubscribe_agent: { group: "orchestration", scope: "agent", permission: "workspace.read" },
  list_agent_subscriptions: {
    group: "orchestration",
    scope: "agent",
    permission: "workspace.read",
  },
  get_agent_status: { group: "orchestration", scope: "both", permission: "workspace.read" },
  get_agent_activity: { group: "orchestration", scope: "both", permission: "workspace.read" },
  list_agents: { group: "orchestration", scope: "both", permission: "workspace.read" },
  cancel_agent: { group: "orchestration", scope: "both", permission: "workspace.write" },
  archive_agent: { group: "orchestration", scope: "both", permission: "workspace.write" },
  kill_agent: { group: "orchestration", scope: "both", permission: "workspace.write" },
  update_agent: { group: "orchestration", scope: "both", permission: "workspace.write" },
  set_agent_mode: { group: "orchestration", scope: "both", permission: "workspace.write" },
  list_pending_permissions: { group: "orchestration", scope: "both", permission: "workspace.read" },
  respond_to_permission: { group: "orchestration", scope: "both", permission: "workspace.write" },
  list_providers: { group: "orchestration", scope: "both", permission: "daemon.read" },
  list_models: { group: "orchestration", scope: "both", permission: "daemon.read" },
  list_profiles: { group: "orchestration", scope: "both", permission: "daemon.read" },
  inspect_provider: { group: "orchestration", scope: "both", permission: "daemon.read" },
  list_terminals: { group: "orchestration", scope: "both", permission: "workspace.read" },
  create_terminal: { group: "orchestration", scope: "both", permission: "workspace.write" },
  kill_terminal: { group: "orchestration", scope: "both", permission: "workspace.write" },
  capture_terminal: { group: "orchestration", scope: "both", permission: "workspace.read" },
  send_terminal_keys: { group: "orchestration", scope: "both", permission: "workspace.write" },

  // Schedules & agent-scoped heartbeats
  create_schedule: { group: "schedules", scope: "both", permission: "automation.manage" },
  create_heartbeat: { group: "schedules", scope: "agent", permission: "automation.manage" },
  delete_heartbeat: { group: "schedules", scope: "agent", permission: "automation.manage" },
  list_schedules: { group: "schedules", scope: "both", permission: "automation.manage" },
  inspect_schedule: { group: "schedules", scope: "both", permission: "automation.manage" },
  pause_schedule: { group: "schedules", scope: "both", permission: "automation.manage" },
  resume_schedule: { group: "schedules", scope: "both", permission: "automation.manage" },
  delete_schedule: { group: "schedules", scope: "both", permission: "automation.manage" },
  update_schedule: { group: "schedules", scope: "both", permission: "automation.manage" },
  schedule_logs: { group: "schedules", scope: "both", permission: "automation.manage" },
  run_schedule_once: { group: "schedules", scope: "both", permission: "automation.manage" },

  ...REN_TOOL_METADATA,
} as const satisfies Record<string, RenToolMetadata>;

export type BuiltInToolName = keyof typeof BUILTIN_TOOL_METADATA;
