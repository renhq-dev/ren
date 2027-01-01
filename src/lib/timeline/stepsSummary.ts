import { HUNK_HEADER } from "../git/lineDiff";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { readText } from "./toolMeta";
import { fileBaseName, resolvePosixPath } from "../links";
import { isTurnTriggerItem, type TimelineItem, type ToolItem } from "./timeline";
import type { TimelineBlock } from "./turns";
import { describeStep } from "./toolCalls";
import { describeTool } from "./toolDescription";

type StepsClause =
  | { kind: "edited" | "read"; count: number; fileName?: string }
  | { kind: "ran_commands" | "started_subagents" | "fetched_pages"; count: number }
  | { kind: "ran_tests" | "searched_web" | "searched_codebase" };

interface StepsDiffCounts {
  added: number;
  removed: number;
}

export interface FinishedStepsSummary {
  primary: StepsClause;
  secondary?: StepsClause;
  diff?: StepsDiffCounts;
  omittedCount?: number;
}

const TEST_COMMAND_BODY =
  /\s*(?:\w+=\S*\s+|timeout\s+(?:-k\s+\S+\s+)?\S+\s+)*(?:(?:npx|bunx|pnpm|npm|yarn|bun|deno|uv|cargo|go|swift|make|python3?)\s+(?:(?:run|exec|dlx|-\S+)\s+)*(?:test|unittest|vitest|jest|pytest|playwright\s+test)|vitest|jest|pytest|playwright\s+test)(?=[\s:;]|$)/;
const LEADING_TEST_COMMAND = new RegExp(`^${TEST_COMMAND_BODY.source}`);
const ANY_TEST_COMMAND = new RegExp(`(?:^|&&|\\|\\||;)${TEST_COMMAND_BODY.source}`);

function normalizeDiffPath(raw: string): string {
  const trimmed = (raw.split("\t")[0] ?? "").trim();
  if (!trimmed || trimmed === "/dev/null") return "";
  return trimmed.replace(/^[ab]\//, "");
}

interface EditedFile extends StepsDiffCounts {
  path: string;
}

export interface TurnDiff extends StepsDiffCounts {
  files: EditedFile[];
}

function unifiedDiffFiles(unifiedDiff: string): EditedFile[] {
  const files: EditedFile[] = [];
  let added = 0;
  let removed = 0;
  let oldLeft = 0;
  let newLeft = 0;
  let bareHunk = false;
  let pending: string | null = null;
  let prevMinus = "";
  const flush = () => {
    if (pending) files.push({ path: pending, added, removed });
    added = removed = 0;
    pending = null;
    prevMinus = "";
  };
  for (const line of unifiedDiff.replace(/\n$/, "").split("\n")) {
    if (line.startsWith("diff --git ")) {
      flush();
      oldLeft = 0;
      newLeft = 0;
      bareHunk = false;
      continue;
    }
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      oldLeft = Number(hunk.at(2) ?? 1);
      newLeft = Number(hunk.at(4) ?? 1);
      bareHunk = false;
      continue;
    }
    if (line.startsWith("@@")) {
      oldLeft = 0;
      newLeft = 0;
      bareHunk = true;
      continue;
    }
    if (line.startsWith("\\ ")) continue;
    if (oldLeft > 0 || newLeft > 0) {
      const sign = line[0];
      if (sign === "+") added++;
      if (sign === "-") removed++;
      if (sign !== "+") oldLeft--;
      if (sign !== "-") newLeft--;
      continue;
    }
    if (bareHunk) continue;
    if (line.startsWith("rename to ")) {
      pending = line.slice("rename to ".length).trim();
    } else if (line.startsWith("rename from ") && !pending) {
      pending = line.slice("rename from ".length).trim();
    } else if (line.startsWith("--- ")) {
      flush();
      prevMinus = normalizeDiffPath(line.slice(4));
    } else if (line.startsWith("+++ ")) {
      const picked = normalizeDiffPath(line.slice(4)) || prevMinus;
      if (picked) pending = picked;
      prevMinus = "";
    }
  }
  flush();
  return files;
}

const editCache = new WeakMap<ToolItem, EditedFile[]>();

function editedFiles(item: ToolItem): EditedFile[] {
  const cached = editCache.get(item);
  if (cached) return cached;
  const { detail } = item;
  const files =
    detail.type === "edit" && detail.unifiedDiff ? unifiedDiffFiles(detail.unifiedDiff) : [];
  if (!files.length) {
    const path = "filePath" in detail ? readText(detail.filePath) : "";
    const result = describeStep(item).result;
    files[0] =
      result?.kind === "diff"
        ? { path, added: result.added, removed: result.removed }
        : { path, added: 0, removed: 0 };
  }
  editCache.set(item, files);
  return files;
}

export function turnDiffs(blocks: readonly TimelineBlock[], cwd: string | null) {
  const replies = new Map<string, TurnDiff>();
  const steps = new Map<string, string>();
  const root = cwd ? resolvePosixPath("/", cwd) : null;
  const prefix = root === "/" ? "/" : `${root}/`;
  let reply: string | null = null;
  const groups: string[] = [];
  const files = new Map<string, EditedFile>();
  const finish = () => {
    if (reply && files.size) {
      const diff = { files: [...files.values()], added: 0, removed: 0 };
      for (const file of diff.files) {
        diff.added += file.added;
        diff.removed += file.removed;
      }
      replies.set(reply, diff);
      for (const key of groups) steps.set(key, reply);
    }
    reply = null;
    files.clear();
    groups.length = 0;
  };
  for (const block of blocks) {
    if (block.kind === "item") {
      if (isTurnTriggerItem(block.item)) finish();
      if (block.isTurnEnd) reply = block.key;
      continue;
    }
    groups.push(block.key);
    for (const item of block.items) {
      if (item.type !== "tool_call" || item.status !== "completed") continue;
      if (item.detail.type !== "edit" && item.detail.type !== "write") continue;
      for (const file of editedFiles(item)) {
        if (!file.path) continue;
        const absolute = root ? resolvePosixPath(root, file.path) : file.path;
        const path = root && absolute.startsWith(prefix) ? absolute.slice(prefix.length) : absolute;
        const row = files.get(path);
        if (row) {
          row.added += file.added;
          row.removed += file.removed;
        } else files.set(path, { ...file, path });
      }
    }
  }
  finish();
  return { replies, steps };
}

