import {
  countDiffLines,
  diffLines,
  HUNK_HEADER,
  parseUnifiedDiff,
  splitLines,
  type DiffLine,
  type LineDiff,
} from "../git/lineDiff";
import { t } from "../i18n/runtime";
import { pullRequestsLabel } from "./daemonTools";
import { cleanText } from "./toolMeta";
import {
  describeTool,
  PROXIED_MCP_COMMAND,
  type StepAction,
  type StepIconKind,
  type ToolDescription,
} from "./toolDescription";
import {
  prRefLabels,
  readPrWatchCall,
  watchEndedLabel,
  watchSummary,
  type PrWatchCall,
  type PrWatchLookup,
} from "../prWatch/prWatchCore";
import type { ToolItem, StepItem } from "./timeline";
import { isInsideSurrogatePair, asRecord } from "@ren/protocol/ren/records";

type StepSlotStatus = ToolItem["status"];

interface StepSlot {
  status: StepSlotStatus;
  icon: StepIconKind;
}

export interface ToolStep extends Pick<
  ToolDescription,
  "action" | "target" | "targetKind" | "tag"
> {
  verb: string;
  result:
    | { kind: "diff"; added: number; removed: number }
    | { kind: "text"; text: string; failed: boolean }
    | null;
}

export type ToolSection =
  | { kind: "heading" | "text" | "error"; text: string }
  | { kind: "fields"; fields: [key: string, text: string][] }
  | { kind: "diff"; lines: DiffLine[] };

type Detail = Record<string, unknown>;

const EXIT_PREFIX = /^Exit code (-?\d+)\n?/;
const CLAUDE_ERROR_TAGS = /^<tool_use_error>([\s\S]*)<\/tool_use_error>$/;
const CODEX_EXIT = /^Command exited with code (-?\d+)$/;

function countLines(text: string): string {
  return t("timeline.tool.lineCount", { count: splitLines(text).length });
}

function parseJson(text: string): unknown {
  if (!/^\s*[[{]/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function formatRaw(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function safeStringify(value: unknown, space?: number): string {
  try {
    const encoded: unknown = JSON.stringify(value, null, space);
    return typeof encoded === "string" ? encoded : "";
  } catch {
    try {
      return typeof value === "bigint" ? String(value) : Object.prototype.toString.call(value);
    } catch {
      return "";
    }
  }
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? cleanText(value) : safeStringify(value, 2);
}

function omitNulls(record: Detail): Detail {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null));
}

function describeFields(record: Detail): ToolSection[] {
  const fields = Object.entries(record)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]): [string, string] => [key, formatValue(value) || safeStringify(value)]);
  return fields.length > 0 ? [{ kind: "fields", fields }] : [];
}

function describeText(value: unknown): ToolSection[] {
  const text = formatValue(value);
  return text ? [{ kind: "text", text }] : [];
}

function describeValue(value: unknown): ToolSection[] {
  const record = asRecord(value);
  return record ? describeFields(record) : describeText(value);
}

function readTextBlocks(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const texts = value.map((block) => {
    const rec = asRecord(block);
    return rec?.type === "text" && typeof rec.text === "string" ? rec.text : null;
  });
  return texts.every((text): text is string => text !== null) ? texts.join("\n") : null;
}

const MAX_OUTPUT_UNWRAP_DEPTH = 64;

function describeResult(value: unknown): ToolSection[] {
  let current = value;
  const seen = new Set<object>();
  for (let depth = 0; depth < MAX_OUTPUT_UNWRAP_DEPTH; depth++) {
    const rec = asRecord(current);
    if (!rec || !("output" in rec) || Object.keys(rec).length !== 1 || seen.has(rec)) break;
    seen.add(rec);
    current = rec.output;
  }
  const record = asRecord(current);
  const text = readTextBlocks(record ? record.content : current);
  if (text === null)
    return describeValue(typeof current === "string" ? parseJson(current) : current);
  const result = parseJson(text);
  const { content: _content, structuredContent, ...rest } = record ?? {};
  const repeated = formatValue(structuredContent) === formatValue(result);
  return [
    ...describeValue(result),
    ...describeFields(omitNulls(repeated ? rest : { structuredContent, ...rest })),
  ];
}

