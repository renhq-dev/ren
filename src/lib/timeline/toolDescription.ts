import { fileBaseName } from "../links";
import { asRecord } from "@ren/protocol/ren/records";
import { describeDaemonTool } from "./daemonTools";
import { describeKnownTool } from "./knownTools";
import { isUuid, type TimelineItem } from "./timeline";
import {
  cleanCommand,
  firstLine,
  formatHost,
  humanizeName,
  INLINE_URL,
  readMcpTool,
  readText,
  singleVerb,
  translateToolVerbs,
  verbPair,
  type StepAction,
  type StepIconKind,
  type ToolDescription,
  type ToolVerbs,
} from "./toolMeta";

export type { StepAction, StepIconKind, ToolDescription };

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
          verbs: translateToolVerbs(verbPair("use")),
          target: proxied[1],
          targetKind: "text",
          icon: "mcp",
        };
      }
      const cleaned = firstLine(cleanCommand(command));
      return {
        verbs: translateToolVerbs(verbPair("run")),
        target: cleaned,
        targetKind: "code",
        icon: "terminal",
        action: "command",
      };
    }
    case "edit":
      return file(translateToolVerbs(verbPair("edit")), "edit");
    case "write":
      return file(translateToolVerbs(verbPair("write")), "edit");
    case "read":
      return file(translateToolVerbs(verbPair("read")), "read");
    case "search": {
      const query = raw("query");
      return {
        verbs: translateToolVerbs(
          detail.toolName === "glob" ? verbPair("findFiles") : verbPair("search"),
        ),
        target: firstLine(readText(query)),
        targetKind: "text",
        icon: "search",
        action: "search",
      };
    }
    case "fetch": {
      const url = raw("url");
      return {
        verbs: translateToolVerbs(verbPair("fetch")),
        target: readText(url),
        targetKind: "text",
        icon: "web",
        action: "fetch",
      };
    }
    case "sub_agent":
      return {
        verbs: translateToolVerbs(singleVerb("timeline.tool.verb.subagent.done")),
        target: firstLine(readText(detail.description)),
        targetKind: "text",
        icon: "subagent",
        action: "subagent",
      };
    case "worktree_setup":
      return {
        verbs: translateToolVerbs(verbPair("setUpWorktree")),
        target: readText(raw("branchName")),
        targetKind: "text",
        icon: "worktree_setup",
      };
    case "plan":
      return {
        verbs: translateToolVerbs(verbPair("plan")),
        target: firstLine(readText(detail.text)),
        targetKind: "text",
        icon: "plan",
      };
    case "plain_text":
      return named(firstLine(readText(detail.label) || readText(detail.text)));
    default: {
      const values = Object.values(asRecord(detail.input) ?? {});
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
  const mcp = readMcpTool(item);
  const daemon = describeDaemonTool(item, threadNames, mcp);
  if (daemon) return daemon;
  if (mcp) {
    const name = humanizeName(mcp.tool);
    return {
      verbs: [name, name],
      target: mcpTarget(asRecord(item.detail?.input)),
      targetKind: "text",
      icon: "mcp",
      tag: mcp.server,
    };
  }
  const known = describeKnownTool(item, mcp);
  if (known) return known;
  return describeDetail(item);
}
