import { t } from "../i18n/runtime";
import { asRecord } from "@ren/protocol/ren/records";
import type { TimelineItem } from "./timeline";
import {
  cleanCommand,
  describeToolSpec,
  firstLine,
  formatHost,
  INLINE_URL,
  inputLine,
  MCP_NAME,
  readMcpTool,
  readText,
  singleVerb,
  translateToolVerbs,
  verbPair,
  type Detail,
  type McpToolRef,
  type ToolDescription,
  type ToolSpec,
  type ToolVerbKeys,
} from "./toolMeta";

interface NativeToolSpec extends ToolSpec<Detail> {
  details?: readonly string[];
}

const WEB_SEARCH_NAMES = new Set(["web_search", "search_web", "websearch"]);
const TASK_SUMMARY = /^Background command "(.+)" (?:completed|failed|was)\b/;
const TASK_STATUS_ONLY = /^Background task \w+$/;
const SCHEDULE_FIRED = /^Schedule\s+(?:"([^"]+)"\s+)?fired\b/i;

const noteLine = (detail: Detail): string => inputLine(detail, "label", "text");

function hostTarget(input: Detail | null): string {
  const url = inputLine(input, "url");
  return url && !INLINE_URL.test(url) ? formatHost(url) : "";
}

function heartbeatTarget(detail: Detail): string {
  const fired = SCHEDULE_FIRED.exec(readText(detail.text).trim());
  return fired ? (fired.at(1) ?? "") : noteLine(detail);
}

function backgroundTaskTarget(detail: Detail): string {
  const line = noteLine(detail);
  if (TASK_STATUS_ONLY.test(line)) return "";
  return cleanCommand(TASK_SUMMARY.exec(line)?.[1] ?? line);
}

function checklistTarget(input: Detail | null): string {
  const steps = (Array.isArray(input?.steps) ? input.steps : []).map(asRecord);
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
    const [, server, tool] = MCP_NAME.exec(name) ?? [];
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
      return verbPair("checkTask");
    case "kill":
      return verbPair("stopTask");
    case "list":
      return verbPair("listTasks");
    case "send_input":
      return verbPair("sendTask");
    default:
      return verbPair("manageTask");
  }
}

function manageSubagentsVerbs(input: Detail | null): ToolVerbKeys {
  const threadIds = input?.ConversationIds;
  switch (input?.Action) {
    case "list":
      return verbPair("listSubagents");
    case "kill":
    case "kill_all":
      return Array.isArray(threadIds) && threadIds.length === 1
        ? verbPair("stopSubagent")
        : verbPair("stopSubagents");
    default:
      return verbPair("manageSubagents");
  }
}

const SKILL_TOOL: NativeToolSpec = {
  details: ["plain_text", "unknown"],
  verbs: verbPair("loadSkill"),
  icon: "visual_guide",
  target: (input, detail) => inputLine(detail, "label") || inputLine(input, "id", "name", "skill"),
};

const NATIVE_TOOLS: Record<string, NativeToolSpec> = {
  task_notification: {
    details: ["plain_text"],
    verbs: singleVerb("timeline.tool.verb.backgroundTask"),
    icon: "terminal",
    target: (_input, detail) => ({ target: backgroundTaskTarget(detail), targetKind: "code" }),
  },
  terminal: {
    details: ["plain_text"],
    verbs: verbPair("run"),
    icon: "terminal",
    action: "command",
    target: (_input, detail) => ({
      target: firstLine(cleanCommand(readText(detail.label) || readText(detail.text))),
      targetKind: "code",
    }),
  },
  update_steps: {
    details: ["unknown"],
    verbs: verbPair("updateChecklist"),
    icon: "plan",
    target: checklistTarget,
  },
  manage_task: { details: ["unknown"], verbs: manageTaskVerbs, icon: "terminal" },
  TaskStop: { details: ["unknown"], verbs: verbPair("stopTask"), icon: "terminal" },
  ToolSearch: {
    details: ["unknown"],
    verbs: verbPair("loadTools"),
    icon: "search",
    target: loadedToolsTarget,
  },
  Skill: SKILL_TOOL,
  skill: SKILL_TOOL,
  advisor: { details: ["unknown"], verbs: verbPair("consultAdvisor"), icon: "thought" },
  heartbeat: {
    details: ["plain_text"],
    verbs: singleVerb("timeline.tool.verb.heartbeat"),
    icon: "heartbeat",
    target: (_input, detail) => heartbeatTarget(detail),
  },
  invoke_subagent: {
    details: ["unknown"],
    verbs: verbPair("subagent"),
    icon: "subagent",
    action: "subagent",
    target: (input) => inputLine(input, "Role", "TypeName"),
  },
  Agent: {
    details: ["unknown"],
    verbs: verbPair("subagent"),
    icon: "subagent",
    action: "subagent",
    target: (input) => inputLine(input, "description", "subagent_type"),
  },
  manage_subagents: { details: ["unknown"], verbs: manageSubagentsVerbs, icon: "subagent" },
  image_generation: {
    verbs: verbPair("imageGeneration"),
    icon: "image",
    target: (input) => inputLine(input, "prompt"),
  },
};

const WEB_FETCH: ToolSpec<Detail> = {
  verbs: verbPair("fetch"),
  icon: "web",
  action: "fetch",
  target: hostTarget,
};

function webSearchQuery(item: TimelineItem): string | null {
  const { detail } = item;
  if (!detail) return null;
  const isWebSearch = (name: unknown) => WEB_SEARCH_NAMES.has(readText(name).toLowerCase());
  if (detail.type === "search") {
    return isWebSearch(detail.toolName) || isWebSearch(item.name)
      ? inputLine(detail, "query", "pattern")
      : null;
  }
  return detail.type === "unknown" && isWebSearch(item.name)
    ? inputLine(asRecord(detail.input), "query")
    : null;
}

export function describeKnownTool(
  item: TimelineItem,
  mcp: McpToolRef | null = readMcpTool(item),
): ToolDescription | null {
  if (item.type !== "tool_call" || mcp) return null;
  const query = webSearchQuery(item);
  if (query !== null) {
    return {
      verbs: translateToolVerbs(verbPair("searchWeb")),
      target: query,
      targetKind: "text",
      icon: "web",
      action: "web",
    };
  }
  const detail = item.detail ?? {};
  const name = item.name ?? "";
  const detailType = readText(detail.type);
  if (detailType === "unknown" && name.toLowerCase() === "webfetch") {
    return describeToolSpec(WEB_FETCH, asRecord(detail.input), detail);
  }
  const native = Object.hasOwn(NATIVE_TOOLS, name) ? NATIVE_TOOLS[name] : null;
  if (!native || (native.details && !native.details.includes(detailType))) return null;
  return describeToolSpec(native, asRecord(detail.input), detail);
}