function readError(error: unknown): string {
  const record = asRecord(error);
  if (!record) return formatValue(error);
  const { type: _type, is_error: _isError, tool_use_id: _id, exit_code, ...parts } = record;
  const text = Object.values(parts)
    .map((part) => formatValue(readTextBlocks(part) ?? part))
    .filter(Boolean)
    .join("\n")
    .replace(CLAUDE_ERROR_TAGS, "$1");
  return typeof exit_code === "number" && Number.isSafeInteger(exit_code)
    ? `Exit code ${exit_code}\n${text}`.trimEnd()
    : text;
}

function splitExitCode(error: string): { exitCode: number | null; text: string } {
  const match = EXIT_PREFIX.exec(error) ?? CODEX_EXIT.exec(error);
  if (!match) return { exitCode: null, text: error };
  const exitCode = Number(match[1]);
  return Number.isSafeInteger(exitCode)
    ? { exitCode, text: error.slice(match[0].length) }
    : { exitCode: null, text: error };
}

function readExitCode(item: ToolItem): number | null {
  if (item.detail.type !== "shell") return null;
  const { exitCode } = item.detail;
  return typeof exitCode === "number" && Number.isSafeInteger(exitCode)
    ? exitCode
    : splitExitCode(readError(item.error)).exitCode;
}

function readEdit({ unifiedDiff, oldString, newString }: Detail): LineDiff {
  if (typeof unifiedDiff === "string" && unifiedDiff) return parseUnifiedDiff(unifiedDiff);
  return diffLines(formatRaw(oldString), formatRaw(newString));
}

function countUnifiedDiffLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  let oldLeft = 0;
  let newLeft = 0;
  const trimmedEnd = diff.endsWith("\n") ? diff.length - 1 : diff.length;
  let start = 0;
  while (start <= trimmedEnd) {
    let end = diff.indexOf("\n", start);
    if (end === -1 || end > trimmedEnd) end = trimmedEnd;
    const line = diff.slice(start, end);
    const hunk = line.startsWith("@@ ") ? HUNK_HEADER.exec(line) : null;
    if (hunk) {
      oldLeft = Number(hunk.at(2) ?? 1);
      newLeft = Number(hunk.at(4) ?? 1);
    } else if (!line.startsWith("\\ ") && (oldLeft > 0 || newLeft > 0)) {
      const sign = line[0];
      if (sign !== "+") oldLeft--;
      if (sign !== "-") newLeft--;
      if (sign === "+") added++;
      else if (sign === "-") removed++;
    }
    if (end >= trimmedEnd) break;
    start = end + 1;
  }
  return { added, removed };
}

function countEdit({ unifiedDiff, oldString, newString }: Detail): {
  added: number;
  removed: number;
} {
  if (typeof unifiedDiff === "string" && unifiedDiff) return countUnifiedDiffLines(unifiedDiff);
  return countDiffLines(formatRaw(oldString), formatRaw(newString));
}

function describeRange({ offset, limit }: Detail): string | null {
  const validOffset = typeof offset === "number" && Number.isFinite(offset) ? offset : null;
  const validLimit =
    typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? limit : null;
  if (validOffset === null && validLimit === null) return null;
  const start = validOffset !== null ? Math.max(1, validOffset) : 1;
  return validLimit !== null
    ? t("timeline.tool.linesRange", { start: String(start), end: String(start + validLimit - 1) })
    : t("timeline.tool.fromLine", { start: String(start) });
}

function describeOutcome(item: ToolItem): ToolStep["result"] {
  const exitCode = readExitCode(item);
  if (item.status === "failed") {
    const text = exitCode
      ? t("timeline.tool.exitCode", { code: String(exitCode) })
      : t("timeline.tool.failed");
    return { kind: "text", text, failed: true };
  }
  if (item.status === "canceled") {
    return { kind: "text", text: t("timeline.tool.canceled"), failed: false };
  }
  return exitCode
    ? { kind: "text", text: t("timeline.tool.exitCode", { code: String(exitCode) }), failed: false }
    : null;
}

export const STEP_TIMER_MIN_MS = 5_000;

