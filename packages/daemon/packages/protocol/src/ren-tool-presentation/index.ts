import type { McpToolIdentity, ToolCallDetail } from "../agent-types.js";
import { parseProviderModel, type ProviderModelReference } from "../provider-model.js";
import { getRenToolLeafName, isRenToolName } from "../tool-name-normalization.js";
import { getRenToolEntry, REN_TOOL_CATALOG, type RenToolName } from "./catalog.js";
import { toSummaryText } from "./summary-text.js";

export { MAX_SUMMARY_CHARS } from "./summary-text.js";
export type { RenToolName };

export interface RenToolDisplayInput {
  toolName: string;
  mcp?: McpToolIdentity;
  detail: ToolCallDetail;
}

export interface RenToolDisplay {
  displayName: string;
  summary?: string;
}

export const REN_TOOL_NAMES = Object.keys(REN_TOOL_CATALOG) as readonly RenToolName[];

/** Returns null for tools outside the ren namespace. */
export function buildRenToolDisplay(input: RenToolDisplayInput): RenToolDisplay | null {
  // Canonical details own internal lifecycle rows such as worktree setup.
  if (input.detail.type !== "unknown") return null;
  const leafName = renLeafName(input.toolName, input.mcp);
  if (!leafName) return null;
  const entry = getRenToolEntry(leafName);
  if (!entry) return { displayName: humanizeLeafName(leafName) };

  const toolInput = readToolInput(input.detail);
  const targetAgent = readString(toolInput.agentId);
  const summary = formatContext(entry.context?.(toolInput, targetAgent));
  return { displayName: entry.label, ...(summary ? { summary } : {}) };
}

export interface RenToolAgentModel extends ProviderModelReference {
  /** The host the agent runs on. Null when it is the calling agent's own. */
  serverId: string | null;
}

/** The provider and model a call creates an agent with, so callers can resolve their names. */
export function getRenToolCreatedAgentModel(
  toolName: string,
  detail: ToolCallDetail | undefined,
  mcp?: McpToolIdentity,
): RenToolAgentModel | null {
  if (!detail || renLeafName(toolName, mcp) !== "create_agent") return null;
  const toolInput = readToolInput(detail);
  const agentModel = parseProviderModel(readString(toolInput.provider) ?? "");
  return agentModel && { ...agentModel, serverId: readString(toolInput.serverId) ?? null };
}

function renLeafName(toolName: string, mcp: McpToolIdentity | undefined): string | null {
  if (isRenToolName(toolName, mcp)) return getRenToolLeafName(toolName, mcp);
  if (mcp) return null;
  const normalized = toolName.trim().toLowerCase();
  return normalized.startsWith("ren_") && !normalized.startsWith("ren__")
    ? normalized.slice("ren_".length)
    : null;
}

function readToolInput(detail: ToolCallDetail): Readonly<Record<string, unknown>> {
  if (detail.type !== "unknown") return {};
  const value = detail.input;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function formatContext(value: unknown): string | undefined {
  if (typeof value === "string") return toSummaryText(value);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    const [first, ...rest] = value;
    const head = typeof first === "string" ? toSummaryText(first) : undefined;
    if (!head) return undefined;
    return rest.length > 0 ? `${head} +${rest.length}` : head;
  }
  return undefined;
}

function humanizeLeafName(leafName: string): string {
  const sentence = leafName
    .replace(/[._-]+/g, " ")
    .trim()
    .toLowerCase();
  return `${sentence[0]?.toUpperCase() ?? ""}${sentence.slice(1)}`;
}
