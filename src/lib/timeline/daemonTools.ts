import type { PlainMessageArgs, PlainMessageKey } from "../i18n/generated/types.ts";
import { t } from "../i18n/runtime";
import { isUuid, type TimelineItem } from "./timeline";
import type { StepAction, StepIconKind, ToolDescription, ToolVerbs } from "./toolDescription";
import { fileBaseName } from "../links";
import { readRecord } from "../records";

type Detail = Record<string, unknown>;

type ZeroParamToolKey = {
  [K in PlainMessageKey]: [PlainMessageArgs[K]] extends [never] ? K : never;
}[PlainMessageKey];

export type ToolVerbKeys = readonly [done: ZeroParamToolKey, running: ZeroParamToolKey];

export function translateToolVerbs(keys: ToolVerbKeys): ToolVerbs {
  return [t(keys[0]), t(keys[1])];
}

interface DaemonToolTarget {
  target: string;
  targetKind?: "path" | "text";
}

interface DaemonToolSpec {
  verbs: ToolVerbKeys | ((input: Detail | null) => ToolVerbKeys);
  icon: StepIconKind | ((input: Detail | null) => StepIconKind);
  action?: (input: Detail | null) => StepAction | undefined;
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
  return text.trim().split("\n", 1)[0] ?? "";
}

