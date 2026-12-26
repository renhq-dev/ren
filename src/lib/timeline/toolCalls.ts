import {
  diffLines,
  parseUnifiedDiff,
  splitLines,
  type DiffLine,
  type LineDiff,
} from "../git/lineDiff";
import { t } from "../i18n/runtime";
import { cleanText, pullRequestsLabel } from "./daemonTools";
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
import { isToolRunning, type TimelineItem } from "./timeline";
import { readRecord } from "../records";

type StepSlotStatus = "running" | "failed" | "canceled" | "completed";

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

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? cleanText(value) : JSON.stringify(value, null, 2);
}

function omitNulls(record: Detail): Detail {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null));
}

function describeFields(record: Detail): ToolSection[] {
  const fields = Object.entries(record)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]): [string, string] => [key, formatValue(value) || JSON.stringify(value)]);
  return fields.length > 0 ? [{ kind: "fields", fields }] : [];
}

function describeText(value: unknown): ToolSection[] {
  const text = formatValue(value);
  return text ? [{ kind: "text", text }] : [];
}

function describeValue(value: unknown): ToolSection[] {
  const record = readRecord(value);
  return record ? describeFields(record) : describeText(value);
}

function readTextBlocks(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const texts = value.map((block) => {
    const rec = readRecord(block);
    return rec?.type === "text" && typeof rec.text === "string" ? rec.text : null;
  });
  return texts.every((text): text is string => text !== null) ? texts.join("\n") : null;
}

function describeResult(value: unknown): ToolSection[] {
  const record = readRecord(value);
  if (record && "output" in record && Object.keys(record).length === 1) {
    return describeResult(record.output);
  }
  const text = readTextBlocks(record ? record.content : value);
  if (text === null) return describeValue(typeof value === "string" ? parseJson(value) : value);
  const result = parseJson(text);
  const { content: _content, structuredContent, ...rest } = record ?? {};
  const repeated = formatValue(structuredContent) === formatValue(result);
  return [
    ...describeValue(result),
    ...describeFields(omitNulls(repeated ? rest : { structuredContent, ...rest })),
  ];
}

function readError(error: unknown): string {
  const record = readRecord(error);
  if (!record) return formatValue(error);
  const { type: _type, is_error: _isError, tool_use_id: _id, exit_code, ...parts } = record;
  const text = Object.values(parts)
    .map((part) => formatValue(readTextBlocks(part) ?? part))
    .filter(Boolean)
    .join("\n")
    .replace(CLAUDE_ERROR_TAGS, "$1");
  return typeof exit_code === "number" ? `Exit code ${exit_code}\n${text}`.trimEnd() : text;
}

function splitExitCode(error: string): { exitCode: number | null; text: string } {
  const match = EXIT_PREFIX.exec(error) ?? CODEX_EXIT.exec(error);
  return match
    ? { exitCode: Number(match[1]), text: error.slice(match[0].length) }
    : { exitCode: null, text: error };
}

function readExitCode(item: TimelineItem): number | null {
  if (item.detail?.type !== "shell") return null;
  const { exitCode } = item.detail;
  return typeof exitCode === "number" ? exitCode : splitExitCode(readError(item.error)).exitCode;
}

function readEdit({ unifiedDiff, oldString, newString }: Detail): LineDiff {
  if (typeof unifiedDiff === "string" && unifiedDiff) return parseUnifiedDiff(unifiedDiff);
  return diffLines(formatRaw(oldString), formatRaw(newString));
}

function describeRange({ offset, limit }: Detail): string | null {
  if (typeof offset !== "number" && typeof limit !== "number") return null;
  const start = typeof offset === "number" ? Math.max(1, offset) : 1;
  return typeof limit === "number"
    ? t("timeline.tool.linesRange", { start: String(start), end: String(start + limit - 1) })
    : t("timeline.tool.fromLine", { start: String(start) });
}

