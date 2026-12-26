import { t } from "../i18n/runtime";
import {
  describeDaemonTool,
  firstLine,
  readMcpTool,
  readText,
  translateToolVerbs,
  type ToolVerbKeys,
} from "./daemonTools";
import type { TimelineItem } from "./timeline";
import type { StepAction, StepIconKind, ToolDescription } from "./toolDescription";
import { readRecord } from "../records";

type Detail = Record<string, unknown>;

interface KnownToolTarget {
  target: string;
  targetKind?: ToolDescription["targetKind"];
}

interface KnownToolSpec {
  verbs: ToolVerbKeys | ((input: Detail | null) => ToolVerbKeys);
  icon: StepIconKind;
  action?: StepAction;
  target?: (input: Detail | null, detail: Detail) => string | KnownToolTarget;
}

interface NativeToolSpec extends KnownToolSpec {
  details: readonly string[];
}

const MCP_TOOL_ENTRY = /^mcp__(.+?)__(.+)$/;
const WEB_SEARCH_NAMES = new Set(["web_search", "search_web", "websearch"]);
const COMMAND_CLUTTER =
  /^(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;|\r?\n)\s*|timeout\s+(?:-k\s+\S+\s+)?\d+[smhd]?\s+)+/i;
const TASK_SUMMARY = /^Background command "(.+)" (?:completed|failed|was)\b/;
const TASK_STATUS_ONLY = /^Background task \w+$/;
const SCHEDULE_FIRED = /^Schedule\s+(?:"([^"]+)"\s+)?fired\b/i;
export const INLINE_URL = /^(?:data|javascript):/i;

const inputLine = (input: Detail | null, ...keys: string[]): string => {
  for (const key of keys) {
    const line = firstLine(readText(input?.[key]));
    if (line) return line;
  }
  return "";
};

const noteLine = (detail: Detail): string => inputLine(detail, "label", "text");

export function formatHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}

function hostTarget(input: Detail | null): string {
  const url = inputLine(input, "url");
  return url && !INLINE_URL.test(url) ? formatHost(url) : "";
}

function heartbeatTarget(detail: Detail): string {
  const fired = SCHEDULE_FIRED.exec(readText(detail.text).trim());
  return fired ? (fired.at(1) ?? "") : noteLine(detail);
}

export function cleanCommand(line: string): string {
  const trimmed = line.trim();
  return trimmed.replace(COMMAND_CLUTTER, "").trim() || trimmed;
}

function backgroundTaskTarget(detail: Detail): string {
  const line = noteLine(detail);
  if (TASK_STATUS_ONLY.test(line)) return "";
  return cleanCommand(TASK_SUMMARY.exec(line)?.[1] ?? line);
}

function checklistTarget(input: Detail | null): string {
  const steps = (Array.isArray(input?.steps) ? input.steps : []).map(readRecord);
  if (steps.length === 0) return "";
  const done = steps.filter((step) => step?.status === "done");
  const current =
    steps.find((step) => step?.status === "in_progress") ??
    done[done.length - 1] ??
    steps[0] ??
    null;
  const title = inputLine(current, "title");
  const progress = `${done.length}/${steps.length}`;
  return title && done.length < steps.length
    ? t("timeline.tool.checklistProgress", { title, progress })
    : t("timeline.tool.checklistDone", { progress });
}

function loadedToolsTarget(input: Detail | null): string {
  const query = inputLine(input, "query");
  if (!/^select:/i.test(query)) return query;
  const names = new Set(
    query
      .slice("select:".length)
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );
  const servers = new Set<string>();
  const mcpTools: string[] = [];
  const otherTools: string[] = [];
  for (const name of names) {
    const [, server, tool] = MCP_TOOL_ENTRY.exec(name) ?? [];
    if (server && tool !== undefined) {
      servers.add(server);
      mcpTools.push(tool);
    } else {
      otherTools.push(name);
    }
  }
  const serverNames = [...servers].join(", ");
  const mcpSummary =
    mcpTools.length === 1
      ? `${serverNames}: ${mcpTools[0]}`
      : t("timeline.tool.loadedMcpTools", { servers: serverNames, count: mcpTools.length });
  return [...(mcpTools.length > 0 ? [mcpSummary] : []), ...otherTools].join(", ");
}

function manageTaskVerbs(input: Detail | null): ToolVerbKeys {
  switch (input?.Action) {
    case "status":
      return ["timeline.tool.verb.checkTask.done", "timeline.tool.verb.checkTask.running"];
    case "kill":
      return ["timeline.tool.verb.stopTask.done", "timeline.tool.verb.stopTask.running"];
    case "list":
      return ["timeline.tool.verb.listTasks.done", "timeline.tool.verb.listTasks.running"];
    case "send_input":
      return ["timeline.tool.verb.sendTask.done", "timeline.tool.verb.sendTask.running"];
    default:
      return ["timeline.tool.verb.manageTask.done", "timeline.tool.verb.manageTask.running"];
  }
}

function manageSubagentsVerbs(input: Detail | null): ToolVerbKeys {
  const ids = input?.ConversationIds;
  switch (input?.Action) {
    case "list":
      return ["timeline.tool.verb.listSubagents.done", "timeline.tool.verb.listSubagents.running"];
    case "kill":
    case "kill_all":
      return Array.isArray(ids) && ids.length === 1
        ? ["timeline.tool.verb.stopSubagent.done", "timeline.tool.verb.stopSubagent.running"]
        : ["timeline.tool.verb.stopSubagents.done", "timeline.tool.verb.stopSubagents.running"];
    default:
      return [
        "timeline.tool.verb.manageSubagents.done",
        "timeline.tool.verb.manageSubagents.running",
      ];
  }
}

