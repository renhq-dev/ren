import { HUNK_HEADER } from "../git/lineDiff";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { readText } from "./toolMeta";
import { fileBaseName } from "../links";
import type { TimelineItem } from "./timeline";
import { describeStep } from "./toolCalls";

type StepsClause =
  | { kind: "edited"; count: number; fileName?: string }
  | { kind: "ran_tests" }
  | { kind: "ran_commands"; count: number }
  | { kind: "started_subagents"; count: number }
  | { kind: "searched_web" }
  | { kind: "fetched_pages"; count: number }
  | { kind: "read"; count: number; fileName?: string }
  | { kind: "searched_codebase" };

interface StepsDiffCounts {
  added: number;
  removed: number;
}

export interface FinishedStepsSummary {
  primary: StepsClause;
  secondary?: StepsClause;
  diff?: StepsDiffCounts;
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

function unifiedDiffPaths(unifiedDiff: string): string[] {
  const paths: string[] = [];
  let oldLeft = 0;
  let newLeft = 0;
  let bareHunk = false;
  let pending: string | null = null;
  let prevMinus = "";
  const flush = () => {
    if (pending) paths.push(pending);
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
  return paths;
}

function singleFileName(paths: ReadonlySet<string>): string | undefined {
  if (paths.size !== 1) return undefined;
  const [first] = paths;
  const name = first !== undefined ? fileBaseName(first) : "";
  return name || undefined;
}

function sameStepsClause(a: StepsClause | undefined, b: StepsClause | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case "edited":
      return b.kind === "edited" && a.count === b.count && a.fileName === b.fileName;
    case "read":
      return b.kind === "read" && a.count === b.count && a.fileName === b.fileName;
    case "ran_commands":
      return b.kind === "ran_commands" && a.count === b.count;
    case "started_subagents":
      return b.kind === "started_subagents" && a.count === b.count;
    case "fetched_pages":
      return b.kind === "fetched_pages" && a.count === b.count;
    case "ran_tests":
    case "searched_web":
    case "searched_codebase":
      return true;
    default:
      return a satisfies never;
  }
}

function sameStepsDiffCounts(
  a: StepsDiffCounts | undefined,
  b: StepsDiffCounts | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.added === b.added && a.removed === b.removed;
}

export function sameFinishedStepsSummary(
  a: FinishedStepsSummary,
  b: FinishedStepsSummary,
): boolean {
  return (
    sameStepsClause(a.primary, b.primary) &&
    sameStepsClause(a.secondary, b.secondary) &&
    sameStepsDiffCounts(a.diff, b.diff)
  );
}

function formatStepsClauseLead(clause: StepsClause, translator: Translator): string {
  switch (clause.kind) {
    case "edited":
      return clause.fileName
        ? translator.t("format.steps.lead.editedFile", { fileName: clause.fileName })
        : translator.t("format.steps.lead.editedFiles", { count: clause.count });
    case "ran_tests":
      return translator.t("format.steps.lead.ranTests");
    case "ran_commands":
      return translator.t("format.steps.lead.ranCommands", { count: clause.count });
    case "started_subagents":
      return translator.t("format.steps.lead.startedSubagents", { count: clause.count });
    case "searched_web":
      return translator.t("format.steps.lead.searchedWeb");
    case "fetched_pages":
      return translator.t("format.steps.lead.fetchedPages", { count: clause.count });
    case "read":
      return clause.fileName
        ? translator.t("format.steps.lead.readFile", { fileName: clause.fileName })
        : translator.t("format.steps.lead.readFiles", { count: clause.count });
    case "searched_codebase":
      return translator.t("format.steps.lead.searchedCodebase");
    default:
      return clause satisfies never;
  }
}

function formatStepsClauseContinuation(clause: StepsClause, translator: Translator): string {
  switch (clause.kind) {
    case "edited":
      return clause.fileName
        ? translator.t("format.steps.cont.editedFile", { fileName: clause.fileName })
        : translator.t("format.steps.cont.editedFiles", { count: clause.count });
    case "ran_tests":
      return translator.t("format.steps.cont.ranTests");
    case "ran_commands":
      return translator.t("format.steps.cont.ranCommands", { count: clause.count });
    case "started_subagents":
      return translator.t("format.steps.cont.startedSubagents", { count: clause.count });
    case "searched_web":
      return translator.t("format.steps.cont.searchedWeb");
    case "fetched_pages":
      return translator.t("format.steps.cont.fetchedPages", { count: clause.count });
    case "read":
      return clause.fileName
        ? translator.t("format.steps.cont.readFile", { fileName: clause.fileName })
        : translator.t("format.steps.cont.readFiles", { count: clause.count });
    case "searched_codebase":
      return translator.t("format.steps.cont.searchedCodebase");
    default:
      return clause satisfies never;
  }
}

export function formatStepsSummaryLabel(
  summary: FinishedStepsSummary,
  translator: Translator = i18n(),
): string {
  const lead = formatStepsClauseLead(summary.primary, translator);
  if (summary.diff || !summary.secondary) return lead;
  return translator.t("format.steps.pair", {
    primary: lead,
    secondary: formatStepsClauseContinuation(summary.secondary, translator),
  });
}

export function formatStepsSecondaryHeader(
  clause: StepsClause,
  translator: Translator = i18n(),
): string {
  return translator.t("format.steps.secondaryHeader", {
    secondary: formatStepsClauseContinuation(clause, translator),
  });
}

export function formatStepsSecondaryTooltip(
  clause: StepsClause,
  translator: Translator = i18n(),
): string {
  return formatStepsClauseContinuation(clause, translator);
}

export function summarizeFinishedSteps(
  items: readonly TimelineItem[],
): FinishedStepsSummary | null {
  const counts = { tests: 0, command: 0, subagent: 0, web: 0, fetch: 0, search: 0 };
  const edited = new Set<string>();
  const read = new Set<string>();
  let added = 0;
  let removed = 0;

  for (const item of items) {
    if (item.type !== "tool_call" || item.status === "running" || item.status === "canceled")
      continue;
    const step = describeStep(item);
    const { action } = step;
    const { detail } = item;
    const failed = item.status === "failed";
    if (!action || (failed && action !== "command")) continue;
    if (action === "edit") {
      const rawDiff = detail.type === "edit" ? readText(detail.unifiedDiff) : "";
      const diffPaths = rawDiff ? unifiedDiffPaths(rawDiff) : [];
      if (diffPaths.length > 1) {
        for (const path of diffPaths) edited.add(path);
      } else {
        const path = "filePath" in detail ? readText(detail.filePath) : "";
        edited.add(path || diffPaths[0] || "");
      }
      if (step.result?.kind === "diff") {
        added += step.result.added;
        removed += step.result.removed;
      }
    } else if (action === "read") {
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
  if (counts.tests > 0) clauses.push({ kind: "ran_tests" });
  if (counts.command > 0) clauses.push({ kind: "ran_commands", count: counts.command });
  if (counts.subagent > 0) clauses.push({ kind: "started_subagents", count: counts.subagent });
  if (counts.web > 0) clauses.push({ kind: "searched_web" });
  if (counts.fetch > 0) clauses.push({ kind: "fetched_pages", count: counts.fetch });
  if (read.size > 0) {
    const fileName = singleFileName(read);
    clauses.push({ kind: "read", count: read.size, ...(fileName ? { fileName } : {}) });
  }
  if (counts.search > 0) clauses.push({ kind: "searched_codebase" });

  const primary = clauses[0];
  if (!primary) return null;
  const secondary = clauses[1];
  return {
    primary,
    ...(secondary ? { secondary } : {}),
    ...(added || removed ? { diff: { added, removed } } : {}),
  };
}
