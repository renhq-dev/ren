import type { WakeEvent, WakeView, WatchedStatus } from "@ren/protocol/ren/pr-watch";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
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

function afterMergeVerb(
  event: Extract<WakeEvent, { kind: "after_merge" }>,
  translator: Translator,
): {
  verb: string;
  danger: boolean;
} {
  if (event.failed.length > 0)
    return {
      verb: translator.t("rightSidebar.prWake.phrase.targetFailed", {
        target: targetLabel(
          event.failed.map((entry) => entry.name),
          translator,
        ),
      }),
      danger: true,
    };
  if (event.missing.length > 0)
    return {
      verb: translator.t("rightSidebar.prWake.phrase.targetDidNotStart", {
        target: targetLabel(event.missing, translator),
      }),
      danger: false,
    };
  return {
    verb: translator.t("rightSidebar.prWake.phrase.targetFinished", {
      target: event.target || translator.t("rightSidebar.prWake.postMergeChecks"),
    }),
    danger: false,
  };
}

function verbOf(event: WakeEvent, translator: Translator): { verb: string; danger: boolean } {
  switch (event.kind) {
    case "check_failed":
      return { verb: translator.t("rightSidebar.prWake.verb.failedCheck"), danger: true };
    case "checks_finished":
      return event.failed.length > 0
        ? { verb: translator.t("rightSidebar.prWake.verb.failedChecks"), danger: true }
        : { verb: translator.t("rightSidebar.prWake.verb.passedChecks"), danger: false };
    case "review_or_comment": {
      const state = reviewState(event);
      if (state === "APPROVED")
        return { verb: translator.t("rightSidebar.prWake.verb.approved"), danger: false };
      if (state === "CHANGES_REQUESTED")
        return { verb: translator.t("rightSidebar.prWake.verb.changesRequested"), danger: false };
      return {
        verb:
          event.type === "review"
            ? translator.t("rightSidebar.prWake.verb.gotReview")
            : translator.t("rightSidebar.prWake.verb.gotComment"),
        danger: false,
      };
    }
    case "conflicts":
      return { verb: translator.t("rightSidebar.prWake.verb.hasConflicts"), danger: false };
    case "ready_to_merge":
      return { verb: translator.t("rightSidebar.prWake.verb.readyToMerge"), danger: false };
    case "merged_or_closed":
      return {
        verb:
          event.state === "closed"
            ? translator.t("rightSidebar.prWake.verb.closed")
            : translator.t("rightSidebar.prWake.verb.merged"),
        danger: false,
      };
    case "workflow_finished": {
      const danger = FAILED_CONCLUSIONS.has(event.conclusion.toLowerCase());
      return {
        verb: danger
          ? translator.t("rightSidebar.prWake.phrase.targetFailed", { target: event.workflow })
          : translator.t("rightSidebar.prWake.phrase.targetFinished", { target: event.workflow }),
        danger,
      };
    }
    case "after_merge":
      return afterMergeVerb(event, translator);
    case "watch_error":
      return { verb: translator.t("rightSidebar.prWake.verb.stoppedWatching"), danger: true };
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

function topPreview(top: WakeEvent, events: readonly WakeEvent[], translator: Translator): string {
  const sep = translator.t("rightSidebar.prWake.partSeparator");
  switch (top.kind) {
    case "check_failed": {
      const failed = events.filter((event) => event.kind === "check_failed");
      const pending = failed[failed.length - 1]?.pending ?? top.pending;
      return [
        translator.t("rightSidebar.prWake.phrase.targetFailed", {
          target: joinList(checkNames(events), translator),
        }),
        pending > 0
          ? translator.t("rightSidebar.prWake.phrase.runningCount", { count: pending })
          : "",
      ]
        .filter(Boolean)
        .join(sep);
    }
    case "checks_finished": {
      const passed =
        top.passed > 0
          ? translator.t("rightSidebar.prWake.phrase.passedCount", { count: top.passed })
          : "";
      if (top.failed.length > 0)
        return [
          translator.t("rightSidebar.prWake.phrase.targetFailed", {
            target: joinList(
              top.failed.map((check) => check.name),
              translator,
            ),
          }),
          passed,
        ]
          .filter(Boolean)
          .join(sep);
      return [
        passed,
        top.other.length > 0
          ? translator.t("rightSidebar.prWake.phrase.skippedCount", { count: top.other.length })
          : "",
      ]
        .filter(Boolean)
        .join(sep);
    }
    case "review_or_comment":
      if (top.excerpt)
        return top.author
          ? translator.t("rightSidebar.prWake.phrase.authorExcerpt", {
              author: top.author,
              excerpt: top.excerpt,
            })
          : top.excerpt;
      return top.author
        ? translator.t("rightSidebar.prWake.phrase.fromAuthor", { author: top.author })
        : "";
    case "workflow_finished":
      return translator.t("rightSidebar.prWake.phrase.mergedAsSentence", {
        sha: shortSha(top.sha),
      });
    case "after_merge": {
      const sha = shortSha(top.sha);
      if (top.failed.length === 0 && top.missing.length > 0) {
        return translator.t("rightSidebar.prWake.phrase.noRunsAfterTimeout", {
          count: top.missing.length,
          target: targetLabel(top.missing, translator),
          sha,
        });
      }
      const parts = [
        top.failed.length > 0 && top.missing.length > 0
          ? translator.t("rightSidebar.prWake.phrase.targetDidNotStart", {
              target: targetLabel(top.missing, translator),
            })
          : "",
        top.finished.length > 0 && top.failed.length + top.missing.length > 0
          ? translator.t("rightSidebar.prWake.phrase.targetFinished", {
              target: targetLabel(
                top.finished.map((entry) => entry.name),
                translator,
              ),
            })
          : "",
      ].filter(Boolean);
      parts.push(
        parts.length > 0
          ? translator.t("rightSidebar.prWake.phrase.mergedAsInline", { sha })
          : translator.t("rightSidebar.prWake.phrase.mergedAsSentence", { sha }),
      );
      return parts.join(sep);
    }
    case "watch_error":
      return top.message;
    case "conflicts":
    case "merged_or_closed":
    case "ready_to_merge":
    default:
      return "";
  }
}

function foldedPhrase(
  event: WakeEvent,
  events: readonly WakeEvent[],
  translator: Translator,
): string {
  switch (event.kind) {
    case "check_failed":
      return translator.t("rightSidebar.prWake.phrase.targetFailed", {
        target: joinList(checkNames(events), translator),
      });
    case "checks_finished":
      return event.failed.length > 0
        ? translator.t("rightSidebar.prWake.phrase.targetFailed", {
            target: joinList(
              event.failed.map((check) => check.name),
              translator,
            ),
          })
        : translator.t("rightSidebar.prWake.phrase.checksPassed");
    case "review_or_comment": {
      const state = reviewState(event);
      if (state === "APPROVED") {
        return event.author
          ? translator.t("rightSidebar.prWake.phrase.approvedBy", { author: event.author })
          : translator.t("rightSidebar.prWake.phrase.approved");
      }
      if (state === "CHANGES_REQUESTED") {
        return event.author
          ? translator.t("rightSidebar.prWake.phrase.changesRequestedBy", { author: event.author })
          : translator.t("rightSidebar.prWake.phrase.changesRequested");
      }
      if (event.type === "review") {
        return event.author
          ? translator.t("rightSidebar.prWake.phrase.reviewFrom", { author: event.author })
          : translator.t("rightSidebar.prWake.phrase.review");
      }
      return event.author
        ? translator.t("rightSidebar.prWake.phrase.commentFrom", { author: event.author })
        : translator.t("rightSidebar.prWake.phrase.comment");
    }
    case "conflicts":
      return translator.t("rightSidebar.prWake.phrase.conflicts");
    case "ready_to_merge":
      return translator.t("rightSidebar.prWake.phrase.readyToMerge");
    case "merged_or_closed":
      return event.state === "closed"
        ? translator.t("rightSidebar.prWake.phrase.closed")
        : translator.t("rightSidebar.prWake.phrase.merged");
    case "workflow_finished":
    case "after_merge":
      return verbOf(event, translator).verb;
    case "watch_error":
      return event.message;
    default:
      return event satisfies never;
  }
}

function bodyOf(
  events: readonly WakeEvent[],
  summarize: (shown: WakeEvent | null) => string,
  translator: Translator,
): PrWakeBody | null {
  const review = events
    .toSorted((a, b) => significance(a) - significance(b))
    .find((event) => event.kind === "review_or_comment");
  const links: PrWakeLink[] = [];
  const seen = new Set<string>();
  const link = (label: string, url: string | null) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    links.push({ label, url });
  };
  if (review)
    link(
      review.type === "review"
        ? translator.t("rightSidebar.prWake.link.viewReview")
        : translator.t("rightSidebar.prWake.link.viewComment"),
      review.url,
    );
  for (const event of events) {
    if (event.kind === "check_failed")
      link(
        translator.t("rightSidebar.prWake.link.viewCheckLog", { name: event.check.name }),
        event.check.url,
      );
    if (event.kind === "checks_finished")
      for (const check of event.failed)
        link(
          translator.t("rightSidebar.prWake.link.viewCheckLog", { name: check.name }),
          check.url,
        );
    if (event.kind === "workflow_finished")
      link(
        translator.t("rightSidebar.prWake.link.viewWorkflowRun", { name: event.workflow }),
        event.url,
      );
    if (event.kind === "after_merge") {
      for (const target of [...event.failed, ...event.finished])
        link(
          translator.t("rightSidebar.prWake.link.viewWorkflowRun", { name: target.name }),
          target.url,
        );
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
  translator: Translator,
): (PrWakeCard & { rank: number }) | null {
  const top = events.toSorted((a, b) => significance(a) - significance(b))[0];
  if (!top) return null;
  const status = lookup?.(top.repo, top.number) ?? null;
  const { verb, danger } = verbOf(top, translator);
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
  const sep = translator.t("rightSidebar.prWake.partSeparator");
  const summarize = (skip: WakeEvent | null) =>
    [
      ...new Set(
        shown
          .filter((event) => event !== skip || (event !== top && DECISIONS.has(reviewState(event))))
          .map((event) =>
            event === top
              ? topPreview(top, events, translator)
              : foldedPhrase(event, events, translator),
          )
          .filter(Boolean),
      ),
    ].join(sep);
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
    body: bodyOf(events, summarize, translator),
    rank: (danger ? 0 : 100) + significance(top),
  };
}

export function prWakeCards(
  record: Pick<WakeView, "events">,
  lookup?: PrStatusLookup,
  translator: Translator = i18n(),
): PrWakeCard[] {
  const byPr = new Map<string, WakeEvent[]>();
  for (const event of record.events) {
    const key = `${event.repo.toLowerCase()}#${event.number}`;
    byPr.set(key, [...(byPr.get(key) ?? []), event]);
  }
  return [...byPr.values()]
    .map((events) => cardFor(events, lookup, translator))
    .filter((card) => card !== null)
    .sort((a, b) => a.rank - b.rank || a.number - b.number || a.repo.localeCompare(b.repo))
    .map(({ rank: _rank, ...card }) => card);
}