export function stepStartMs(item: StepItem): number | null {
  const raw = item.type === "tool_call" ? (item.startTimestamp ?? item.timestamp) : item.timestamp;
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function stepCompletedDurationMs(
  item: StepItem,
  action: StepAction | undefined,
): number | null {
  if (item.type !== "tool_call" || item.status === "running" || item.status === "canceled")
    return null;
  if (action !== "command" && action !== "subagent") return null;
  if (!item.startTimestamp || !item.timestamp) return null;
  const start = Date.parse(item.startTimestamp);
  const end = Date.parse(item.timestamp);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const duration = end - start;
  return duration >= STEP_TIMER_MIN_MS ? duration : null;
}

export function stepIconKind(item: StepItem): StepIconKind {
  return item.type === "reasoning" ? "thought" : describeTool(item).icon;
}

export function stepSlot(item: StepItem): StepSlot {
  return {
    status: item.type === "reasoning" ? "completed" : item.status,
    icon: stepIconKind(item),
  };
}

export function sameStepSlot(a: StepSlot, b: StepSlot): boolean {
  return a.status === b.status && a.icon === b.icon;
}

function sameStepResult(a: ToolStep["result"], b: ToolStep["result"]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.kind === "diff") return b.kind === "diff" && a.added === b.added && a.removed === b.removed;
  return b.kind === "text" && a.text === b.text && a.failed === b.failed;
}

export function sameToolStep(a: ToolStep, b: ToolStep): boolean {
  return (
    a.action === b.action &&
    a.verb === b.verb &&
    a.target === b.target &&
    a.targetKind === b.targetKind &&
    a.tag === b.tag &&
    sameStepResult(a.result, b.result)
  );
}

function describeChange(action: StepAction | undefined, detail: Detail): ToolStep["result"] {
  const note = (text: string | null): ToolStep["result"] =>
    text ? { kind: "text", text, failed: false } : null;
  if (action === "read") return note(describeRange(detail));
  if (action !== "edit") return null;
  if (detail.type === "write") {
    return note(typeof detail.content === "string" ? countLines(detail.content) : null);
  }
  const { added, removed } = countEdit(detail);
  return added || removed ? { kind: "diff", added, removed } : null;
}

export function describeStep(
  item: StepItem,
  threadNames?: ReadonlyMap<string, string>,
  prWatches?: PrWatchLookup,
): ToolStep {
  if (item.type === "reasoning") {
    const raw = item.text;
    const cut = raw.length > 300 && isInsideSurrogatePair(raw, 300) ? 299 : 300;
    const target = raw.slice(0, cut);
    return { verb: t("timeline.tool.thought"), target, targetKind: "text", result: null };
  }
  const running = item.status === "running";
  const { verbs, target, targetKind, action, tag } = describeTool(item, threadNames);
  const step: ToolStep = {
    action,
    verb: verbs[running ? 1 : 0],
    target,
    targetKind,
    tag,
    result: describeOutcome(item) ?? (running ? null : describeChange(action, item.detail)),
  };
  const watch = readPrWatchCall(item);
  if (!watch) return step;
  const view = watchView(watch, prWatches);
  return {
    ...step,
    verb:
      view.ended && !running
        ? t("timeline.tool.verb.watch.done")
        : t("timeline.tool.verb.watch.running"),
    target: pullRequestsLabel(view.prs),
  };
}

function describeParts(title: unknown, body: unknown, rest: Detail): ToolSection[] {
  const { type: _type, ...fields } = rest;
  const heading = formatValue(title);
  return [
    ...(heading ? [{ kind: "heading", text: heading } as const] : []),
    ...describeFields(omitNulls(fields)),
    ...describeText(body),
  ];
}

function describeDetail(detail: Detail): ToolSection[] {
  switch (detail.type) {
    case "edit": {
      const { filePath, unifiedDiff: _diff, oldString: _old, newString, ...rest } = detail;
      const { lines } = readEdit(detail);
      return [
        ...describeParts(filePath, lines.length > 0 ? null : newString, rest),
        ...(lines.length > 0 ? [{ kind: "diff", lines } as const] : []),
      ];
    }
    case "write":
    case "read": {
      const { filePath, content, ...rest } = detail;
      return describeParts(filePath, content, rest);
    }
    case "search": {
      const { query, content, ...rest } = detail;
      return describeParts(query, content, rest);
    }
    case "fetch": {
      const { url, result, ...rest } = detail;
      return describeParts(url, result, rest);
    }
    case "plain_text":
    case "plan": {
      const { label, text, icon: _icon, ...rest } = detail;
      return describeParts(label, text, rest);
    }
    case "unknown":
      return [...describeValue(detail.input), ...describeResult(detail.output)];
    default:
      return describeParts(null, null, detail);
  }
}

