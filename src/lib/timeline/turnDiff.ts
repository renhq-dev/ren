import {
  countDiffLines,
  diffLines,
  HUNK_HEADER,
  markInlineChanges,
  splitLines,
  type DiffLine,
} from "../git/lineDiff";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { resolvePosixPath } from "../links";
import type { ToolItem } from "./timeline";
import { readText } from "./toolMeta";

export interface TurnDiffCounts {
  added: number;
  removed: number;
}

export interface TurnDiffFileEdit extends TurnDiffCounts {
  kind: "edit" | "write";
  oldPath?: string | undefined;
  truncated?: boolean | undefined;
  lines: readonly DiffLine[];
}

export interface TurnDiffFile extends TurnDiffCounts {
  path: string;
  absolutePath: string | null;
  oldPath?: string | undefined;
  truncated?: boolean | undefined;
  items: readonly ToolItem[];
}

export interface TurnDiff extends TurnDiffCounts {
  key: string;
  files: readonly TurnDiffFile[];
  omittedFiles?: number | undefined;
}

export type TurnDiffRow =
  | DiffLine
  | {
      kind: "section";
      label: string;
      added: number;
      removed: number;
    };

export interface TurnDiffTarget {
  diff: TurnDiff;
  path: string | null;
  hostId: string | null;
  cwd: string | null;
}

export interface SummarizedFileEdit extends TurnDiffCounts {
  path: string;
  oldPath?: string | undefined;
  truncated?: boolean | undefined;
}

export interface ToolEditSummary {
  files: readonly SummarizedFileEdit[];
  omittedFiles: number;
}

export interface ExtractedFileEdit extends TurnDiffFileEdit {
  path: string;
}

const TRUNCATED_LINE = /^\.\.\.\[truncated(?: \d+ chars)?\]$/;
const OMITTED_FILES_LINE = /^\.\.\.\[(\d+) more files? omitted\]$/;
const DIFF_GIT_HEADER = /^diff --git /;
const DIFF_GIT_PATHS = /^diff --git a\/(.+) b\/(.+)$/;
const RENAME_TO = /^rename to (.+)$/;
const RENAME_FROM = /^rename from (.+)$/;

