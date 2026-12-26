import { t } from "../i18n/runtime";
import { firstLine, humanizeName, readMcpTool, readText } from "./daemonTools";
import { fileBaseName } from "../links";
import { cleanCommand, describeKnownTool, formatHost, INLINE_URL } from "./knownTools";
import { isUuid, type TimelineItem } from "./timeline";
import { readRecord } from "../records";

export type StepAction = "edit" | "command" | "subagent" | "web" | "fetch" | "read" | "search";

export type StepIconKind =
  | "thought"
  | "read"
  | "edit"
  | "terminal"
  | "search"
  | "web"
  | "subagent"
  | "thread"
  | "message"
  | "visual"
  | "visual_guide"
  | "image"
  | "plan"
  | "worktree_setup"
  | "schedule"
  | "heartbeat"
  | "permission"
  | "catalog"
  | "watch"
  | "wait"
  | "mcp";

export type ToolVerbs = [done: string, running: string];

export interface ToolDescription {
  verbs: ToolVerbs;
  target: string;
  targetKind: "path" | "code" | "text";
  icon: StepIconKind;
  action?: StepAction | undefined;
  tag?: string | undefined;
}

const MCP_ARGUMENT_MAX = 80;

export const PROXIED_MCP_COMMAND = /^MCP Tool (\S+)$/;

const ACTION_BY_TOOL_NAME = new Map<string, StepAction>([
  ["Read", "read"],
  ["read", "read"],
  ["Subagent", "subagent"],
  ["subagent", "subagent"],
]);

function describeDetail(item: TimelineItem): ToolDescription {
  const detail = item.detail ?? {};
  const raw = (key: string): string => {
    const value = detail[key];
    return typeof value === "string" ? value : "";
  };
  const file = (verbs: ToolVerbs, action: "edit" | "read"): ToolDescription => {
    const path = raw("filePath");
    return {
      verbs,
      target: fileBaseName(readText(path)),
      targetKind: "path",
      icon: action,
      action,
    };
  };
  const named = (target: string): ToolDescription => {
    const name = humanizeName(item.name ?? "");
    return {
      verbs: [name, name],
      target,
      targetKind: "text",
      icon: "mcp",
      action: ACTION_BY_TOOL_NAME.get(item.name ?? ""),
    };
  };

  switch (detail.type) {
    case "shell": {
      const command = readText(detail.command);
      const proxied = PROXIED_MCP_COMMAND.exec(command);
      if (proxied?.[1]) {
        return {
          verbs: [t("timeline.tool.verb.use.done"), t("timeline.tool.verb.use.running")],
          target: proxied[1],
          targetKind: "text",
          icon: "mcp",
        };
      }
      const cleaned = firstLine(cleanCommand(command));
      return {
        verbs: [t("timeline.tool.verb.run.done"), t("timeline.tool.verb.run.running")],
        target: cleaned,
        targetKind: "code",
        icon: "terminal",
        action: "command",
      };
    }
    case "edit":
      return file(
        [t("timeline.tool.verb.edit.done"), t("timeline.tool.verb.edit.running")],
        "edit",
      );
    case "write":
      return file(
        [t("timeline.tool.verb.write.done"), t("timeline.tool.verb.write.running")],
        "edit",
      );
    case "read":
      return file(
        [t("timeline.tool.verb.read.done"), t("timeline.tool.verb.read.running")],
        "read",
      );
    case "search": {
      const query = raw("query");
      return {
        verbs:
          detail.toolName === "glob"
            ? [t("timeline.tool.verb.findFiles.done"), t("timeline.tool.verb.findFiles.running")]
            : [t("timeline.tool.verb.search.done"), t("timeline.tool.verb.search.running")],
        target: firstLine(readText(query)),
        targetKind: "text",
        icon: "search",
        action: "search",
      };
    }
    case "fetch": {
      const url = raw("url");
      return {
        verbs: [t("timeline.tool.verb.fetch.done"), t("timeline.tool.verb.fetch.running")],
        target: readText(url),
        targetKind: "text",
        icon: "web",
        action: "fetch",
      };
    }
    case "sub_agent":
      return {
        verbs: [t("timeline.tool.verb.subagent.done"), t("timeline.tool.verb.subagent.done")],
        target: firstLine(readText(detail.description)),
        targetKind: "text",
        icon: "subagent",
        action: "subagent",
      };
    case "worktree_setup":
      return {
        verbs: [
          t("timeline.tool.verb.setUpWorktree.done"),
          t("timeline.tool.verb.setUpWorktree.running"),
        ],
        target: readText(raw("branchName")),
        targetKind: "text",
        icon: "worktree_setup",
      };
    case "plan":
      return {
        verbs: [t("timeline.tool.verb.plan.done"), t("timeline.tool.verb.plan.running")],
        target: firstLine(readText(detail.text)),
        targetKind: "text",
        icon: "plan",
      };
    case "plain_text":
      return named(firstLine(readText(detail.label) || readText(detail.text)));
    default: {
      const values = Object.values(readRecord(detail.input) ?? {});
      const argument = values.find((value) => typeof value === "string" && value.trim());
      return named(firstLine(readText(argument)));
    }
  }
}

function mcpTarget(input: Record<string, unknown> | null): string {
  const argument = Object.values(input ?? {})
    .map(readText)
    .map(firstLine)
    .find(
      (text) => text && text.length <= MCP_ARGUMENT_MAX && !isUuid(text) && !INLINE_URL.test(text),
    );
  return argument ? formatHost(argument) : "";
}

export function describeTool(
  item: TimelineItem,
  threadNames?: ReadonlyMap<string, string>,
): ToolDescription {
  const known = describeKnownTool(item, threadNames);
  if (known) return known;
  const mcp = readMcpTool(item);
  if (mcp) {
    const name = humanizeName(mcp.tool);
    return {
      verbs: [name, name],
      target: mcpTarget(readRecord(item.detail?.input)),
      targetKind: "text",
      icon: "mcp",
      tag: mcp.server,
    };
  }
  if (item.name === "image_generation") {
    const prompt = readText(readRecord(item.detail?.input)?.prompt);
    return {
      verbs: [
        t("timeline.tool.verb.imageGeneration.done"),
        t("timeline.tool.verb.imageGeneration.running"),
      ],
      target: firstLine(prompt),
      targetKind: "text",
      icon: "image",
    };
  }
  return describeDetail(item);
}