function describeShell(item: ToolItem, detail: Detail, cwd?: string | null): ToolSection[] {
  const { command, output, exitCode, cwd: folder, ...rest } = detail;
  const error = splitExitCode(readError(item.error));
  const exited = error.exitCode !== null;
  const printed = formatValue(output) || (exited ? error.text : "");
  const isError = error.text !== "" && (!exited || error.text !== printed);
  const isProxied = PROXIED_MCP_COMMAND.test(formatValue(command));
  const describePrinted = isProxied ? describeResult : describeText;
  return [
    ...describeParts(command, null, {
      cwd: folder === cwd ? null : folder,
      exitCode: item.status === "canceled" ? exitCode : null,
      ...rest,
    }),
    ...(isError && printed === error.text ? [] : describePrinted(printed)),
    ...(isError ? [{ kind: "error", text: error.text } as const] : []),
  ];
}

function watchView(watch: PrWatchCall, prWatches?: PrWatchLookup) {
  const state = watch.watchId ? (prWatches?.(watch.watchId) ?? null) : null;
  const source = state ?? watch;
  return {
    prs: state?.prs.length ? state.prs : watch.prs,
    wakeOn: source.wakeOn,
    workflow: source.workflow,
    ignore: source.ignore,
    afterMerge: state?.afterMerge ?? watch.afterMerge,
    ended: source.status === "ended",
    endReason: source.endReason,
    endDetail: source.endDetail,
  };
}

function describeWatch(item: ToolItem, prWatches?: PrWatchLookup): ToolSection[] | null {
  const watch = readPrWatchCall(item);
  if (!watch || item.status === "failed" || item.error) return null;
  const view = watchView(watch, prWatches);
  return [
    ...(view.prs.length > 0 ? [{ kind: "text", text: prRefLabels(view.prs) } as const] : []),
    { kind: "text", text: watchSummary(view).join("\n") },
    ...(view.ended
      ? [{ kind: "text", text: watchEndedLabel(view.endReason, view.endDetail) } as const]
      : []),
  ];
}

const IMAGE_PLACEHOLDER = "[image]";

export function stripImagePlaceholders(
  sections: readonly ToolSection[],
  count: number,
): ToolSection[] {
  let left = count;
  const out: ToolSection[] = [];
  for (const section of sections) {
    if (left === 0 || !("text" in section)) {
      out.push(section);
      continue;
    }
    const original = section.text;
    let at = original.indexOf(IMAGE_PLACEHOLDER);
    if (at === -1) {
      out.push(section);
      continue;
    }
    const parts: string[] = [];
    let cursor = 0;
    while (at !== -1 && left > 0) {
      if (at > cursor) parts.push(original.slice(cursor, at));
      cursor = at + IMAGE_PLACEHOLDER.length;
      left--;
      at = original.indexOf(IMAGE_PLACEHOLDER, cursor);
    }
    if (cursor < original.length) parts.push(original.slice(cursor));
    const text = parts.join("");
    if (text.trim()) out.push({ ...section, text });
  }
  return out;
}

export function describeStepSections(
  item: StepItem,
  cwd?: string | null,
  prWatches?: PrWatchLookup,
): ToolSection[] {
  if (item.type === "reasoning") return describeText(item.text);
  const detail = item.detail;
  if (detail.type === "shell") return describeShell(item, detail, cwd);
  const watch = describeWatch(item, prWatches);
  if (watch) return watch;
  const error = readError(item.error);
  if (!error) return describeDetail(detail);
  const rendered = safeStringify(describeResult(error));
  const unrepeated = Object.entries(detail).filter(
    ([key, value]) => key === "type" || safeStringify(describeResult(value)) !== rendered,
  );
  return [...describeDetail(Object.fromEntries(unrepeated)), { kind: "error", text: error }];
}

export function toolSectionKeys(sections: readonly ToolSection[]): string[] {
  const seen = new Map<string, number>();
  return sections.map(({ kind }) => {
    const n = seen.get(kind) ?? 0;
    seen.set(kind, n + 1);
    return `${kind}:${n}`;
  });
}
