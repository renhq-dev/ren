import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeJsonAtomic } from "../json-file.js";
import { renStateDir } from "../state-dir.js";
import type { Watch, WatchStateFile } from "./types.js";

const ENDED_KEEP = 200;
const ENDED_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
export const WAKES_KEEP = 50;

export function defaultStateFile(): string {
  return join(renStateDir(), "pr-watch.json");
}

export function emptyState(): WatchStateFile {
  return { version: 1, watches: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isCheckBrief(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    isStringOrNull(value.url) &&
    isStringOrNull(value.description)
  );
}

function isTargetBrief(value: unknown): boolean {
  return isRecord(value) && typeof value.name === "string" && isStringOrNull(value.url);
}

function isWakeEvent(value: unknown): boolean {
  if (
    !isRecord(value) ||
    typeof value.repo !== "string" ||
    typeof value.number !== "number" ||
    typeof value.title !== "string"
  ) {
    return false;
  }
  switch (value.kind) {
    case "check_failed":
      return (
        isStringOrNull(value.headSha) &&
        typeof value.pending === "number" &&
        isCheckBrief(value.check)
      );
    case "checks_finished":
      return (
        isStringOrNull(value.headSha) &&
        typeof value.passed === "number" &&
        Array.isArray(value.failed) &&
        value.failed.every(isCheckBrief) &&
        Array.isArray(value.other) &&
        value.other.every(
          (item) =>
            isCheckBrief(item) && typeof (item as Record<string, unknown>).state === "string",
        )
      );
    case "review_or_comment":
      return (
        typeof value.author === "string" &&
        (value.type === "review" || value.type === "review_comment" || value.type === "comment") &&
        isStringOrNull(value.state) &&
        isStringOrNull(value.path) &&
        (value.line === null || typeof value.line === "number") &&
        isStringOrNull(value.url) &&
        typeof value.excerpt === "string"
      );
    case "ready_to_merge":
      return isStringOrNull(value.headSha) && typeof value.mergeState === "string";
    case "conflicts":
      return isStringOrNull(value.headSha);
    case "merged_or_closed":
      return (
        (value.state === "merged" || value.state === "closed") &&
        isStringOrNull(value.mergeCommitSha)
      );
    case "workflow_finished":
      return (
        typeof value.workflow === "string" &&
        typeof value.conclusion === "string" &&
        typeof value.runId === "number" &&
        isStringOrNull(value.url) &&
        typeof value.sha === "string"
      );
    case "after_merge":
      return (
        typeof value.target === "string" &&
        typeof value.sha === "string" &&
        Array.isArray(value.finished) &&
        value.finished.every(isTargetBrief) &&
        Array.isArray(value.failed) &&
        value.failed.every(isTargetBrief) &&
        isStringArray(value.missing)
      );
    case "watch_error":
      return typeof value.message === "string";
    default:
      return false;
  }
}

function isWakeRecord(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.seq === "number" &&
    typeof value.messageId === "string" &&
    typeof value.at === "string" &&
    Array.isArray(value.events) &&
    value.events.every(isWakeEvent) &&
    typeof value.sent === "boolean" &&
    isStringOrNull(value.ending)
  );
}

function isPendingBatch(value: unknown): boolean {
  return (
    value === null ||
    (isRecord(value) &&
      Array.isArray(value.events) &&
      value.events.every(isWakeEvent) &&
      typeof value.firstAt === "number" &&
      isStringOrNull(value.ending))
  );
}

function isCursorRecord(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.baselined === "boolean" &&
    isStringOrNull(value.head) &&
    isStringArray(value.failedKeys) &&
    isStringOrNull(value.finishedChecks) &&
    isStringArray(value.seenActivity) &&
    (value.ready === null || typeof value.ready === "boolean") &&
    (value.conflicting === null || typeof value.conflicting === "boolean") &&
    isStringOrNull(value.state) &&
    isStringOrNull(value.mergeCommitSha) &&
    (value.mergedAt === null || typeof value.mergedAt === "number") &&
    (value.workflowRunId === null || typeof value.workflowRunId === "number") &&
    (value.afterMerge === null || isStringArray(value.afterMerge)) &&
    isStringOrNull(value.afterMergeBase) &&
    typeof value.done === "boolean"
  );
}

function isWatchRecord(value: unknown): value is Watch {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.agentId === "string" &&
    isStringArray(value.prs) &&
    isStringArray(value.wakeOn) &&
    isStringOrNull(value.workflow) &&
    isStringArray(value.ignore) &&
    typeof value.startedAt === "string" &&
    (value.status === "active" || value.status === "ended") &&
    isStringOrNull(value.endReason) &&
    isStringOrNull(value.endedAt) &&
    isStringOrNull(value.endDetail) &&
    typeof value.seq === "number" &&
    isRecord(value.cursors) &&
    Object.values(value.cursors).every(isCursorRecord) &&
    isRecord(value.statuses) &&
    Object.values(value.statuses).every(isRecord) &&
    isPendingBatch(value.pending) &&
    Array.isArray(value.wakes) &&
    value.wakes.every(isWakeRecord)
  );
}

export async function loadState(file: string): Promise<WatchStateFile> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return emptyState();
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.watches)) {
      return emptyState();
    }
    return {
      version: 1,
      watches: parsed.watches.filter(isWatchRecord),
    };
  } catch {
    return emptyState();
  }
}

export function prune(state: WatchStateFile, now: number): WatchStateFile {
  const active = state.watches.filter((watch) => watch.status === "active");
  const ended = state.watches
    .filter((watch) => watch.status === "ended")
    .filter((watch) => !watch.endedAt || now - Date.parse(watch.endedAt) < ENDED_MAX_AGE_MS)
    .slice(-ENDED_KEEP);
  const keep = new Set([...active, ...ended]);
  const watches = state.watches.filter((watch) => keep.has(watch));
  for (const watch of watches) {
    if (watch.wakes.length > WAKES_KEEP) {
      watch.wakes.splice(0, watch.wakes.length - WAKES_KEEP);
    }
  }
  return { ...state, watches };
}

export function saveState(file: string, state: WatchStateFile): Promise<void> {
  return writeJsonAtomic(file, state, 0o600);
}