function describeOutcome(item: TimelineItem): ToolStep["result"] {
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

export function stepStartMs(item: TimelineItem): number | null {
  const raw = item.startTimestamp ?? item.timestamp;
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function stepCompletedDurationMs(
  item: TimelineItem,
  action: StepAction | undefined,
): number | null {
  if (isToolRunning(item.status) || item.status === "canceled") return null;
  if (action !== "command" && action !== "subagent") return null;
  if (!item.startTimestamp || !item.timestamp) return null;
  const start = Date.parse(item.startTimestamp);
  const end = Date.parse(item.timestamp);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const duration = end - start;
  return duration >= STEP_TIMER_MIN_MS ? duration : null;
}

export function stepIconKind(item: TimelineItem): StepIconKind {
  return item.type === "reasoning" ? "thought" : describeTool(item).icon;
}

export function stepSlot(item: TimelineItem): StepSlot {
  const icon = stepIconKind(item);
  if (isToolRunning(item.status)) return { status: "running", icon };
  if (item.status === "failed") return { status: "failed", icon };
  if (item.status === "canceled") return { status: "canceled", icon };
  return { status: "completed", icon };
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
  const { added, removed } = readEdit(detail);
  return added || removed ? { kind: "diff", added, removed } : null;
}

export function describeStep(
  item: TimelineItem,
  threadNames?: ReadonlyMap<string, string>,
  prWatches?: PrWatchLookup,
): ToolStep {
  if (item.type === "reasoning") {
    const target = (item.text ?? "").slice(0, 300);
    return { verb: t("timeline.tool.thought"), target, targetKind: "text", result: null };
  }
  const running = isToolRunning(item.status);
  const { verbs, target, targetKind, action, tag } = describeTool(item, threadNames);
  const step: ToolStep = {
    action,
    verb: verbs[running ? 1 : 0],
    target,
    targetKind,
    tag,
    result: describeOutcome(item) ?? (running ? null : describeChange(action, item.detail ?? {})),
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

function describeShell(item: TimelineItem, detail: Detail, cwd?: string | null): ToolSection[] {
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

function describeWatch(item: TimelineItem, prWatches?: PrWatchLookup): ToolSection[] | null {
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
    let text = section.text;
    for (
      let at = text.indexOf(IMAGE_PLACEHOLDER);
      at !== -1 && left > 0;
      at = text.indexOf(IMAGE_PLACEHOLDER, at)
    ) {
      text = text.slice(0, at) + text.slice(at + IMAGE_PLACEHOLDER.length);
      left--;
    }
    if (text === section.text) out.push(section);
    else if (text.trim()) out.push({ ...section, text });
  }
  return out;
}

export function describeStepSections(
  item: TimelineItem,
  cwd?: string | null,
  prWatches?: PrWatchLookup,
): ToolSection[] {
  if (item.type === "reasoning") return describeText(item.text);
  const detail = item.detail ?? {};
  if (detail.type === "shell") return describeShell(item, detail, cwd);
  const watch = describeWatch(item, prWatches);
  if (watch) return watch;
  const error = readError(item.error);
  if (!error) return describeDetail(detail);
  const rendered = JSON.stringify(describeResult(error));
  const unrepeated = Object.entries(detail).filter(
    ([, value]) => JSON.stringify(describeResult(value)) !== rendered,
  );
  return [...describeDetail(Object.fromEntries(unrepeated)), { kind: "error", text: error }];
}

type Field = [key: string, text: string];

function sameLine(a: DiffLine, b: DiffLine): boolean {
  if (a.kind === "gap" || b.kind === "gap") {
    return a.kind === b.kind && (a as { count: number }).count === (b as { count: number }).count;
  }
  return a.kind === b.kind && a.text === b.text;
}

function sameField(a: Field, b: Field): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function reuseEqual<T>(prev: readonly T[], next: readonly T[], same: (a: T, b: T) => boolean): T[] {
  let start = 0;
  return next.map((value) => {
    for (let i = start; i < prev.length; i++) {
      const candidate = prev[i];
      if (candidate !== undefined && same(candidate, value)) {
        start = i + 1;
        return candidate;
      }
    }
    return value;
  });
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function sameSection(a: ToolSection, b: ToolSection): boolean {
  if (a.kind === "diff" && b.kind === "diff") {
    return (
      a.lines.length === b.lines.length &&
      a.lines.every((line, i) => {
        const other = b.lines[i];
        return other !== undefined && sameLine(line, other);
      })
    );
  }
  if (a.kind === "fields" && b.kind === "fields") {
    return (
      a.fields.length === b.fields.length &&
      a.fields.every((f, i) => {
        const other = b.fields[i];
        return other !== undefined && sameField(f, other);
      })
    );
  }
  return a.kind === b.kind && "text" in a && "text" in b && a.text === b.text;
}

function reuseParts(prev: ToolSection | undefined, next: ToolSection): ToolSection {
  if (prev?.kind === "diff" && next.kind === "diff") {
    return { kind: "diff", lines: reuseEqual(prev.lines, next.lines, sameLine) };
  }
  if (prev?.kind === "fields" && next.kind === "fields") {
    return { kind: "fields", fields: reuseEqual(prev.fields, next.fields, sameField) };
  }
  return next;
}

export function toolSectionKeys(sections: readonly ToolSection[]): string[] {
  const seen = new Map<string, number>();
  return sections.map(({ kind }) => {
    const n = seen.get(kind) ?? 0;
    seen.set(kind, n + 1);
    return `${kind}:${n}`;
  });
}

export function reconcileToolSections(
  prev: readonly ToolSection[],
  next: readonly ToolSection[],
): readonly ToolSection[] {
  const prevKeys = toolSectionKeys(prev);
  const bySlot = new Map(prevKeys.map((key, i) => [key, prev[i]]));
  const nextKeys = toolSectionKeys(next);
  const result = next.map((section, i) => {
    const key = nextKeys[i];
    const old = key === undefined ? undefined : bySlot.get(key);
    return old && sameSection(old, section) ? old : reuseParts(old, section);
  });
  return sameList(prev, result) ? prev : result;
}
