import { firstLine, humanizeName, readMcpTool, readText } from "./daemonTools";
import { fileBaseName } from "../links";
import { describeKnownTool, formatHost, INLINE_URL } from "./knownTools";
import { ensureEllipsis, truncateText } from "./labelText";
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
  action?: StepAction;
  tag?: string;
  live?: string;
}

const MCP_ARGUMENT_MAX = 80;

export const PROXIED_MCP_COMMAND = /^MCP Tool (\S+)$/;

const ACTION_BY_TOOL_NAME = new Map<string, StepAction>([
  ["Read", "read"],
  ["read", "read"],
  ["Subagent", "subagent"],
  ["subagent", "subagent"],
]);

function liveCommand(command: string): string {
  const collapsed = command.replace(/\s+/g, " ").trim();
  const stripped = collapsed.replace(/^cd\s+\S+\s*&&\s*/i, "");
  return truncateText(stripped || collapsed, 36);
}

function describeDetail(item: TimelineItem): ToolDescription {
  const detail = item.detail ?? {};
  const raw = (key: string): string => {
    const value = detail[key];
    return typeof value === "string" ? value : "";
  };
  const liveName = `Running ${item.name ?? "tool"}…`;
  const file = (verbs: ToolVerbs, action: "edit" | "read"): ToolDescription => {
    const path = raw("filePath");
    return {
      verbs,
      target: fileBaseName(readText(path)),
      targetKind: "path",
      icon: action,
      action,
      live: path ? ensureEllipsis(`${verbs[1]} ${truncateText(fileBaseName(path), 32)}`) : liveName,
    };
  };
  const named = (target: string, live = liveName): ToolDescription => {
    const name = humanizeName(item.name ?? "");
    return {
      verbs: [name, name],
      target,
      targetKind: "text",
      icon: "mcp",
      action: ACTION_BY_TOOL_NAME.get(item.name ?? ""),
      live,
    };
  };

  switch (detail.type) {
    case "shell": {
      const command = raw("command");
      const live = command ? ensureEllipsis(`Running ${liveCommand(command)}`) : "Running command…";
      const proxied = PROXIED_MCP_COMMAND.exec(readText(command));
      return proxied
        ? { verbs: ["Used", "Using"], target: proxied[1], targetKind: "text", icon: "mcp", live }
        : {
            verbs: ["Ran", "Running"],
            target: firstLine(readText(command)),
            targetKind: "code",
            icon: "terminal",
            action: "command",
            live,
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
        live: query ? ensureEllipsis(`Searching “${truncateText(query, 28)}”`) : "Searching files…",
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
        live: url
          ? ensureEllipsis(`Fetching ${truncateText(formatHost(url), 32)}`)
          : "Fetching URL…",
      };
    }
    case "sub_agent": {
      const description = raw("description").trim();
      const kind = raw("subAgentType").trim();
      const live = description
        ? `Waiting on ${truncateText(description, 32)}`
        : `Running ${truncateText(kind, 28) || "subagent"}`;
      return {
        verbs: ["Subagent", "Subagent"],
        target: firstLine(readText(detail.description)),
        targetKind: "text",
        icon: "subagent",
        action: "subagent",
        live: ensureEllipsis(live),
      };
    }
    case "worktree_setup": {
      const branch = raw("branchName");
      return {
        verbs: ["Set up worktree", "Setting up worktree"],
        target: readText(branch),
        targetKind: "text",
        icon: "worktree_setup",
        live: branch
          ? ensureEllipsis(`Setting up ${truncateText(branch, 28)}`)
          : "Setting up worktree…",
      };
    }
    case "plan":
      return {
        verbs: ["Planned", "Planning"],
        target: firstLine(readText(detail.text)),
        targetKind: "text",
        icon: "plan",
        live: "Planning…",
      };
    case "plain_text": {
      const label = raw("label").trim() || raw("text").trim();
      return named(
        firstLine(readText(detail.label) || readText(detail.text)),
        label ? ensureEllipsis(truncateText(label, 38)) : undefined,
      );
    }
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

export function formatLiveLabel({ verbs, target, live }: ToolDescription): string {
  return live ?? ensureEllipsis(target ? `${verbs[1]} ${truncateText(target, 32)}` : verbs[1]);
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
      live: "Generating image…",
    };
  }
  return describeDetail(item);
}