function normalizeDiffHeaderPath(raw: string): string {
  const trimmed = (raw.split("\t")[0] ?? "").trim();
  if (!trimmed || trimmed === "/dev/null") return "";
  return trimmed.replace(/^[ab]\//, "");
}

export function normalizeTurnPath(
  rawPath: string,
  cwd: string | null,
): { path: string; absolutePath: string | null } {
  const root = cwd ? resolvePosixPath("/", cwd) : null;
  const prefix = root === "/" ? "/" : root ? `${root}/` : null;
  const absolute = rawPath.startsWith("/")
    ? resolvePosixPath("/", rawPath)
    : root
      ? resolvePosixPath(root, rawPath)
      : null;
  const path =
    absolute && prefix && absolute.startsWith(prefix)
      ? absolute.slice(prefix.length)
      : (absolute ?? rawPath);
  return { path, absolutePath: absolute };
}

interface UnifiedDiffParserState {
  files: ExtractedFileEdit[];
  omittedFiles: number;
  added: number;
  removed: number;
  oldLeft: number;
  newLeft: number;
  nextOldLine: number;
  bareHunk: boolean;
  bodyReady: boolean;
  headerOpen: boolean;
  pending: string | null;
  diffGitFallback: string | null;
  prevMinus: string;
  renameFrom: string;
  truncated: boolean;
  lines: DiffLine[];
}

function resetFileState(s: UnifiedDiffParserState) {
  s.added = 0;
  s.removed = 0;
  s.oldLeft = 0;
  s.newLeft = 0;
  s.nextOldLine = 1;
  s.bareHunk = false;
  s.bodyReady = false;
  s.headerOpen = false;
  s.pending = null;
  s.diffGitFallback = null;
  s.prevMinus = "";
  s.renameFrom = "";
  s.truncated = false;
  s.lines = [];
}

function flushUnifiedFile(s: UnifiedDiffParserState, collectLines: boolean) {
  const resolved = s.pending || s.diffGitFallback;
  if (resolved) {
    if (collectLines) markInlineChanges(s.lines);
    s.files.push({
      path: resolved,
      kind: "edit",
      added: s.added,
      removed: s.removed,
      ...(s.renameFrom && s.renameFrom !== resolved ? { oldPath: s.renameFrom } : {}),
      ...(s.truncated ? { truncated: true } : {}),
      lines: s.lines,
    });
  }
  resetFileState(s);
}

function recordDiffBodyLine(
  s: UnifiedDiffParserState,
  line: string,
  counted: boolean,
  collectLines: boolean,
) {
  const sign = line[0];
  if (sign === "+") {
    s.added++;
    if (counted) s.newLeft--;
    if (collectLines) s.lines.push({ kind: "add", text: line.slice(1) });
    return;
  }
  if (sign === "-") {
    s.removed++;
    if (counted) s.oldLeft--;
    if (collectLines) s.lines.push({ kind: "remove", text: line.slice(1) });
    return;
  }
  if (counted) {
    s.oldLeft--;
    s.newLeft--;
  }
  if (collectLines) {
    s.lines.push({ kind: "context", text: line.startsWith(" ") ? line.slice(1) : line });
  }
}

function parseUnifiedDiffMeta(
  s: UnifiedDiffParserState,
  line: string,
  nextLine: string | undefined,
  collectLines: boolean,
): boolean {
  const omittedMatch = OMITTED_FILES_LINE.exec(line);
  if (omittedMatch?.[1]) {
    s.omittedFiles += Number(omittedMatch[1]);
    return true;
  }
  if (TRUNCATED_LINE.test(line)) {
    s.truncated = true;
    return true;
  }
  if (DIFF_GIT_HEADER.test(line)) {
    flushUnifiedFile(s, collectLines);
    const match = DIFF_GIT_PATHS.exec(line);
    if (match?.[2]) s.diffGitFallback = match[2].trim();
    s.headerOpen = true;
    return true;
  }
  const hunk = HUNK_HEADER.exec(line);
  if (hunk) {
    s.oldLeft = Number(hunk.at(2) ?? 1);
    const start = Number(hunk[1]) + (s.oldLeft === 0 ? 1 : 0);
    s.newLeft = Number(hunk.at(4) ?? 1);
    if (collectLines && start > s.nextOldLine) {
      s.lines.push({ kind: "gap", count: start - s.nextOldLine });
    }
    s.nextOldLine = start + s.oldLeft;
    s.bareHunk = false;
    s.bodyReady = false;
    s.headerOpen = false;
    return true;
  }
  if (line.startsWith("@@")) {
    s.oldLeft = 0;
    s.newLeft = 0;
    s.bareHunk = true;
    s.bodyReady = false;
    s.headerOpen = false;
    return true;
  }
  if (line.startsWith("\\ ")) {
    if (collectLines && (s.oldLeft > 0 || s.newLeft > 0 || s.bareHunk || s.bodyReady)) {
      s.lines.push({ kind: "note", text: line.slice(2) });
    }
    return true;
  }
  if (s.oldLeft > 0 || s.newLeft > 0) return false;
  const inBody = s.bareHunk || s.bodyReady;
  if (line.startsWith("--- ") && (!inBody || Boolean(nextLine?.startsWith("+++ ")))) {
    if (!s.headerOpen) flushUnifiedFile(s, collectLines);
    s.prevMinus = normalizeDiffHeaderPath(line.slice(4));
    s.bareHunk = false;
    s.bodyReady = false;
    s.headerOpen = true;
    return true;
  }
  if (line.startsWith("+++ ") && (s.headerOpen || !inBody)) {
    const picked = normalizeDiffHeaderPath(line.slice(4)) || s.prevMinus;
    if (picked) s.pending = picked;
    s.prevMinus = "";
    s.headerOpen = false;
    s.bodyReady = true;
    return true;
  }
  return false;
}

function parseUnifiedDiff(
  unifiedDiff: string,
  fallbackPath: string,
  collectLines: boolean,
): { files: ExtractedFileEdit[]; omittedFiles: number } {
  const s: UnifiedDiffParserState = {
    files: [],
    omittedFiles: 0,
    added: 0,
    removed: 0,
    oldLeft: 0,
    newLeft: 0,
    nextOldLine: 1,
    bareHunk: false,
    bodyReady: false,
    headerOpen: false,
    pending: null,
    diffGitFallback: null,
    prevMinus: "",
    renameFrom: "",
    truncated: false,
    lines: [],
  };

  const rawLines = unifiedDiff.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i] ?? "";
    if (parseUnifiedDiffMeta(s, line, rawLines[i + 1], collectLines)) continue;
    if (s.oldLeft > 0 || s.newLeft > 0) {
      recordDiffBodyLine(s, line, true, collectLines);
      continue;
    }
    if (s.bareHunk || s.bodyReady) {
      if (line && (line[0] === "+" || line[0] === "-" || line[0] === " ")) {
        recordDiffBodyLine(s, line, false, collectLines);
      }
      continue;
    }
    const renameToMatch = RENAME_TO.exec(line);
    if (renameToMatch?.[1]) {
      s.pending = renameToMatch[1].trim();
      continue;
    }
    const renameFromMatch = RENAME_FROM.exec(line);
    if (renameFromMatch?.[1]) {
      s.renameFrom = renameFromMatch[1].trim();
      if (!s.pending) s.pending = s.renameFrom;
    }
  }

  if (
    !s.pending &&
    !s.diffGitFallback &&
    fallbackPath &&
    (s.added > 0 || s.removed > 0 || s.truncated || s.lines.length > 0)
  ) {
    s.pending = fallbackPath;
  }
  flushUnifiedFile(s, collectLines);
  return { files: s.files, omittedFiles: s.omittedFiles };
}

