import type { PlainMessageArgs, PlainMessageKey } from "../i18n/generated/types.ts";
import { t } from "../i18n/runtime";
import { asRecord } from "@ren/protocol/ren/records";
import type { ToolItem } from "./timeline";

export type Detail = Record<string, unknown>;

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

type ZeroParamToolKey = {
  [K in PlainMessageKey]: [PlainMessageArgs[K]] extends [never] ? K : never;
}[PlainMessageKey];

export type ToolVerbKeys = readonly [done: ZeroParamToolKey, running: ZeroParamToolKey];

type DoneVerbStem = {
  [K in ZeroParamToolKey]: K extends `timeline.tool.verb.${infer S}.done` ? S : never;
}[ZeroParamToolKey];

type RunningVerbStem = {
  [K in ZeroParamToolKey]: K extends `timeline.tool.verb.${infer S}.running` ? S : never;
}[ZeroParamToolKey];

type ToolVerbStem = DoneVerbStem & RunningVerbStem;

export function verbPair(stem: ToolVerbStem): ToolVerbKeys {
  return [
    `timeline.tool.verb.${stem}.done` as ZeroParamToolKey,
    `timeline.tool.verb.${stem}.running` as ZeroParamToolKey,
  ];
}

export function singleVerb(key: ZeroParamToolKey): ToolVerbKeys {
  return [key, key];
}

export function translateToolVerbs(keys: ToolVerbKeys): ToolVerbs {
  return [t(keys[0]), t(keys[1])];
}

export interface ToolTarget {
  target: string;
  targetKind?: ToolDescription["targetKind"];
}

export interface ToolSpec<Ctx = undefined> {
  verbs: ToolVerbKeys | ((input: Detail | null) => ToolVerbKeys);
  icon: StepIconKind | ((input: Detail | null) => StepIconKind);
  action?: StepAction | ((input: Detail | null) => StepAction | undefined);
  target?: (input: Detail | null, ctx: Ctx) => string | ToolTarget;
  tag?: (input: Detail | null) => string | null;
}

export function describeToolSpec<Ctx>(
  spec: ToolSpec<Ctx>,
  input: Detail | null,
  ctx: Ctx,
): ToolDescription {
  const raw = spec.target?.(input, ctx);
  const targetInfo: ToolTarget =
    typeof raw === "string" ? { target: raw } : (raw ?? { target: "" });
  const verbKeys = typeof spec.verbs === "function" ? spec.verbs(input) : spec.verbs;
  const icon = typeof spec.icon === "function" ? spec.icon(input) : spec.icon;
  const action = typeof spec.action === "function" ? spec.action(input) : spec.action;
  const tag = spec.tag?.(input);
  return {
    verbs: translateToolVerbs(verbKeys),
    target: targetInfo.target,
    targetKind: targetInfo.targetKind ?? "text",
    icon,
    action,
    ...(tag ? { tag } : {}),
  };
}

export interface McpToolRef {
  server: string;
  tool: string;
}

export const MCP_NAME = /^mcp__(.+?)__(.+)$/;
export const INLINE_URL = /^(?:data|javascript):/i;
const COMMAND_CLUTTER =
  /^(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;|\r?\n)\s*|timeout\s+(?:-k\s+\S+\s+)?\d+[smhd]?\s+)+/i;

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

export function inputLine(input: Detail | null, ...keys: string[]): string {
  for (const key of keys) {
    const line = firstLine(readText(input?.[key]));
    if (line) return line;
  }
  return "";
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

export function formatHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}

export function cleanCommand(line: string): string {
  const trimmed = line.trim();
  return trimmed.replace(COMMAND_CLUTTER, "").trim() || trimmed;
}

export function toolInput({ detail }: ToolItem) {
  return detail.type === "unknown" ? asRecord(detail.input) : null;
}

export function readMcpTool(item: Pick<ToolItem, "name" | "mcp">): McpToolRef | null {
  const match = MCP_NAME.exec(item.name);
  const namedServer = match?.at(1);
  const namedTool = match?.at(2);
  const server = item.mcp?.server ?? namedServer;
  return server ? { server, tool: item.mcp?.tool ?? namedTool ?? "" } : null;
}
