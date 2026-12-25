import type { WakeEvent, WakeView, WatchedStatus } from "@ren/protocol/ren/pr-watch";
import { joinList, prUrlOf, targetLabel } from "./prWatchCore";
import { shortSha, type PrGlyph } from "./prWatch";

interface PrWakeLink {
  label: string;
  url: string;
}

interface PrWakeBody {
  author: string | null;
  where: string | null;
  text: string | null;
  summary: string | null;
  links: PrWakeLink[];
}

export interface PrWakeCard {
  key: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  glyph: PrGlyph;
  verb: string;
  danger: boolean;
  preview: string;
  body: PrWakeBody | null;
}

type PrStatusLookup = (repo: string, number: number) => WatchedStatus | null;

const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure", "action_required"]);
const DECISIONS = new Set(["APPROVED", "CHANGES_REQUESTED"]);

function reviewState(event: WakeEvent): string {
  return event.kind === "review_or_comment" && event.type === "review"
    ? (event.state ?? "").toUpperCase()
    : "";
}

function significance(event: WakeEvent): number {
  switch (event.kind) {
    case "watch_error":
      return 0;
    case "after_merge":
    case "workflow_finished":
      return 1;
    case "merged_or_closed":
      return 2;
    case "checks_finished":
      return event.failed.length > 0 ? 3 : 7;
    case "check_failed":
      return 4;
    case "review_or_comment": {
      const state = reviewState(event);
      if (state === "CHANGES_REQUESTED") return 5;
      if (state === "APPROVED") return 9;
      return event.type === "review" ? 10 : 11;
    }
    case "conflicts":
      return 6;
    case "ready_to_merge":
      return 8;
    default:
      return event satisfies never;
  }
}

function afterMergeVerb(event: Extract<WakeEvent, { kind: "after_merge" }>): {
  verb: string;
  danger: boolean;
} {
  if (event.failed.length > 0)
    return { verb: `${targetLabel(event.failed.map((entry) => entry.name))} failed`, danger: true };
  if (event.missing.length > 0)
    return { verb: `${targetLabel(event.missing)} didn't start`, danger: false };
  return { verb: `${event.target || "post-merge checks"} finished`, danger: false };
}

function verbOf(event: WakeEvent): { verb: string; danger: boolean } {
  switch (event.kind) {
    case "check_failed":
      return { verb: "failed a check", danger: true };
    case "checks_finished":
      return event.failed.length > 0
        ? { verb: "failed checks", danger: true }
        : { verb: "passed checks", danger: false };
    case "review_or_comment": {
      const state = reviewState(event);
      if (state === "APPROVED") return { verb: "was approved", danger: false };
      if (state === "CHANGES_REQUESTED") return { verb: "has changes requested", danger: false };
      return { verb: event.type === "review" ? "got a review" : "got a comment", danger: false };
    }
    case "conflicts":
      return { verb: "has conflicts", danger: false };
    case "ready_to_merge":
      return { verb: "is ready to merge", danger: false };
    case "merged_or_closed":
      return { verb: event.state === "closed" ? "was closed" : "was merged", danger: false };
    case "workflow_finished": {
      const danger = FAILED_CONCLUSIONS.has(event.conclusion.toLowerCase());
      return { verb: `${event.workflow} ${danger ? "failed" : "finished"}`, danger };
    }
    case "after_merge":
      return afterMergeVerb(event);
    case "watch_error":
      return { verb: "stopped watching", danger: true };
    default:
      return event satisfies never;
  }
}

function checkNames(events: readonly WakeEvent[]): string[] {
  return [
    ...new Set(
      events.filter((event) => event.kind === "check_failed").map((event) => event.check.name),
    ),
  ];
}

function topPreview(top: WakeEvent, events: readonly WakeEvent[]): string {
  switch (top.kind) {
    case "check_failed": {
      const failed = events.filter((event) => event.kind === "check_failed");
      const pending = failed[failed.length - 1]?.pending ?? top.pending;
      return [`${joinList(checkNames(events))} failed`, pending > 0 ? `${pending} running` : ""]
        .filter(Boolean)
        .join(", ");
    }
    case "checks_finished": {
      const passed = top.passed > 0 ? `${top.passed} passed` : "";
      if (top.failed.length > 0)
        return [`${joinList(top.failed.map((check) => check.name))} failed`, passed]
          .filter(Boolean)
          .join(", ");
      return [passed, top.other.length > 0 ? `${top.other.length} skipped` : ""]
        .filter(Boolean)
        .join(", ");
    }
    case "review_or_comment":
      if (top.excerpt) return top.author ? `${top.author}: ${top.excerpt}` : top.excerpt;
      return top.author ? `From ${top.author}` : "";
    case "workflow_finished":
      return `Merged as ${shortSha(top.sha)}`;
    case "after_merge": {
      const sha = shortSha(top.sha);
      if (top.failed.length === 0 && top.missing.length > 0) {
        return `No ${targetLabel(top.missing)} ${top.missing.length === 1 ? "run" : "runs"} on ${sha} after 30 minutes`;
      }
      const parts = [
        top.failed.length > 0 && top.missing.length > 0
          ? `${targetLabel(top.missing)} didn't start`
          : "",
        top.finished.length > 0 && top.failed.length + top.missing.length > 0
          ? `${targetLabel(top.finished.map((entry) => entry.name))} finished`
          : "",
      ].filter(Boolean);
      parts.push(parts.length > 0 ? `merged as ${sha}` : `Merged as ${sha}`);
      return parts.join(", ");
    }
    case "watch_error":
      return top.message;
    default:
      return "";
  }
}