function countWriteLines(content: string): { count: number; truncated: boolean } {
  if (!content) return { count: 0, truncated: false };
  const normalized = content.replace(/\r\n/g, "\n").replace(/\n$/, "");
  if (!normalized) return { count: 0, truncated: false };
  let count = 1;
  let lastBreak = -1;
  for (let i = 0; i < normalized.length; i++) {
    if (normalized.charCodeAt(i) === 10) {
      count++;
      lastBreak = i;
    }
  }
  const lastLine = lastBreak === -1 ? normalized : normalized.slice(lastBreak + 1);
  if (TRUNCATED_LINE.test(lastLine)) {
    return { count: Math.max(0, count - 1), truncated: true };
  }
  return { count, truncated: false };
}

const summaryCache = new WeakMap<ToolItem, ToolEditSummary>();
const detailCache = new WeakMap<ToolItem, readonly ExtractedFileEdit[]>();

export function summarizeToolFileEdits(item: ToolItem): ToolEditSummary {
  const cached = summaryCache.get(item);
  if (cached) return cached;

  const { detail } = item;
  let files: SummarizedFileEdit[] = [];
  let omittedFiles = 0;

  if (detail.type === "edit") {
    const fallbackPath = readText(detail.filePath);
    if (typeof detail.unifiedDiff === "string" && detail.unifiedDiff) {
      const parsed = parseUnifiedDiff(detail.unifiedDiff, fallbackPath, false);
      omittedFiles = parsed.omittedFiles;
      files = parsed.files.map((entry) => ({
        path: entry.path,
        added: entry.added,
        removed: entry.removed,
        ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
        ...(entry.truncated ? { truncated: true } : {}),
      }));
    }
    if (!files.length) {
      const oldText = typeof detail.oldString === "string" ? detail.oldString : "";
      const newText = typeof detail.newString === "string" ? detail.newString : "";
      const counts = countDiffLines(oldText, newText);
      files = [{ path: fallbackPath, added: counts.added, removed: counts.removed }];
    }
  } else if (detail.type === "write") {
    const filePath = readText(detail.filePath);
    const rawContent = typeof detail.content === "string" ? detail.content : null;
    if (rawContent !== null) {
      const { count, truncated } = countWriteLines(rawContent);
      files = [
        { path: filePath, added: count, removed: 0, ...(truncated ? { truncated: true } : {}) },
      ];
    } else {
      files = [{ path: filePath, added: 0, removed: 0 }];
    }
  }

  const result: ToolEditSummary = { files, omittedFiles };
  summaryCache.set(item, result);
  return result;
}

