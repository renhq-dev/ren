import { isUuid, type TimelineItem } from "./timeline";
import type { StepAction, StepIconKind, ToolDescription, ToolVerbs } from "./toolDescription";
import { fileBaseName } from "../links";
import { readRecord } from "../records";

type Detail = Record<string, unknown>;

interface DaemonToolTarget {
  target: string;
  targetKind?: "path" | "text";
}

interface DaemonToolSpec {
  verbs: ToolVerbs | ((input: Detail | null) => ToolVerbs);
  icon: StepIconKind | ((input: Detail | null) => StepIconKind);
  action?: (input: Detail | null) => StepAction | undefined;
  live?: string;
  target?: (
    input: Detail | null,
    threadNames?: ReadonlyMap<string, string>,
  ) => string | DaemonToolTarget;
  tag?: (input: Detail | null) => string | null;
}

const MCP_NAME = /^mcp__(.+?)__(.+)$/;
const REN_NAME = /^ren_(.+)$/;
const OPAQUE_WORKSPACE_ID = /^wks_[0-9a-z]+$/i;
const MIN_THREAD_PREFIX_LEN = 4;

export function cleanText(text: string): string {
  if (!text.includes("\r")) return text.trimEnd();
  return text
    .split("\n")
    .map((line) => {
      const end = line.trimEnd();
      return end.slice(end.lastIndexOf("\r") + 1);
    })
    .join("\n")
    .trimEnd();
}

export function readText(value: unknown): string {
  return typeof value === "string" ? cleanText(value) : "";
}

export function firstLine(text: string): string {
  return text.trim().split("\n", 1)[0];
}

export function humanizeName(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : "Tool";
}

export function readMcpTool(
  item: Pick<TimelineItem, "name" | "mcp">,
): { server: string; tool: string } | null {
  const match = MCP_NAME.exec(item.name ?? "");
  const namedServer = match?.at(1);
  const namedTool = match?.at(2);
  const server = item.mcp?.server ?? namedServer;
  return server ? { server, tool: item.mcp?.tool ?? namedTool ?? "" } : null;
}

function resolveThreadTarget(
  input: Detail | null,
  threadNames?: ReadonlyMap<string, string>,
  key = "agentId",
): string {
  const id = readText(input?.[key]).trim();
  if (!id || !threadNames) return "";
  const exact = threadNames.get(id);
  if (exact) return firstLine(cleanText(exact));
  const lower = id.toLowerCase();
  let prefixMatch: string | null = null;
  let ambiguous = false;
  for (const [candidateId, name] of threadNames) {
    const candidateLower = candidateId.toLowerCase();
    if (candidateLower === lower) return firstLine(cleanText(name));
    if (lower.length >= MIN_THREAD_PREFIX_LEN && candidateLower.startsWith(lower)) {
      if (prefixMatch !== null) ambiguous = true;
      else prefixMatch = name;
    }
  }
  return !ambiguous && prefixMatch ? firstLine(cleanText(prefixMatch)) : "";
}

function friendlyWorktreeName(input: Detail | null): string {
  const candidate = firstLine(readText(input?.name) || readText(input?.title));
  if (!candidate || OPAQUE_WORKSPACE_ID.test(candidate) || isUuid(candidate)) return "";
  return candidate;
}

function isLocalIsolation(input: Detail | null): boolean {
  return readText(input?.isolation).trim().toLowerCase() === "local";
}

function readPrNumber(value: unknown): string {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return `#${value}`;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return `#${trimmed}`;
  }
  return "";
}

function createWorktreeTarget(input: Detail | null): string | DaemonToolTarget {
  if (isLocalIsolation(input)) {
    const label = friendlyWorktreeName(input);
    if (label) return label;
    const rawPath = readText(input?.path).trim();
    if (!rawPath) return "";
    return {
      target: fileBaseName(rawPath),
      targetKind: "path",
    };
  }
  const candidate = firstLine(
    readText(input?.name) ||
      readText(input?.branchName) ||
      readText(input?.branch) ||
      readText(input?.title) ||
      readText(input?.worktreeSlug) ||
      readPrNumber(input?.prNumber),
  );
  if (!candidate || OPAQUE_WORKSPACE_ID.test(candidate) || isUuid(candidate)) return "";
  return candidate;
}

function createThreadTarget(input: Detail | null): string {
  const settings = readRecord(input?.settings);
  return firstLine(
    readText(input?.title) ||
      readText(input?.model) ||
      readText(settings?.model) ||
      readText(input?.provider),
  );
}

function createsDetachedThread(input: Detail | null): boolean {
  return input?.detached === true;
}

function createThreadTag(input: Detail | null): string | null {
  const detached = createsDetachedThread(input);
  const subscribed = typeof input?.subscribe === "boolean" ? input.subscribe : !detached;
  if (detached === subscribed) return subscribed ? "Subscribed" : "No updates";
  return null;
}