function foldedPhrase(event: WakeEvent, events: readonly WakeEvent[]): string {
  switch (event.kind) {
    case "check_failed":
      return `${joinList(checkNames(events))} failed`;
    case "checks_finished":
      return event.failed.length > 0
        ? `${joinList(event.failed.map((check) => check.name))} failed`
        : "checks passed";
    case "review_or_comment": {
      const state = reviewState(event);
      const by = event.author ? ` by ${event.author}` : "";
      if (state === "APPROVED") return `approved${by}`;
      if (state === "CHANGES_REQUESTED") return `changes requested${by}`;
      const from = event.author ? ` from ${event.author}` : "";
      return event.type === "review" ? `review${from}` : `comment${from}`;
    }
    case "conflicts":
      return "conflicts";
    case "ready_to_merge":
      return "ready to merge";
    case "merged_or_closed":
      return event.state === "closed" ? "closed" : "merged";
    case "workflow_finished":
    case "after_merge":
      return verbOf(event).verb;
    case "watch_error":
      return event.message;
    default:
      return event satisfies never;
  }
}

function bodyOf(
  events: readonly WakeEvent[],
  summarize: (shown: WakeEvent | null) => string,
): PrWakeBody | null {
  const review = [...events]
    .slice()
    .sort((a, b) => significance(a) - significance(b))
    .find((event) => event.kind === "review_or_comment");
  const links: PrWakeLink[] = [];
  const seen = new Set<string>();
  const link = (label: string, url: string | null) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    links.push({ label, url });
  };
  if (review) link(review.type === "review" ? "View review" : "View comment", review.url);
  for (const event of events) {
    if (event.kind === "check_failed") link(`View ${event.check.name} log`, event.check.url);
    if (event.kind === "checks_finished")
      for (const check of event.failed) link(`View ${check.name} log`, check.url);
    if (event.kind === "workflow_finished") link(`View ${event.workflow} run`, event.url);
    if (event.kind === "after_merge") {
      for (const target of [...event.failed, ...event.finished])
        link(`View ${target.name} run`, target.url);
    }
  }
  const text = review?.excerpt || null;
  if (!text && links.length === 0) return null;
  const where = review?.path ? `${review.path}${review.line ? `:${review.line}` : ""}` : null;
  const summary = summarize(text ? (review ?? null) : null) || null;
  return {
    author: text ? (review?.author ?? null) : null,
    where: text ? where : null,
    text,
    summary,
    links,
  };
}

function glyphOf(events: readonly WakeEvent[], status: WatchedStatus | null): PrGlyph {
  if (events.some((event) => event.kind === "merged_or_closed" && event.state === "closed"))
    return "closed";
  if (
    events.some(
      (event) =>
        event.kind === "after_merge" ||
        event.kind === "workflow_finished" ||
        event.kind === "merged_or_closed",
    )
  ) {
    return "merged";
  }
  return status?.state === "open" && status.isDraft ? "draft" : "open";
}

function cardFor(
  events: readonly WakeEvent[],
  lookup: PrStatusLookup | undefined,
): (PrWakeCard & { rank: number }) | null {
  const top = [...events].sort((a, b) => significance(a) - significance(b))[0];
  if (!top) return null;
  const status = lookup?.(top.repo, top.number) ?? null;
  const { verb, danger } = verbOf(top);
  const shown = [
    top,
    ...events
      .filter((event) => event !== top)
      .filter(
        (event) =>
          !(
            event.kind === "check_failed" &&
            (top.kind === "check_failed" || top.kind === "checks_finished")
          ),
      ),
  ];
  const summarize = (skip: WakeEvent | null) =>
    [
      ...new Set(
        shown
          .filter((event) => event !== skip || (event !== top && DECISIONS.has(reviewState(event))))
          .map((event) => (event === top ? topPreview(top, events) : foldedPhrase(event, events)))
          .filter(Boolean),
      ),
    ].join(", ");
  const preview = summarize(null);
  return {
    key: `${top.repo.toLowerCase()}#${top.number}`,
    repo: top.repo,
    number: top.number,
    title: events.find((event) => event.title)?.title || status?.title || "",
    url: status?.url || prUrlOf(top.repo, top.number),
    glyph: glyphOf(events, status),
    verb,
    danger,
    preview,
    body: bodyOf(events, summarize),
    rank: (danger ? 0 : 100) + significance(top),
  };
}

export function prWakeCards(
  record: Pick<WakeView, "events">,
  lookup?: PrStatusLookup,
): PrWakeCard[] {
  const byPr = new Map<string, WakeEvent[]>();
  for (const event of record.events) {
    const key = `${event.repo.toLowerCase()}#${event.number}`;
    byPr.set(key, [...(byPr.get(key) ?? []), event]);
  }
  return [...byPr.values()]
    .map((events) => cardFor(events, lookup))
    .filter((card) => card !== null)
    .slice()
    .sort((a, b) => a.rank - b.rank || a.number - b.number || a.repo.localeCompare(b.repo))
    .map(({ rank: _rank, ...card }) => card);
}