export function humanizeName(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  const first = words[0];
  return first ? first.toUpperCase() + words.slice(1) : t("timeline.tool.fallbackName");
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
  if (detached === subscribed) {
    return subscribed ? t("timeline.tool.tag.subscribed") : t("timeline.tool.tag.noUpdates");
  }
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

function pullRequestLabel(value: string): string {
  const ref = value.trim();
  const match = PR_NUMBER.exec(ref);
  return match ? `#${match.at(1) ?? match.at(2) ?? ""}` : ref;
}

export function pullRequestsLabel(prs: readonly string[]): string {
  if (prs.length === 1 && prs[0] !== undefined) return pullRequestLabel(prs[0]);
  return prs.length > 1 ? t("timeline.tool.pullRequestsCount", { count: prs.length }) : "";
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

function manageFolderVerbs(input: Detail | null): ToolVerbKeys {
  switch (input?.action) {
    case "create":
      return ["timeline.tool.verb.createFolder.done", "timeline.tool.verb.createFolder.running"];
    case "rename":
      return ["timeline.tool.verb.renameFolder.done", "timeline.tool.verb.renameFolder.running"];
    case "delete":
      return ["timeline.tool.verb.deleteFolder.done", "timeline.tool.verb.deleteFolder.running"];
    default:
      return ["timeline.tool.verb.manageFolder.done", "timeline.tool.verb.manageFolder.running"];
  }
}

const REN_TOOLS: Record<string, DaemonToolSpec> = {
  render_visual: {
    verbs: ["timeline.tool.verb.renderVisual.done", "timeline.tool.verb.renderVisual.running"],
    icon: "visual",
    target: (input) => firstLine(readText(input?.title)),
  },
  visual_guide: {
    verbs: [
      "timeline.tool.verb.readVisualGuide.done",
      "timeline.tool.verb.readVisualGuide.running",
    ],
    icon: "visual_guide",
  },
  send_agent_prompt: {
    verbs: ["timeline.tool.verb.messageThread.done", "timeline.tool.verb.messageThread.running"],
    icon: "message",
    target: resolveThreadTarget,
  },
  create_agent: {
    verbs: (input) =>
      createsDetachedThread(input)
        ? ["timeline.tool.verb.startThread.done", "timeline.tool.verb.startThread.running"]
        : ["timeline.tool.verb.startSubagent.done", "timeline.tool.verb.startSubagent.running"],
    icon: (input) => (createsDetachedThread(input) ? "thread" : "subagent"),
    action: (input) => (createsDetachedThread(input) ? undefined : "subagent"),
    target: createThreadTarget,
    tag: createThreadTag,
  },
  get_agent_status: {
    verbs: ["timeline.tool.verb.checkThread.done", "timeline.tool.verb.checkThread.running"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  get_agent_activity: {
    verbs: ["timeline.tool.verb.readActivity.done", "timeline.tool.verb.readActivity.running"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  list_agents: {
    verbs: ["timeline.tool.verb.listThreads.done", "timeline.tool.verb.listThreads.running"],
    icon: "subagent",
  },
  subscribe_agent: {
    verbs: ["timeline.tool.verb.subscribe.done", "timeline.tool.verb.subscribe.running"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  unsubscribe_agent: {
    verbs: ["timeline.tool.verb.unsubscribe.done", "timeline.tool.verb.unsubscribe.running"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  list_agent_subscriptions: {
    verbs: [
      "timeline.tool.verb.listSubscriptions.done",
      "timeline.tool.verb.listSubscriptions.running",
    ],
    icon: "subagent",
  },
  archive_agent: {
    verbs: ["timeline.tool.verb.archiveThread.done", "timeline.tool.verb.archiveThread.running"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  cancel_agent: {
    verbs: ["timeline.tool.verb.stopThread.done", "timeline.tool.verb.stopThread.running"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  kill_agent: {
    verbs: ["timeline.tool.verb.stopThread.done", "timeline.tool.verb.stopThread.running"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  update_agent: {
    verbs: ["timeline.tool.verb.updateThread.done", "timeline.tool.verb.updateThread.running"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  set_agent_mode: {
    verbs: ["timeline.tool.verb.updateThread.done", "timeline.tool.verb.updateThread.running"],
    icon: "subagent",
    target: resolveThreadTarget,
  },
  create_workspace: {
    verbs: (input) =>
      isLocalIsolation(input)
        ? ["timeline.tool.verb.openLocation.done", "timeline.tool.verb.openLocation.running"]
        : ["timeline.tool.verb.createWorktree.done", "timeline.tool.verb.createWorktree.running"],
    icon: "worktree_setup",
    target: createWorktreeTarget,
  },
  archive_workspace: {
    verbs: [
      "timeline.tool.verb.archiveWorktree.done",
      "timeline.tool.verb.archiveWorktree.running",
    ],
    icon: "worktree_setup",
    target: friendlyWorktreeName,
  },
  update_workspace: {
    verbs: ["timeline.tool.verb.updateWorktree.done", "timeline.tool.verb.updateWorktree.running"],
    icon: "worktree_setup",
    target: friendlyWorktreeName,
  },
  list_workspaces: {
    verbs: ["timeline.tool.verb.listWorktrees.done", "timeline.tool.verb.listWorktrees.running"],
    icon: "worktree_setup",
  },
  inspect_workspace: {
    verbs: [
      "timeline.tool.verb.inspectWorktree.done",
      "timeline.tool.verb.inspectWorktree.running",
    ],
    icon: "worktree_setup",
    target: friendlyWorktreeName,
  },
  create_terminal: {
    verbs: ["timeline.tool.verb.openTerminal.done", "timeline.tool.verb.openTerminal.running"],
    icon: "terminal",
    target: terminalOpenTarget,
  },
  send_terminal_keys: {
    verbs: ["timeline.tool.verb.sendTerminal.done", "timeline.tool.verb.sendTerminal.running"],
    icon: "terminal",
  },
  capture_terminal: {
    verbs: [
      "timeline.tool.verb.captureTerminal.done",
      "timeline.tool.verb.captureTerminal.running",
    ],
    icon: "terminal",
  },
  kill_terminal: {
    verbs: ["timeline.tool.verb.closeTerminal.done", "timeline.tool.verb.closeTerminal.running"],
    icon: "terminal",
  },
  list_terminals: {
    verbs: ["timeline.tool.verb.listTerminals.done", "timeline.tool.verb.listTerminals.running"],
    icon: "terminal",
  },
  create_schedule: {
    verbs: ["timeline.tool.verb.createSchedule.done", "timeline.tool.verb.createSchedule.running"],
    icon: "schedule",
    target: namedTarget,
  },
  update_schedule: {
    verbs: ["timeline.tool.verb.updateSchedule.done", "timeline.tool.verb.updateSchedule.running"],
    icon: "schedule",
    target: namedTarget,
  },
  pause_schedule: {
    verbs: ["timeline.tool.verb.pauseSchedule.done", "timeline.tool.verb.pauseSchedule.running"],
    icon: "schedule",
    target: namedTarget,
  },
  resume_schedule: {
    verbs: ["timeline.tool.verb.resumeSchedule.done", "timeline.tool.verb.resumeSchedule.running"],
    icon: "schedule",
    target: namedTarget,
  },
  delete_schedule: {
    verbs: ["timeline.tool.verb.deleteSchedule.done", "timeline.tool.verb.deleteSchedule.running"],
    icon: "schedule",
    target: namedTarget,
  },
  run_schedule_once: {
    verbs: ["timeline.tool.verb.runSchedule.done", "timeline.tool.verb.runSchedule.running"],
    icon: "schedule",
    target: namedTarget,
  },
  list_schedules: {
    verbs: ["timeline.tool.verb.listSchedules.done", "timeline.tool.verb.listSchedules.running"],
    icon: "schedule",
  },
  inspect_schedule: {
    verbs: [
      "timeline.tool.verb.inspectSchedule.done",
      "timeline.tool.verb.inspectSchedule.running",
    ],
    icon: "schedule",
    target: namedTarget,
  },
  schedule_logs: {
    verbs: [
      "timeline.tool.verb.readScheduleLogs.done",
      "timeline.tool.verb.readScheduleLogs.running",
    ],
    icon: "schedule",
    target: namedTarget,
  },
  create_heartbeat: {
    verbs: [
      "timeline.tool.verb.createHeartbeat.done",
      "timeline.tool.verb.createHeartbeat.running",
    ],
    icon: "heartbeat",
    target: namedTarget,
  },
  delete_heartbeat: {
    verbs: [
      "timeline.tool.verb.deleteHeartbeat.done",
      "timeline.tool.verb.deleteHeartbeat.running",
    ],
    icon: "heartbeat",
  },
  respond_to_permission: {
    verbs: ["timeline.tool.verb.answerPrompt.done", "timeline.tool.verb.answerPrompt.running"],
    icon: "permission",
    target: resolveThreadTarget,
  },
  list_pending_permissions: {
    verbs: ["timeline.tool.verb.checkPrompts.done", "timeline.tool.verb.checkPrompts.running"],
    icon: "permission",
  },
  list_providers: {
    verbs: ["timeline.tool.verb.listHarnesses.done", "timeline.tool.verb.listHarnesses.running"],
    icon: "catalog",
  },
  inspect_provider: {
    verbs: ["timeline.tool.verb.inspectHarness.done", "timeline.tool.verb.inspectHarness.running"],
    icon: "catalog",
  },
  list_models: {
    verbs: ["timeline.tool.verb.listModels.done", "timeline.tool.verb.listModels.running"],
    icon: "catalog",
  },
  list_profiles: {
    verbs: ["timeline.tool.verb.listProfiles.done", "timeline.tool.verb.listProfiles.running"],
    icon: "catalog",
  },
  list_hosts: {
    verbs: ["timeline.tool.verb.listHosts.done", "timeline.tool.verb.listHosts.running"],
    icon: "catalog",
  },
  watch_pull_request: {
    verbs: ["timeline.tool.verb.watch.running", "timeline.tool.verb.watch.running"],
    icon: "watch",
    target: pullRequestsTarget,
  },
  stop_pull_request_watch: {
    verbs: ["timeline.tool.verb.stopWatch.done", "timeline.tool.verb.stopWatch.running"],
    icon: "watch",
    target: (input) => pullRequestLabel(readText(input?.pr)),
  },
  list_pull_request_watches: {
    verbs: ["timeline.tool.verb.listWatches.done", "timeline.tool.verb.listWatches.running"],
    icon: "watch",
  },
  get_sidebar: {
    verbs: ["timeline.tool.verb.readSidebar.done", "timeline.tool.verb.readSidebar.running"],
    icon: "catalog",
  },
  organize_thread: {
    verbs: ["timeline.tool.verb.organizeThread.done", "timeline.tool.verb.organizeThread.running"],
    icon: "catalog",
    target: (input, threadNames) => resolveThreadTarget(input, threadNames, "threadId"),
  },
  manage_folder: {
    verbs: manageFolderVerbs,
    icon: "catalog",
    target: (input) => firstLine(readText(input?.name) || readText(input?.folder)),
  },
};

function readDaemonTool(item: Pick<TimelineItem, "name" | "mcp">): string | null {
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
  const verbKeys = typeof spec.verbs === "function" ? spec.verbs(input) : spec.verbs;
  const verbs = translateToolVerbs(verbKeys);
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
    ...(tag ? { tag } : {}),
  };
}