export function extractToolFileEdits(item: ToolItem): readonly ExtractedFileEdit[] {
  const cached = detailCache.get(item);
  if (cached) return cached;

  const { detail } = item;
  let edits: ExtractedFileEdit[] = [];

  if (detail.type === "edit") {
    const fallbackPath = readText(detail.filePath);
    if (typeof detail.unifiedDiff === "string" && detail.unifiedDiff) {
      edits = parseUnifiedDiff(detail.unifiedDiff, fallbackPath, true).files;
    }
    if (!edits.length) {
      const oldText = typeof detail.oldString === "string" ? detail.oldString : "";
      const newText = typeof detail.newString === "string" ? detail.newString : "";
      const diff = diffLines(oldText, newText);
      edits = [
        {
          path: fallbackPath,
          kind: "edit",
          added: diff.added,
          removed: diff.removed,
          lines: diff.lines,
        },
      ];
    }
  } else if (detail.type === "write") {
    const filePath = readText(detail.filePath);
    const rawContent = typeof detail.content === "string" ? detail.content : null;
    if (rawContent !== null) {
      const rawLines = splitLines(rawContent);
      const last = rawLines.at(-1);
      const truncated = last !== undefined && TRUNCATED_LINE.test(last);
      const contentLines = truncated ? rawLines.slice(0, -1) : rawLines;
      edits = [
        {
          path: filePath,
          kind: "write",
          added: contentLines.length,
          removed: 0,
          ...(truncated ? { truncated: true } : {}),
          lines: contentLines.map((text): DiffLine => ({ kind: "add", text })),
        },
      ];
    } else {
      edits = [{ path: filePath, kind: "write", added: 0, removed: 0, lines: [] }];
    }
  }

  detailCache.set(item, edits);
  return edits;
}

export function buildTurnFileEdits(file: TurnDiffFile, cwd: string | null): TurnDiffFileEdit[] {
  const edits: TurnDiffFileEdit[] = [];
  for (const item of file.items) {
    for (const extracted of extractToolFileEdits(item)) {
      if (!extracted.path) continue;
      if (normalizeTurnPath(extracted.path, cwd).path !== file.path) continue;
      edits.push({
        kind: extracted.kind,
        added: extracted.added,
        removed: extracted.removed,
        ...(extracted.oldPath ? { oldPath: extracted.oldPath } : {}),
        ...(extracted.truncated ? { truncated: true } : {}),
        lines: extracted.lines,
      });
    }
  }
  return edits;
}

export function buildTurnDiffRows(
  edits: readonly TurnDiffFileEdit[],
  translator: Translator = i18n(),
): TurnDiffRow[] {
  const rows: TurnDiffRow[] = [];
  const multiple = edits.length > 1;
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i];
    if (!edit) continue;
    if (edit.oldPath) {
      rows.push({
        kind: "note",
        text: translator.t("format.git.note.renamedFrom", { path: edit.oldPath }),
      });
    }
    if (edit.kind === "write") {
      rows.push({
        kind: "section",
        label: multiple
          ? translator.t("timeline.turnDiff.writeStep", { current: i + 1, total: edits.length })
          : translator.t("timeline.turnDiff.fullWrite"),
        added: edit.added,
        removed: edit.removed,
      });
    } else if (multiple) {
      rows.push({
        kind: "section",
        label: translator.t("timeline.turnDiff.editStep", { current: i + 1, total: edits.length }),
        added: edit.added,
        removed: edit.removed,
      });
    }
    for (const line of edit.lines) rows.push(line);
    if (edit.truncated) {
      rows.push({
        kind: "note",
        text: translator.t("timeline.turnDiff.truncatedNote"),
      });
    }
  }
  return rows;
}