function singleFileName(paths: ReadonlySet<string>): string | undefined {
  if (paths.size !== 1) return undefined;
  const [first] = paths;
  const name = first !== undefined ? fileBaseName(first) : "";
  return name || undefined;
}

function formatStepsClause(
  clause: StepsClause,
  position: "lead" | "cont",
  translator: Translator,
): string {
  switch (clause.kind) {
    case "edited":
      return clause.fileName
        ? translator.t(`format.steps.${position}.editedFile`, { fileName: clause.fileName })
        : translator.t(`format.steps.${position}.editedFiles`, { count: clause.count });
    case "ran_tests":
      return translator.t(`format.steps.${position}.ranTests`);
    case "ran_commands":
      return translator.t(`format.steps.${position}.ranCommands`, { count: clause.count });
    case "started_subagents":
      return translator.t(`format.steps.${position}.startedSubagents`, { count: clause.count });
    case "searched_web":
      return translator.t(`format.steps.${position}.searchedWeb`);
    case "fetched_pages":
      return translator.t(`format.steps.${position}.fetchedPages`, { count: clause.count });
    case "read":
      return clause.fileName
        ? translator.t(`format.steps.${position}.readFile`, { fileName: clause.fileName })
        : translator.t(`format.steps.${position}.readFiles`, { count: clause.count });
    case "searched_codebase":
      return translator.t(`format.steps.${position}.searchedCodebase`);
    default:
      return clause satisfies never;
  }
}

export function formatStepsSummaryLabel(
  summary: FinishedStepsSummary,
  translator: Translator = i18n(),
): string {
  const lead = formatStepsClause(summary.primary, "lead", translator);
  if (summary.diff || !summary.secondary) return lead;
  return translator.t("format.steps.pair", {
    primary: lead,
    secondary: formatStepsClause(summary.secondary, "cont", translator),
  });
}

export function formatStepsSecondaryHeader(
  clause: StepsClause,
  translator: Translator = i18n(),
): string {
  return translator.t("format.steps.secondaryHeader", {
    secondary: formatStepsClause(clause, "cont", translator),
  });
}

export function formatStepsSecondaryTooltip(
  clause: StepsClause,
  translator: Translator = i18n(),
): string {
  return formatStepsClause(clause, "lead", translator);
}

export function summarizeFinishedSteps(
  items: readonly TimelineItem[],
  hideDiff = false,
): FinishedStepsSummary | null {
  const counts = { tests: 0, command: 0, subagent: 0, web: 0, fetch: 0, read: 0, search: 0 };
  const edited = new Set<string>();
  const read = new Set<string>();
  let added = 0;
  let removed = 0;
  let omittedCount = 0;

  for (const item of items) {
    if (item.type !== "tool_call" || item.status === "running" || item.status === "canceled")
      continue;
    const step = describeTool(item);
    const { action } = step;
    const { detail } = item;
    const failed = item.status === "failed";
    if (!action || (failed && action !== "command")) {
      omittedCount++;
      continue;
    }
    if (action === "edit") {
      for (const file of editedFiles(item)) {
        edited.add(file.path);
        added += file.added;
        removed += file.removed;
      }
    } else if (action === "read") {
      counts.read++;
      read.add("filePath" in detail ? readText(detail.filePath) : "");
    } else if (action === "command") {
      const commandText = (detail.type === "shell" && readText(detail.command)) || step.target;
      if ((failed ? LEADING_TEST_COMMAND : ANY_TEST_COMMAND).test(commandText)) {
        counts.tests += 1;
      } else {
        counts.command += 1;
      }
    } else {
      counts[action] += 1;
    }
  }

  const clauses: StepsClause[] = [];
  if (edited.size > 0) {
    const fileName = singleFileName(edited);
    clauses.push({ kind: "edited", count: edited.size, ...(fileName ? { fileName } : {}) });
  }
  const addClause = (calls: number, clause: StepsClause) => {
    if (!calls) return;
    if (clauses.length < 2) clauses.push(clause);
    else omittedCount += calls;
  };
  addClause(counts.tests, { kind: "ran_tests" });
  addClause(counts.command, { kind: "ran_commands", count: counts.command });
  addClause(counts.subagent, { kind: "started_subagents", count: counts.subagent });
  addClause(counts.web, { kind: "searched_web" });
  addClause(counts.fetch, { kind: "fetched_pages", count: counts.fetch });
  if (read.size > 0) {
    const fileName = singleFileName(read);
    addClause(counts.read, { kind: "read", count: read.size, ...(fileName ? { fileName } : {}) });
  }
  addClause(counts.search, { kind: "searched_codebase" });

  const primary = clauses[0];
  if (!primary) return null;
  const secondary = clauses[1];
  return {
    primary,
    ...(secondary ? { secondary } : {}),
    ...(omittedCount ? { omittedCount } : {}),
    ...(!hideDiff && (added || removed) ? { diff: { added, removed } } : {}),
  };
}
