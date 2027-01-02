import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { sameValue } from "../sameValue";
import { readText } from "./toolMeta";
import { fileBaseName } from "../links";
import { isTurnTriggerItem, type TimelineItem, type ToolItem } from "./timeline";
import type { TimelineBlock } from "./turns";
import { describeTool } from "./toolDescription";
import {
  normalizeTurnPath,
  summarizeToolFileEdits,
  type SummarizedFileEdit,
  type TurnDiff,
  type TurnDiffCounts,
  type TurnDiffFile,
} from "./turnDiff";

export type { TurnDiff } from "./turnDiff";

type StepsClause =
  | { kind: "edited" | "read"; count: number; fileName?: string }
  | { kind: "ran_commands" | "started_subagents" | "fetched_pages"; count: number }
  | { kind: "ran_tests" | "searched_web" | "searched_codebase" };

export interface FinishedStepsSummary {
  primary: StepsClause;
  secondary?: StepsClause;
  diff?: TurnDiffCounts;
  omittedCount?: number;
}

const TEST_COMMAND_BODY =
  /\s*(?:\w+=\S*\s+|timeout\s+(?:-k\s+\S+\s+)?\S+\s+)*(?:(?:npx|bunx|pnpm|npm|yarn|bun|deno|uv|cargo|go|swift|make|python3?)\s+(?:(?:run|exec|dlx|-\S+)\s+)*(?:test|unittest|vitest|jest|pytest|playwright\s+test)|vitest|jest|pytest|playwright\s+test)(?=[\s:;]|$)/;
const LEADING_TEST_COMMAND = new RegExp(`^${TEST_COMMAND_BODY.source}`);
const ANY_TEST_COMMAND = new RegExp(`(?:^|&&|\\|\\||;)${TEST_COMMAND_BODY.source}`);

export function turnDiffs(blocks: readonly TimelineBlock[], cwd: string | null) {
  const replies = new Map<string, TurnDiff>();
  const steps = new Map<string, string>();
  let reply: string | null = null;
  let omittedFiles = 0;
  const groups: string[] = [];
  const files = new Map<
    string,
    {
      path: string;
      absolutePath: string | null;
      added: number;
      removed: number;
      oldPath?: string | undefined;
      truncated?: boolean | undefined;
      items: ToolItem[];
    }
  >();
  const finish = () => {
    if (reply && files.size) {
      const list: TurnDiffFile[] = [...files.values()];
      let added = 0;
      let removed = 0;
      for (const file of list) {
        added += file.added;
        removed += file.removed;
      }
      replies.set(reply, {
        key: reply,
        files: list,
        added,
        removed,
        ...(omittedFiles > 0 ? { omittedFiles } : {}),
      });
      for (const key of groups) steps.set(key, reply);
    }
    reply = null;
    omittedFiles = 0;
    files.clear();
    groups.length = 0;
  };
  const recordFile = (item: ToolItem, file: SummarizedFileEdit) => {
    if (!file.path) return;
    const { path, absolutePath } = normalizeTurnPath(file.path, cwd);
    const row = files.get(path);
    if (!row) {
      files.set(path, {
        path,
        absolutePath,
        added: file.added,
        removed: file.removed,
        ...(file.oldPath ? { oldPath: file.oldPath } : {}),
        ...(file.truncated ? { truncated: true } : {}),
        items: [item],
      });
      return;
    }
    row.added += file.added;
    row.removed += file.removed;
    if (file.oldPath && !row.oldPath) row.oldPath = file.oldPath;
    if (file.truncated) row.truncated = true;
    if (row.items.at(-1) !== item) row.items.push(item);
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
      const summary = summarizeToolFileEdits(item);
      omittedFiles += summary.omittedFiles;
      for (const file of summary.files) recordFile(item, file);
    }
  }
  finish();
  return { replies, steps };
}

export function sameTurnDiffs(
  a: ReturnType<typeof turnDiffs>,
  b: ReturnType<typeof turnDiffs>,
): boolean {
  if (a === b) return true;
  if (a.replies.size !== b.replies.size || a.steps.size !== b.steps.size) return false;
  for (const [key, reply] of a.steps) {
    if (b.steps.get(key) !== reply) return false;
  }
  for (const [key, diffA] of a.replies) {
    const diffB = b.replies.get(key);
    if (!diffB || !sameValue(diffA, diffB)) return false;
  }
  return true;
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
      for (const file of summarizeToolFileEdits(item).files) {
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
