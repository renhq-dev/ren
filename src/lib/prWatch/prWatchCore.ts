import { parseWakeMessageId } from "@ren/protocol/ren/pr-watch";
import { readRecord } from "../records";

const PR_NUMBER_RE = /(?:\/pull\/|#)(\d+)\/?$|^(\d+)$/;

function formatPrLabel(value: string): string {
  const ref = value.trim();
  const match = PR_NUMBER_RE.exec(ref);
  return match ? `#${match.at(1) ?? match.at(2) ?? ""}` : ref;
}

interface PrWatchToolItem {
  type: string;
  name?: string | null;
  mcp?: { server?: string; tool?: string } | null;
  detail?: { input?: unknown; output?: unknown } | null;
}

function isWatchPullRequestTool(item: PrWatchToolItem): boolean {
  if (item.mcp) return item.mcp.server === "ren" && item.mcp.tool === "watch_pull_request";
  return item.name === "mcp__ren__watch_pull_request" || item.name === "ren_watch_pull_request";
}

export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function targetLabel(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]} and ${names.length - 1} more`;
}

export function prUrlOf(repo: string, number: number): string {
  return `https://github.com/${repo}/pull/${number}`;
}

export function isPrWakeMessage(item: { type: string; messageId?: string }): boolean {
  return item.type === "user_message" && parseWakeMessageId(item.messageId) !== null;
}

export interface PrWatchStepState {
  status: "active" | "ended";
  endReason: string | null;
  endDetail: string | null;
  prs: readonly string[];
  wakeOn: readonly string[];
  workflow: string | null;
  ignore: readonly string[];
  afterMerge: readonly string[] | null;
}

export type PrWatchLookup = (watchId: string) => PrWatchStepState | null;

const WAKE_WORDS: [kind: string, words: string[]][] = [
  ["check_failed", ["failures"]],
  ["checks_finished", ["finished checks"]],
  ["review_or_comment", ["reviews", "comments"]],
  ["ready_to_merge", ["ready to merge"]],
  ["conflicts", ["conflicts"]],
];

interface WatchRules {
  wakeOn: readonly string[];
  workflow: string | null;
  ignore: readonly string[];
  afterMerge: readonly string[] | null;
}

export function watchSummary(rules: WatchRules): string[] {
  const words = WAKE_WORDS.filter(([kind]) => rules.wakeOn.includes(kind)).flatMap(
    ([, entry]) => entry,
  );
  const quiet = "Stops quietly on merge, wakes on close";
  const lines = words.length > 0 ? [`Wakes on ${joinList(words)}`] : [];
  if (rules.wakeOn.includes("after_merge")) {
    if (rules.afterMerge === null) lines.push("Waits for post-merge checks");
    else if (rules.afterMerge.length > 0)
      lines.push(`Waits for ${targetLabel(rules.afterMerge)} after merge`);
    else
      lines.push(
        rules.wakeOn.includes("merged_or_closed") ? "Wakes and stops on merge or close" : quiet,
        "No post-merge checks found",
      );
  } else if (rules.wakeOn.includes("workflow_finished") && rules.workflow) {
    lines.push(`Waits for ${rules.workflow} after merge`);
  } else if (rules.wakeOn.includes("merged_or_closed")) {
    lines.push("Wakes and stops on merge or close");
  } else {
    lines.push(quiet);
  }
  if (rules.ignore.length > 0) lines.push(`Ignores ${joinList(rules.ignore)}`);
  return lines;
}

const END_WORDS: Record<string, string> = {
  merged: "merged",
  closed: "closed",
  workflow_finished: "workflow finished",
  after_merge: "post-merge checks finished",
  stopped: "stopped",
  archived: "thread archived",
  replaced: "replaced by a newer watch",
  error: "error",
};

export function watchEndedLabel(reason: string | null, detail: string | null = null): string {
  const word = END_WORDS[reason ?? "stopped"] ?? "stopped";
  return `Watch ended, ${reason === "error" && detail ? `${word}: ${detail}` : word}`;
}

export interface PrWatchCall {
  watchId: string | null;
  afterMerge: string[] | null;
  status: string | null;
  endReason: string | null;
  endDetail: string | null;
  prs: string[];
  wakeOn: string[];
  workflow: string | null;
  ignore: string[];
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function readPrWatchCall(item: PrWatchToolItem): PrWatchCall | null {
  if (item.type !== "tool_call" || !isWatchPullRequestTool(item)) return null;
  const input = readRecord(item.detail?.input) ?? {};
  const output = readRecord(item.detail?.output);
  const result =
    readRecord(output?.output) ?? readRecord(output?.structuredContent) ?? output ?? {};
  return {
    watchId: text(result.watchId),
    afterMerge: strings(result.afterMerge),
    status: text(result.status),
    endReason: text(result.endReason),
    endDetail: text(result.endDetail),
    prs: strings(result.prs) ?? strings(input.prs) ?? [],
    wakeOn: strings(result.wakeOn) ?? strings(input.wakeOn) ?? [],
    workflow: text(result.workflow) ?? text(input.workflow),
    ignore: strings(result.ignore) ?? strings(input.ignore) ?? [],
  };
}

export function prRefLabels(prs: readonly string[]): string {
  return prs
    .map((pr) => {
      const match = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i.exec(pr);
      return match ? `${match[1]}#${match[2]}` : pr.trim() || formatPrLabel(pr);
    })
    .join("\n");
}
