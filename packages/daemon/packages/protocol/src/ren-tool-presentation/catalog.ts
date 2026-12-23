/**
 * One entry per ren MCP tool: the timeline label, the context shown after it,
 * and how the expanded details lay out the call.
 *
 * Labels are fixed text so truncation never hides them. Actions read verb-first
 * ("Send message"); the context goes in the summary.
 */

type ToolInput = Readonly<Record<string, unknown>>;

/** `targetAgent` is the target agent's title when known, else its ID. */
export type RenToolContext = (input: ToolInput, targetAgent: string | undefined) => unknown;

export interface RenToolEntry {
  label: string;
  context?: RenToolContext;
}

function field(...keys: string[]): RenToolContext {
  return (input) => keys.map((key) => input[key]).find(isPresent);
}

function targetAgent(): RenToolContext {
  return (_input, agent) => agent;
}

function fieldOrTargetAgent(key: string): RenToolContext {
  return (input, agent) => (isPresent(input[key]) ? input[key] : agent);
}

function workspaceContext(): RenToolContext {
  return (input) =>
    [input.title, input.branchName, input.branch, baseName(input.path)].find(isPresent);
}

function isPresent(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "number";
}

function baseName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.split(/[\\/]/).findLast((segment) => segment.length > 0);
}

export const REN_TOOL_CATALOG = {
  // Agents
  create_agent: {
    label: "Create agent",
    context: field("title", "initialPrompt"),
  },
  send_agent_prompt: {
    label: "Send message",
    context: field("prompt"),
  },
  subscribe_agent: {
    label: "Subscribe to agent",
    context: targetAgent(),
  },
  unsubscribe_agent: {
    label: "Unsubscribe from agent",
    context: targetAgent(),
  },
  list_agent_subscriptions: {
    label: "List agent subscriptions",
  },
  get_agent_status: {
    label: "Check agent",
    context: targetAgent(),
  },
  get_agent_activity: {
    label: "Read agent activity",
    context: targetAgent(),
  },
  list_agents: {
    label: "List agents",
    context: field("query", "workspaceId", "cwd"),
  },
  update_agent: {
    label: "Update agent",
    context: fieldOrTargetAgent("name"),
  },
  set_agent_mode: {
    label: "Set agent mode",
    context: field("modeId"),
  },
  cancel_agent: {
    label: "Cancel agent",
    context: targetAgent(),
  },
  archive_agent: {
    label: "Archive agent",
    context: targetAgent(),
  },
  kill_agent: {
    label: "Kill agent",
    context: targetAgent(),
  },
  list_pending_permissions: { label: "List permissions", },
  respond_to_permission: {
    label: "Respond to permission",
    context: targetAgent(),
  },

  // Workspaces
  create_workspace: {
    label: "Create workspace",
    context: workspaceContext(),
  },
  list_hosts: { label: "List hosts", },
  list_workspaces: {
    label: "List workspaces",
    context: field("query", "projectId", "cwd"),
  },
  inspect_workspace: {
    label: "Inspect workspace",
    context: field("workspaceId"),
  },
  update_workspace: {
    label: "Update workspace",
    context: field("title", "workspaceId"),
  },
  archive_workspace: {
    label: "Archive workspace",
    context: field("workspaceId"),
  },

  // Terminals
  create_terminal: {
    label: "Create terminal",
    context: field("name", "command"),
  },
  list_terminals: {
    label: "List terminals",
  },
  capture_terminal: {
    label: "Read terminal",
    context: field("terminalId"),
  },
  send_terminal_keys: {
    label: "Send keys",
    context: field("keys"),
  },
  kill_terminal: {
    label: "Kill terminal",
    context: field("terminalId"),
  },

  // Schedules and heartbeats
  create_schedule: {
    label: "Create schedule",
    context: field("name", "cron"),
  },
  create_heartbeat: {
    label: "Create heartbeat",
    context: field("name", "cron"),
  },
  update_schedule: {
    label: "Update schedule",
    context: field("name", "id"),
  },
  list_schedules: { label: "List schedules", },
  inspect_schedule: {
    label: "Inspect schedule",
    context: field("id"),
  },
  schedule_logs: {
    label: "Read schedule logs",
    context: field("id"),
  },
  run_schedule_once: {
    label: "Run schedule",
    context: field("id"),
  },
  pause_schedule: {
    label: "Pause schedule",
    context: field("id"),
  },
  resume_schedule: {
    label: "Resume schedule",
    context: field("id"),
  },
  delete_schedule: {
    label: "Delete schedule",
    context: field("id"),
  },
  delete_heartbeat: {
    label: "Delete heartbeat",
    context: field("id"),
  },

  // Providers
  list_providers: { label: "List providers", },
  list_models: {
    label: "List models",
    context: field("provider"),
  },
  list_profiles: { label: "List profiles", },
  inspect_provider: {
    label: "Inspect provider",
    context: field("provider"),
  },
} satisfies Record<string, RenToolEntry>;

export type RenToolName = keyof typeof REN_TOOL_CATALOG;

export function getRenToolEntry(leafName: string): RenToolEntry | undefined {
  return Object.prototype.hasOwnProperty.call(REN_TOOL_CATALOG, leafName)
    ? REN_TOOL_CATALOG[leafName as RenToolName]
    : undefined;
}
