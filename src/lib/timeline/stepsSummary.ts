import { HUNK_HEADER } from "../git/lineDiff";
import { readText } from "./daemonTools";
import { fileBaseName } from "../links";
import type { TimelineItem } from "./timeline";
import { describeStep, stepSlot } from "./toolCalls";

export interface StepsDiffSummary {
  added: number;
  removed: number;
  suffix: string;
}

export interface FinishedStepsSummary {
  label: string;
  diff?: StepsDiffSummary;
}

const TEST_COMMAND_BODY =
  /\s*(?:\w+=\S*\s+|timeout\s+(?:-k\s+\S+\s+)?\S+\s+)*(?:(?:npx|bunx|pnpm|npm|yarn|bun|deno|uv|cargo|go|swift|make|python3?)\s+(?:(?:run|exec|dlx|-\S+)\s+)*(?:test|unittest|vitest|jest|pytest|playwright\s+test)|vitest|jest|pytest|playwright\s+test)(?=[\s:;]|$)/;
const LEADING_TEST_COMMAND = new RegExp(`^${TEST_COMMAND_BODY.source}`);
const ANY_TEST_COMMAND = new RegExp(`(?:^|&&|\\|\\||;)${TEST_COMMAND_BODY.source}`);

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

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

function filesLabel(paths: ReadonlySet<string>): string {
  const [first] = paths;
  return (
    (paths.size === 1 && first !== undefined && fileBaseName(first)) || plural(paths.size, "file")
  );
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
    if (item.type !== "tool_call") continue;
    const step = describeStep(item);
    const { action } = step;
    const { status } = stepSlot(item);
    if (!action || (status !== "completed" && !(status === "failed" && action === "command")))
      continue;
    if (action === "edit") {
      const rawDiff = readText(item.detail?.unifiedDiff);
      const diffPaths = rawDiff ? unifiedDiffPaths(rawDiff) : [];
      if (diffPaths.length > 1) {
        for (const path of diffPaths) edited.add(path);
      } else {
        edited.add(readText(item.detail?.filePath) || diffPaths[0] || "");
      }
      if (step.result?.kind === "diff") {
        added += step.result.added;
        removed += step.result.removed;
      }
    } else if (action === "read") {
      read.add(readText(item.detail?.filePath));
    } else if (action === "command") {
      const commandText = readText(item.detail?.command) || step.target;
      if (
        status === "completed"
          ? ANY_TEST_COMMAND.test(commandText)
          : LEADING_TEST_COMMAND.test(commandText)
      ) {
        counts.tests += 1;
      } else {
        counts.command += 1;
      }
    } else {
      counts[action] += 1;
    }
  }

  const clauses = [
    edited.size > 0 && `edited ${filesLabel(edited)}`,
    counts.tests > 0 && "ran tests",
    counts.command > 0 && `ran ${plural(counts.command, "command")}`,
    counts.subagent > 0 && `started ${plural(counts.subagent, "subagent")}`,
    counts.web > 0 && "searched the web",
    counts.fetch > 0 && `fetched ${plural(counts.fetch, "page")}`,
    read.size > 0 && `read ${filesLabel(read)}`,
    counts.search > 0 && "searched codebase",
  ].filter((clause) => clause !== false);
  const firstClause = clauses[0];
  if (!firstClause) return null;

  const lead = (firstClause[0] ?? "").toUpperCase() + firstClause.slice(1);
  const suffix = clauses.length > 1 ? `, ${clauses[1]}` : "";
  return added || removed
    ? { label: lead, diff: { added, removed, suffix } }
    : { label: `${lead}${suffix}` };
}