const SKILL_TOOL: NativeToolSpec = {
  details: ["plain_text", "unknown"],
  verbs: ["timeline.tool.verb.loadSkill.done", "timeline.tool.verb.loadSkill.running"],
  icon: "visual_guide",
  target: (input, detail) => inputLine(detail, "label") || inputLine(input, "id", "name", "skill"),
};

const NATIVE_TOOLS: Record<string, NativeToolSpec> = {
  task_notification: {
    details: ["plain_text"],
    verbs: ["timeline.tool.verb.backgroundTask", "timeline.tool.verb.backgroundTask"],
    icon: "terminal",
    target: (_input, detail) => ({ target: backgroundTaskTarget(detail), targetKind: "code" }),
  },
  terminal: {
    details: ["plain_text"],
    verbs: ["timeline.tool.verb.run.done", "timeline.tool.verb.run.running"],
    icon: "terminal",
    action: "command",
    target: (_input, detail) => ({
      target: firstLine(cleanCommand(readText(detail.label) || readText(detail.text))),
      targetKind: "code",
    }),
  },
  update_steps: {
    details: ["unknown"],
    verbs: [
      "timeline.tool.verb.updateChecklist.done",
      "timeline.tool.verb.updateChecklist.running",
    ],
    icon: "plan",
    target: checklistTarget,
  },
  manage_task: { details: ["unknown"], verbs: manageTaskVerbs, icon: "terminal" },
  TaskStop: {
    details: ["unknown"],
    verbs: ["timeline.tool.verb.stopTask.done", "timeline.tool.verb.stopTask.running"],
    icon: "terminal",
  },
  ToolSearch: {
    details: ["unknown"],
    verbs: ["timeline.tool.verb.loadTools.done", "timeline.tool.verb.loadTools.running"],
    icon: "search",
    target: loadedToolsTarget,
  },
  Skill: SKILL_TOOL,
  skill: SKILL_TOOL,
  advisor: {
    details: ["unknown"],
    verbs: ["timeline.tool.verb.consultAdvisor.done", "timeline.tool.verb.consultAdvisor.running"],
    icon: "thought",
  },
  heartbeat: {
    details: ["plain_text"],
    verbs: ["timeline.tool.verb.heartbeat", "timeline.tool.verb.heartbeat"],
    icon: "heartbeat",
    target: (_input, detail) => heartbeatTarget(detail),
  },
  invoke_subagent: {
    details: ["unknown"],
    verbs: ["timeline.tool.verb.subagent.done", "timeline.tool.verb.subagent.running"],
    icon: "subagent",
    action: "subagent",
    target: (input) => inputLine(input, "Role", "TypeName"),
  },
  Agent: {
    details: ["unknown"],
    verbs: ["timeline.tool.verb.subagent.done", "timeline.tool.verb.subagent.running"],
    icon: "subagent",
    action: "subagent",
    target: (input) => inputLine(input, "description", "subagent_type"),
  },
  manage_subagents: { details: ["unknown"], verbs: manageSubagentsVerbs, icon: "subagent" },
};

const WEB_FETCH: KnownToolSpec = {
  verbs: ["timeline.tool.verb.fetch.done", "timeline.tool.verb.fetch.running"],
  icon: "web",
  action: "fetch",
  target: hostTarget,
};

function describeSpec(spec: KnownToolSpec, detail: Detail): ToolDescription {
  const input = readRecord(detail.input);
  const raw = spec.target?.(input, detail) ?? "";
  const target = typeof raw === "string" ? { target: raw } : raw;
  const verbKeys = typeof spec.verbs === "function" ? spec.verbs(input) : spec.verbs;
  return {
    targetKind: "text",
    ...target,
    verbs: translateToolVerbs(verbKeys),
    icon: spec.icon,
    action: spec.action,
  };
}

function webSearchQuery(item: TimelineItem): string | null {
  const { detail } = item;
  if (item.type !== "tool_call" || !detail || readMcpTool(item)) return null;
  const isWebSearch = (name: unknown) => WEB_SEARCH_NAMES.has(readText(name).toLowerCase());
  if (detail.type === "search") {
    return isWebSearch(detail.toolName) || isWebSearch(item.name)
      ? inputLine(detail, "query", "pattern")
      : null;
  }
  return detail.type === "unknown" && isWebSearch(item.name)
    ? inputLine(readRecord(detail.input), "query")
    : null;
}

export function describeKnownTool(
  item: TimelineItem,
  threadNames?: ReadonlyMap<string, string>,
): ToolDescription | null {
  if (item.type !== "tool_call") return null;
  const daemon = describeDaemonTool(item, threadNames);
  if (daemon) return daemon;
  const detail = item.detail ?? {};
  if (readMcpTool(item)) return null;
  const query = webSearchQuery(item);
  if (query !== null) {
    return {
      verbs: [t("timeline.tool.verb.searchWeb.done"), t("timeline.tool.verb.searchWeb.running")],
      target: query,
      targetKind: "text",
      icon: "web",
      action: "web",
    };
  }
  const name = item.name ?? "";
  const detailType = readText(detail.type);
  if (detailType === "unknown" && name.toLowerCase() === "webfetch")
    return describeSpec(WEB_FETCH, detail);
  const native = Object.hasOwn(NATIVE_TOOLS, name) ? NATIVE_TOOLS[name] : null;
  return native?.details.includes(detailType) ? describeSpec(native, detail) : null;
}
