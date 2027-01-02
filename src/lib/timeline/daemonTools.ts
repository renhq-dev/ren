import { parseProviderModel } from "@ren/protocol/provider-model";
import { shouldShowHarnessPrefix, type HarnessCatalogEntry } from "../harnesses/models";
import { t } from "../i18n/runtime";
import { fileBaseName } from "../links";
import { asRecord } from "@ren/protocol/ren/records";
import { resolveModelLabel } from "./turnCards";
import { isUuid, type ToolItem, type TimelineItem } from "./timeline";
import {
  cleanText,
  describeToolSpec,
  firstLine,
  humanizeName,
  inputLine,
  readMcpTool,
  toolInput,
  readText,
  singleVerb,
  verbPair,
  type Detail,
  type McpToolRef,
  type ToolDescription,
  type ToolSpec,
  type ToolTarget,
  type ToolVerbKeys,
} from "./toolMeta";

type DaemonToolSpec = ToolSpec<ReadonlyMap<string, string> | undefined>;

const REN_NAME = /^ren_(.+)$/;
const OPAQUE_WORKSPACE_ID = /^wks_[0-9a-z]+$/i;
const MIN_THREAD_PREFIX_LEN = 4;
const PR_NUMBER = /(?:\/pull\/|#)(\d+)\/?$|^(\d+)$/;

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

function createWorktreeTarget(input: Detail | null): string | ToolTarget {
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

function createThreadModel(input: Detail | null): string {
  return inputLine(input, "model") || inputLine(asRecord(input?.settings), "model");
}

function createThreadTarget(input: Detail | null): string {
  return inputLine(input, "title") || createThreadModel(input) || inputLine(input, "provider");
}

export function createAgentModelLabel(
  item: TimelineItem,
  catalogFor: (serverId: string) => readonly HarnessCatalogEntry[],
): string | null {
  if (item.type !== "tool_call" || readDaemonTool(item, readMcpTool(item)) !== "create_agent") {
    return null;
  }
  const input = toolInput(item);
  if (!inputLine(input, "title")) return null;
  const provider = inputLine(input, "provider");
  const separateModel = createThreadModel(input);
  if (!provider && !separateModel) return null;
  const catalog = catalogFor(inputLine(input, "serverId"));
  const parsed = parseProviderModel(provider || separateModel);
  const combinedModel =
    !provider &&
    parsed?.model &&
    catalog.some((entry) => entry.harnessId === parsed.provider) &&
    !catalog.some((entry) => entry.models.some((candidate) => candidate.id === separateModel));
  const target = provider || combinedModel ? parsed : null;
  const harness = target?.provider;
  const model = target?.model || separateModel;
  const parentHarnessByAccountId = new Map<string, string>();
  for (const entry of catalog) {
    if (entry.parentHarnessId) parentHarnessByAccountId.set(entry.harnessId, entry.parentHarnessId);
  }
  const matches = catalog.filter((entry) =>
    entry.models.some((candidate) => candidate.id === model),
  );
  const bases = new Set(
    matches.map((entry) => (entry.parentHarnessId || entry.harnessId).trim().toLowerCase()),
  );
  const id = harness ?? (bases.size === 1 ? matches[0]?.harnessId : null);
  if (!id) return model || null;
  const label = resolveModelLabel(catalog, id, model || null, { parentHarnessByAccountId });
  if (!harness || !model) return label;
  const ambiguous =
    bases.size > 1 || shouldShowHarnessPrefix(model, harness, parentHarnessByAccountId, catalog);
  if (!ambiguous) return label;
  return [resolveModelLabel(catalog, harness, null, { parentHarnessByAccountId }), label].join(" ");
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

function terminalOpenTarget(input: Detail | null): ToolTarget {
  const name = firstLine(readText(input?.name));
  if (name) return { target: name };
  const cwd = readText(input?.cwd);
  if (!cwd) return { target: "" };
  return {
    target: fileBaseName(cwd),
    targetKind: "path",
  };
}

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
      return verbPair("createFolder");
    case "rename":
      return verbPair("renameFolder");
    case "delete":
      return verbPair("deleteFolder");
    default:
      return verbPair("manageFolder");
  }
}

const REN_TOOLS: Record<string, DaemonToolSpec> = {
  start_swarm: {
    verbs: verbPair("startSwarm"),
    icon: "plan",
    target: (input) => inputLine(input, "name"),
  },
  run_workflow: {
    verbs: (input) => (input?.validateOnly ? verbPair("checkWorkflow") : verbPair("runWorkflow")),
    icon: "plan",
    target: namedTarget,
  },
  workflow_status: { verbs: verbPair("checkWorkflow"), icon: "plan" },
  workflow_history: { verbs: verbPair("readWorkflow"), icon: "read" },
  stop_workflow: { verbs: verbPair("stopWorkflow"), icon: "plan" },
  list_workflows: { verbs: verbPair("listWorkflows"), icon: "catalog" },
  render_visual: {
    verbs: verbPair("renderVisual"),
    icon: "visual",
    target: (input) => firstLine(readText(input?.title)),
  },
  visual_guide: { verbs: verbPair("readVisualGuide"), icon: "visual_guide" },
  send_agent_prompt: {
    verbs: verbPair("messageThread"),
    icon: "message",
    target: resolveThreadTarget,
  },
  create_agent: {
    verbs: (input) =>
      createsDetachedThread(input) ? verbPair("startThread") : verbPair("startSubagent"),
    icon: (input) => (createsDetachedThread(input) ? "thread" : "subagent"),
    action: (input) => (createsDetachedThread(input) ? undefined : "subagent"),
    target: createThreadTarget,
    tag: createThreadTag,
  },
  get_agent_status: {
    verbs: verbPair("checkThread"),
    icon: "subagent",
    target: resolveThreadTarget,
  },
  get_agent_activity: {
    verbs: verbPair("readActivity"),
    icon: "subagent",
    target: resolveThreadTarget,
  },
  list_agents: { verbs: verbPair("listThreads"), icon: "subagent" },
  subscribe_agent: { verbs: verbPair("subscribe"), icon: "subagent", target: resolveThreadTarget },
  unsubscribe_agent: {
    verbs: verbPair("unsubscribe"),
    icon: "subagent",
    target: resolveThreadTarget,
  },
  list_agent_subscriptions: { verbs: verbPair("listSubscriptions"), icon: "subagent" },
  archive_agent: {
    verbs: verbPair("archiveThread"),
    icon: "subagent",
    target: resolveThreadTarget,
  },
  cancel_agent: { verbs: verbPair("stopThread"), icon: "subagent", target: resolveThreadTarget },
  kill_agent: { verbs: verbPair("stopThread"), icon: "subagent", target: resolveThreadTarget },
  update_agent: { verbs: verbPair("updateThread"), icon: "subagent", target: resolveThreadTarget },
  set_agent_mode: {
    verbs: verbPair("updateThread"),
    icon: "subagent",
    target: resolveThreadTarget,
  },
  create_workspace: {
    verbs: (input) =>
      isLocalIsolation(input) ? verbPair("openLocation") : verbPair("createWorktree"),
    icon: "worktree_setup",
    target: createWorktreeTarget,
  },
  archive_workspace: {
    verbs: verbPair("archiveWorktree"),
    icon: "worktree_setup",
    target: friendlyWorktreeName,
  },
  update_workspace: {
    verbs: verbPair("updateWorktree"),
    icon: "worktree_setup",
    target: friendlyWorktreeName,
  },
  list_workspaces: { verbs: verbPair("listWorktrees"), icon: "worktree_setup" },
  inspect_workspace: {
    verbs: verbPair("inspectWorktree"),
    icon: "worktree_setup",
    target: friendlyWorktreeName,
  },
  create_terminal: {
    verbs: verbPair("openTerminal"),
    icon: "terminal",
    target: terminalOpenTarget,
  },
  send_terminal_keys: { verbs: verbPair("sendTerminal"), icon: "terminal" },
  capture_terminal: { verbs: verbPair("captureTerminal"), icon: "terminal" },
  kill_terminal: { verbs: verbPair("closeTerminal"), icon: "terminal" },
  list_terminals: { verbs: verbPair("listTerminals"), icon: "terminal" },
  create_schedule: { verbs: verbPair("createSchedule"), icon: "schedule", target: namedTarget },
  update_schedule: { verbs: verbPair("updateSchedule"), icon: "schedule", target: namedTarget },
  pause_schedule: { verbs: verbPair("pauseSchedule"), icon: "schedule", target: namedTarget },
  resume_schedule: { verbs: verbPair("resumeSchedule"), icon: "schedule", target: namedTarget },
  delete_schedule: { verbs: verbPair("deleteSchedule"), icon: "schedule", target: namedTarget },
  run_schedule_once: { verbs: verbPair("runSchedule"), icon: "schedule", target: namedTarget },
  list_schedules: { verbs: verbPair("listSchedules"), icon: "schedule" },
  inspect_schedule: { verbs: verbPair("inspectSchedule"), icon: "schedule", target: namedTarget },
  schedule_logs: { verbs: verbPair("readScheduleLogs"), icon: "schedule", target: namedTarget },
  create_heartbeat: { verbs: verbPair("createHeartbeat"), icon: "heartbeat", target: namedTarget },
  delete_heartbeat: { verbs: verbPair("deleteHeartbeat"), icon: "heartbeat" },
  respond_to_permission: {
    verbs: verbPair("answerPrompt"),
    icon: "permission",
    target: resolveThreadTarget,
  },
  list_pending_permissions: { verbs: verbPair("checkPrompts"), icon: "permission" },
  list_providers: { verbs: verbPair("listHarnesses"), icon: "catalog" },
  inspect_provider: { verbs: verbPair("inspectHarness"), icon: "catalog" },
  list_models: { verbs: verbPair("listModels"), icon: "catalog" },
  list_profiles: { verbs: verbPair("listProfiles"), icon: "catalog" },
  list_hosts: { verbs: verbPair("listHosts"), icon: "catalog" },
  watch_pull_request: {
    verbs: singleVerb("timeline.tool.verb.watch.running"),
    icon: "watch",
    target: pullRequestsTarget,
  },
  stop_pull_request_watch: {
    verbs: verbPair("stopWatch"),
    icon: "watch",
    target: (input) => pullRequestLabel(readText(input?.pr)),
  },
  list_pull_request_watches: { verbs: verbPair("listWatches"), icon: "watch" },
  get_sidebar: { verbs: verbPair("readSidebar"), icon: "catalog" },
  organize_thread: {
    verbs: verbPair("organizeThread"),
    icon: "catalog",
    target: (input, threadNames) => resolveThreadTarget(input, threadNames, "threadId"),
  },
  manage_folder: {
    verbs: manageFolderVerbs,
    icon: "catalog",
    target: (input) => firstLine(readText(input?.name) || readText(input?.folder)),
  },
};

function readDaemonTool(
  item: Pick<ToolItem, "name" | "mcp">,
  mcp: McpToolRef | null,
): string | null {
  if (mcp) return mcp.server === "ren" ? mcp.tool : null;
  const tool = REN_NAME.exec(item.name)?.[1];
  return tool && Object.prototype.hasOwnProperty.call(REN_TOOLS, tool) ? tool : null;
}

function runOutput(raw: unknown) {
  const value = asRecord(raw)?.output ?? raw;
  const output = asRecord(value);
  const result = asRecord(output?.structuredContent) ?? output;
  if (typeof result?.runId === "string") return result;
  const blocks = output?.content ?? value;
  const text = Array.isArray(blocks) ? asRecord(blocks[0])?.text : blocks;
  if (typeof text !== "string") return null;
  try {
    return asRecord(JSON.parse(text.slice(text.indexOf("{"))));
  } catch {
    return null;
  }
}

function launchHost(result: Record<string, unknown> | null, input: Record<string, unknown> | null) {
  const serverId = readText(result?.serverId).trim() || readText(input?.serverId).trim();
  return serverId ? { serverId } : {};
}

export function swarmLaunch(item: TimelineItem) {
  if (
    item.type !== "tool_call" ||
    item.status !== "completed" ||
    item.detail.type !== "unknown" ||
    readDaemonTool(item, readMcpTool(item)) !== "start_swarm"
  )
    return undefined;
  const result = runOutput(item.detail.output);
  const runId = readText(result?.runId).trim();
  if (!runId) return undefined;
  const input = asRecord(item.detail.input);
  return {
    runId,
    ...launchHost(result, input),
    name: readText(result?.name) || inputLine(input, "name"),
  };
}

export function workflowLaunch(item: TimelineItem) {
  if (
    item.type !== "tool_call" ||
    item.status !== "completed" ||
    item.detail.type !== "unknown" ||
    readDaemonTool(item, readMcpTool(item)) !== "run_workflow"
  )
    return undefined;
  const input = asRecord(item.detail.input);
  if (input?.validateOnly) return undefined;
  const result = runOutput(item.detail.output);
  if (typeof result?.runId !== "string" || !result.runId) return undefined;
  return {
    runId: result.runId,
    ...launchHost(result, input),
    title: readText(result.title) || inputLine(input, "title"),
    name: readText(result.name) || inputLine(input, "name"),
    description: readText(result.description),
    resumeRunId: readText(result.resumeRunId) || inputLine(input, "resumeRunId"),
  };
}

export function describeDaemonTool(
  item: ToolItem,
  threadNames?: ReadonlyMap<string, string>,
  mcp: McpToolRef | null = readMcpTool(item),
): ToolDescription | null {
  const tool = readDaemonTool(item, mcp);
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
  return describeToolSpec(spec, toolInput(item), threadNames);
}
