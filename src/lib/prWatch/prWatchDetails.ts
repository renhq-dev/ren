import { prWatchWorkId, type WatchedStatus, type WatchView } from "@ren/protocol/ren/pr-watch";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { prUrlOf, targetLabel, watchSummary } from "./prWatchCore";
import type { PrGlyph } from "./prWatch";

export interface PrWatchRow {
  key: string;
  watchId: string;
  pr: string;
  url: string;
  repo: string;
  number: number;
  title: string;
  glyph: PrGlyph;
  word: string;
  danger: boolean;
  rank: number;
  summary: string[];
}

const READY_STATES = new Set(["CLEAN", "HAS_HOOKS"]);

function hasConflicts(status: WatchedStatus): boolean {
  return (
    (status.mergeStateStatus ?? "").toUpperCase() === "DIRTY" ||
    (status.mergeable ?? "").toUpperCase() === "CONFLICTING"
  );
}

function isReady(status: WatchedStatus): boolean {
  if (status.isDraft) return false;
  const merge = (status.mergeStateStatus ?? "").toUpperCase();
  if (READY_STATES.has(merge)) return true;
  return merge === "UNSTABLE" && status.checks.failed.length === 0 && status.checks.pending === 0;
}

export function prStateWord(
  status: WatchedStatus,
  watch: Pick<WatchView, "wakeOn" | "workflow">,
  translator: Translator = i18n(),
): { word: string; danger: boolean; rank: number } {
  if (status.error)
    return {
      word: translator.t("rightSidebar.prWatch.state.couldNotRefresh"),
      danger: true,
      rank: 0,
    };
  if (status.state === "merged") {
    const names = watch.wakeOn.includes("after_merge")
      ? (status.afterMerge ?? [])
      : watch.wakeOn.includes("workflow_finished") && watch.workflow
        ? [watch.workflow]
        : [];
    return {
      word:
        names.length > 0
          ? translator.t("rightSidebar.prWatch.state.waitingFor", {
              target: targetLabel(names, translator),
            })
          : translator.t("rightSidebar.prWatch.state.waitingAfterMerge"),
      danger: false,
      rank: 8,
    };
  }
  const failed = status.checks.failed;
  if (failed.length === 1 && failed[0])
    return {
      word: translator.t("rightSidebar.prWatch.state.checkFailed", { name: failed[0].name }),
      danger: true,
      rank: 1,
    };
  if (failed.length > 1)
    return {
      word: translator.t("rightSidebar.prWatch.state.checksFailed", { count: failed.length }),
      danger: true,
      rank: 1,
    };
  if ((status.reviewDecision ?? "").toUpperCase() === "CHANGES_REQUESTED")
    return {
      word: translator.t("rightSidebar.prWatch.state.changesRequested"),
      danger: false,
      rank: 2,
    };
  if (hasConflicts(status))
    return { word: translator.t("rightSidebar.prWatch.state.conflicts"), danger: false, rank: 3 };
  if (status.checks.pending > 0)
    return {
      word: translator.t("rightSidebar.prWatch.state.checksRunning"),
      danger: false,
      rank: 4,
    };
  if (status.isDraft)
    return { word: translator.t("rightSidebar.prWatch.state.draft"), danger: false, rank: 5 };
  if (isReady(status))
    return { word: translator.t("rightSidebar.prWatch.state.ready"), danger: false, rank: 7 };
  return { word: translator.t("rightSidebar.prWatch.state.inReview"), danger: false, rank: 6 };
}

function glyphOf(status: WatchedStatus): PrGlyph {
  if (status.state === "merged") return "merged";
  if (status.state === "closed") return "closed";
  return status.isDraft ? "draft" : "open";
}

function prMatches(url: string, status: WatchedStatus): boolean {
  const match = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i.exec(url);
  const repo = match?.[1];
  const number = match?.[2];
  if (!repo || !number) return url === status.url;
  return Number(number) === status.number && repo.toLowerCase() === status.repo.toLowerCase();
}

export function prWatchRows(
  watches: readonly WatchView[],
  translator: Translator = i18n(),
): PrWatchRow[] {
  const rows: PrWatchRow[] = [];
  const seen = new Set<string>();
  for (const watch of watches) {
    if (watch.status !== "active") continue;
    for (const pr of watch.prs) {
      const status = watch.statuses.find((entry) => prMatches(pr, entry));
      if (!status || !status.watching || status.state === "closed") continue;
      const key = `${status.repo.toLowerCase()}#${status.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const state = prStateWord(status, watch, translator);
      rows.push({
        key,
        watchId: watch.id,
        pr,
        url: status.url || prUrlOf(status.repo, status.number),
        repo: status.repo,
        number: status.number,
        title: status.title,
        glyph: glyphOf(status),
        ...state,
        summary: watchSummary({ ...watch, afterMerge: status.afterMerge }, translator),
      });
    }
  }
  return rows.sort(
    (a, b) => a.rank - b.rank || a.number - b.number || a.repo.localeCompare(b.repo),
  );
}

const PR_WATCH_WORK_PREFIX = "daemon:change-request-watch:";

export function prWatchWorkItemId(row: Pick<PrWatchRow, "watchId" | "pr">): string {
  return `${PR_WATCH_WORK_PREFIX}${prWatchWorkId(row.watchId, row.pr)}`;
}

export const isPrWatchWork = (item: { id: string }) => item.id.startsWith(PR_WATCH_WORK_PREFIX);

export function withoutPrWatchWork<T extends { id: string }>(
  items: readonly T[],
  rows: readonly PrWatchRow[],
): T[] {
  const shown = new Set(rows.map(prWatchWorkItemId));
  return items.filter((item) => !shown.has(item.id));
}