function terminalOpenTarget(input: Detail | null): DaemonToolTarget {
  const name = firstLine(readText(input?.name));
  if (name) return { target: name };
  const cwd = readText(input?.cwd);
  if (!cwd) return { target: "" };
  return {
    target: fileBaseName(cwd),
    targetKind: "path",
  };
}

const PR_NUMBER = /(?:\/pull\/|#)(\d+)\/?$|^(\d+)$/;

export function pullRequestLabel(value: string): string {
  const ref = value.trim();
  const match = PR_NUMBER.exec(ref);
  return match ? `#${match.at(1) ?? match.at(2) ?? ""}` : ref;
}

export function pullRequestsLabel(prs: readonly string[]): string {
  if (prs.length === 1) return pullRequestLabel(prs[0]);
  return prs.length > 1 ? `${prs.length} pull requests` : "";
}

function pullRequestsTarget(input: Detail | null): string {
  const prs = Array.isArray(input?.prs)
    ? input.prs.filter((pr): pr is string => typeof pr === "string")
    : [];
  return pullRequestsLabel(prs);
}

function namedTarget(input: Detail | null): string {
  return firstLine(readText(input?.name));
}

function manageFolderVerbs(input: Detail | null): ToolVerbs {
  switch (input?.action) {
    case "create":
      return ["Created folder", "Creating folder"];
    case "rename":
      return ["Renamed folder", "Renaming folder"];
    case "delete":
      return ["Deleted folder", "Deleting folder"];
    default:
      return ["Managed folder", "Managing folder"];
  }
}

const REN_TOOLS: Record<string, DaemonToolSpec> = {
  render_visual: {
    verbs: ["Rendered visual", "Rendering visual"],
    icon: "visual",
    live: "Rendering visual…",
    target: (input) => firstLine(readText(input?.title)),
  },
  visual_guide: {
    verbs: ["Read visual guide", "Reading visual guide"],
    icon: "visual_guide",
  },
  send_agent_prompt: {
    verbs: ["Messaged", "Messaging"],
    icon: "message",
    target: resolveThreadTarget,
  },
  create_agent: {
    verbs: (input) =>
      createsDetachedThread(input)
        ? ["Started thread", "Starting thread"]
        : ["Started subagent", "Starting subagent"],
    icon: (input) => (createsDetachedThread(input) ? "thread" : "subagent"),
    action: (input) => (createsDetachedThread(input) ? undefined : "subagent"),
    target: createThreadTarget,
    tag: createThreadTag,
  },
  get_agent_status: {
    verbs: ["Checked", "Checking"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  get_agent_activity: {
    verbs: ["Read activity", "Reading activity"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  list_agents: {
    verbs: ["Listed threads", "Listing threads"],
    icon: "subagent",
  },
  subscribe_agent: {
    verbs: ["Subscribed to", "Subscribing to"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  unsubscribe_agent: {
    verbs: ["Unsubscribed from", "Unsubscribing from"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  list_agent_subscriptions: {
    verbs: ["Listed subscriptions", "Listing subscriptions"],
    icon: "subagent",
  },
  archive_agent: {
    verbs: ["Archived", "Archiving"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  cancel_agent: {
    verbs: ["Stopped", "Stopping"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  kill_agent: {
    verbs: ["Stopped", "Stopping"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  update_agent: {
    verbs: ["Updated", "Updating"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  set_agent_mode: {
    verbs: ["Updated", "Updating"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  create_workspace: {
    verbs: (input) =>
      isLocalIsolation(input)
        ? ["Opened location", "Opening location"]
        : ["Created worktree", "Creating worktree"],
    icon: "worktree_setup",
    target: createWorktreeTarget,
  },
  archive_workspace: {
    verbs: ["Archived worktree", "Archiving worktree"],
    icon: "worktree_setup",
    target: friendlyWorktreeName,
  },
  update_workspace: {
    verbs: ["Updated worktree", "Updating worktree"],
    icon: "worktree_setup",
    target: friendlyWorktreeName,
  },
  list_workspaces: {
    verbs: ["Listed worktrees", "Listing worktrees"],
    icon: "worktree_setup",
  },
  inspect_workspace: {
    verbs: ["Inspected worktree", "Inspecting worktree"],
    icon: "worktree_setup",
    target: friendlyWorktreeName,
  },
  create_terminal: {
    verbs: ["Opened terminal", "Opening terminal"],
    icon: "terminal",
    target: terminalOpenTarget,
  },
  send_terminal_keys: {
    verbs: ["Sent to terminal", "Sending to terminal"],
    icon: "terminal",
  },
  capture_terminal: {
    verbs: ["Read terminal", "Reading terminal"],
    icon: "terminal",
  },
  kill_terminal: {
    verbs: ["Closed terminal", "Closing terminal"],
    icon: "terminal",
  },
  list_terminals: {
    verbs: ["Listed terminals", "Listing terminals"],
    icon: "terminal",
  },
  create_schedule: {
    verbs: ["Scheduled", "Scheduling"],
    icon: "schedule",
    target: namedTarget,
  },
  update_schedule: {
    verbs: ["Updated schedule", "Updating schedule"],
    icon: "schedule",
    target: namedTarget,
  },
  pause_schedule: {
    verbs: ["Paused schedule", "Pausing schedule"],
    icon: "schedule",
    target: namedTarget,
  },
  resume_schedule: {
    verbs: ["Resumed schedule", "Resuming schedule"],
    icon: "schedule",
    target: namedTarget,
  },
  delete_schedule: {
    verbs: ["Deleted schedule", "Deleting schedule"],
    icon: "schedule",
    target: namedTarget,
  },
  run_schedule_once: {
    verbs: ["Ran schedule", "Running schedule"],
    icon: "schedule",
    target: namedTarget,
  },
  list_schedules: {
    verbs: ["Listed schedules", "Listing schedules"],
    icon: "schedule",
  },
  inspect_schedule: {
    verbs: ["Inspected schedule", "Inspecting schedule"],
    icon: "schedule",
    target: namedTarget,
  },
  schedule_logs: {
    verbs: ["Read schedule logs", "Reading schedule logs"],
    icon: "schedule",
    target: namedTarget,
  },
  create_heartbeat: {
    verbs: ["Scheduled heartbeat", "Scheduling heartbeat"],
    icon: "heartbeat",
    target: namedTarget,
  },
  delete_heartbeat: {
    verbs: ["Removed heartbeat", "Removing heartbeat"],
    icon: "heartbeat",
  },
  respond_to_permission: {
    verbs: ["Answered prompt", "Answering prompt"],
    icon: "permission",
    target: resolveThreadTarget,
  },
  list_pending_permissions: {
    verbs: ["Checked prompts", "Checking prompts"],
    icon: "permission",
  },
  list_providers: {
    verbs: ["Listed harnesses", "Listing harnesses"],
    icon: "catalog",
  },
  inspect_provider: {
    verbs: ["Inspected harness", "Inspecting harness"],
    icon: "catalog",
  },
  list_models: {
    verbs: ["Listed models", "Listing models"],
    icon: "catalog",
  },
  list_profiles: {
    verbs: ["Listed profiles", "Listing profiles"],
    icon: "catalog",
  },
  list_hosts: {
    verbs: ["Listed hosts", "Listing hosts"],
    icon: "catalog",
  },
  watch_pull_request: {
    verbs: ["Watching", "Watching"],
    icon: "watch",
    target: pullRequestsTarget,
  },
  stop_pull_request_watch: {
    verbs: ["Stopped watch", "Stopping watch"],
    icon: "watch",
    target: (input) => pullRequestLabel(readText(input?.pr)),
  },
  list_pull_request_watches: {
    verbs: ["Listed watches", "Listing watches"],
    icon: "watch",
  },
  get_sidebar: {
    verbs: ["Read sidebar", "Reading sidebar"],
    icon: "catalog",
  },
  organize_thread: {
    verbs: ["Organized thread", "Organizing thread"],
    icon: "catalog",
    target: (input, threadNames) => resolveThreadTarget(input, threadNames, "threadId"),
  },
  manage_folder: {
    verbs: manageFolderVerbs,
    icon: "catalog",
    target: (input) => firstLine(readText(input?.name) || readText(input?.folder)),
  },
};

export function readDaemonTool(item: Pick<TimelineItem, "name" | "mcp">): string | null {
  const mcp = readMcpTool(item);
  if (mcp) return mcp.server === "ren" ? mcp.tool : null;
  const tool = REN_NAME.exec(item.name ?? "")?.[1];
  return tool && Object.prototype.hasOwnProperty.call(REN_TOOLS, tool) ? tool : null;
}

export function describeDaemonTool(
  item: TimelineItem,
  threadNames?: ReadonlyMap<string, string>,
): ToolDescription | null {
  if (item.type !== "tool_call") return null;
  const tool = readDaemonTool(item);
  if (tool === null) return null;
  const spec = Object.prototype.hasOwnProperty.call(REN_TOOLS, tool) ? REN_TOOLS[tool] : undefined;
  if (!spec) {
    const label = humanizeName(tool);
    return {
      verbs: [label, label],
      target: "",
      targetKind: "text",
      icon: "mcp",
    };
  }
  const input = readRecord(item.detail?.input);
  const verbs = typeof spec.verbs === "function" ? spec.verbs(input) : spec.verbs;
  const rawTarget = spec.target?.(input, threadNames);
  const targetInfo: DaemonToolTarget =
    typeof rawTarget === "string" ? { target: rawTarget } : (rawTarget ?? { target: "" });
  const tag = spec.tag?.(input);
  return {
    verbs,
    target: targetInfo.target,
    targetKind: targetInfo.targetKind ?? "text",
    icon: typeof spec.icon === "function" ? spec.icon(input) : spec.icon,
    action: spec.action?.(input),
    live: spec.live,
    ...(tag ? { tag } : {}),
  };
}
