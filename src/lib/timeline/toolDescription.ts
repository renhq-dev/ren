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
          verbs: ["Used", "Using"],
          target: proxied[1],
          targetKind: "text",
          icon: "mcp",
        };
      }
      const cleaned = firstLine(cleanCommand(command));
      return {
        verbs: ["Ran", "Running"],
        target: cleaned,
        targetKind: "code",
        icon: "terminal",
        action: "command",
      };
    }
    case "edit":
      return file(["Edited", "Editing"], "edit");
    case "write":
      return file(["Wrote", "Writing"], "edit");
    case "read":
      return file(["Read", "Reading"], "read");
    case "search": {
      const query = raw("query");
      return {
        verbs:
          detail.toolName === "glob" ? ["Found files", "Finding files"] : ["Searched", "Searching"],
        target: firstLine(readText(query)),
        targetKind: "text",
        icon: "search",
        action: "search",
      };
    }
    case "fetch": {
      const url = raw("url");
      return {
        verbs: ["Fetched", "Fetching"],
        target: readText(url),
        targetKind: "text",
        icon: "web",
        action: "fetch",
      };
    }
    case "sub_agent":
      return {
        verbs: ["Subagent", "Subagent"],
        target: firstLine(readText(detail.description)),
        targetKind: "text",
        icon: "subagent",
        action: "subagent",
      };
    case "worktree_setup":
      return {
        verbs: ["Set up worktree", "Setting up worktree"],
        target: readText(raw("branchName")),
        targetKind: "text",
        icon: "worktree_setup",
      };
    case "plan":
      return {
        verbs: ["Planned", "Planning"],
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
      verbs: ["Image generation", "Generating image"],
      target: firstLine(prompt),
      targetKind: "text",
      icon: "image",
    };
  }
  return describeDetail(item);
}
