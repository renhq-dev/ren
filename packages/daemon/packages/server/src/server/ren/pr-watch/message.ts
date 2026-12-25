import {
  WAKE_EVENTS,
  type EndReason,
  type WakeEventKind,
  type WakeEvent,
} from "@ren/protocol/ren/pr-watch";

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "unknown head";
}

function withUrl(text: string, url: string | null | undefined): string {
  return url ? `${text} ${url}` : text;
}

function describeEvent(event: WakeEvent): string {
  const pr = `${event.repo}#${event.number}`;
  switch (event.kind) {
    case "check_failed": {
      const left =
        event.pending > 0
          ? `, ${event.pending} ${event.pending === 1 ? "check" : "checks"} still running`
          : "";
      const why = event.check.description ? ` (${event.check.description})` : "";
      return withUrl(
        `${pr}: check ${event.check.name} failed on ${shortSha(event.headSha)}${left}${why}.`,
        event.check.url,
      );
    }
    case "checks_finished": {
      const parts = [`${event.passed} passed`];
      if (event.failed.length > 0) {
        parts.push(
          `${event.failed.length} failed: ${event.failed.map((check) => withUrl(check.name, check.url)).join(", ")}`,
        );
      }
      for (const check of event.other) {
        const why = check.description ? `: ${check.description}` : "";
        parts.push(withUrl(`${check.name} ${check.state}${why}`, check.url));
      }
      return `${pr}: all checks finished on ${shortSha(event.headSha)}, ${parts.join("; ")}.`;
    }
    case "review_or_comment": {
      const what =
        event.type === "review"
          ? `review from ${event.author}${event.state ? ` (${event.state.toLowerCase().replace(/_/g, " ")})` : ""}`
          : event.type === "review_comment"
            ? `review comment from ${event.author}`
            : `comment from ${event.author}`;
      const where = event.path ? ` on ${event.path}${event.line ? `:${event.line}` : ""}` : "";
      const body = event.excerpt ? `: "${event.excerpt}"` : "";
      return withUrl(`${pr}: ${what}${where}${body}`, event.url);
    }
    case "ready_to_merge":
      return `${pr}: ready to merge on ${shortSha(event.headSha)} (merge state ${event.mergeState.toLowerCase()}).`;
    case "conflicts":
      return `${pr}: has merge conflicts on ${shortSha(event.headSha)}.`;
    case "merged_or_closed":
      return event.state === "merged"
        ? `${pr}: merged${event.mergeCommitSha ? ` as ${shortSha(event.mergeCommitSha)}` : ""}.`
        : `${pr}: closed without merging.`;
    case "workflow_finished":
      return withUrl(
        `${pr}: workflow ${event.workflow} finished with ${event.conclusion} on ${shortSha(event.sha)} (run ${event.runId}).`,
        event.url,
      );
    case "after_merge": {
      const parts = [
        ...event.finished.map((target) => withUrl(`${target.name} finished`, target.url)),
        ...event.failed.map((target) => withUrl(`${target.name} failed`, target.url)),
        ...event.missing.map((name) => `${name} didn't start within 30 minutes`),
      ];
      return `${pr}: after the merge as ${shortSha(event.sha)}, ${parts.join("; ")}.`;
    }
    case "watch_error":
      return `${pr}: ${event.message}`;
    default:
      return event satisfies never;
  }
}

const ENDINGS: Record<EndReason, string> = {
  merged: "merged",
  closed: "closed",
  workflow_finished: "workflow finished",
  after_merge: "runs after merge finished",
  stopped: "stopped",
  archived: "thread archived",
  replaced: "replaced by a newer watch",
  error: "error",
};

export function endingLabel(reason: EndReason): string {
  return ENDINGS[reason];
}

export function formatWake(
  watchId: string,
  events: readonly WakeEvent[],
  ending: EndReason | null,
): string {
  const lines = [`PR watch ${watchId}:`, ...events.map((event) => `- ${describeEvent(event)}`)];
  lines.push(
    ending
      ? `This watch has ended (${endingLabel(ending)}).`
      : "The watch continues and wakes this thread again on the next event. Stop it with stop_pull_request_watch.",
  );
  return lines.join("\n");
}

const WAKE_PHRASES: Record<WakeEventKind, string> = {
  check_failed: "a check fails",
  checks_finished: "checks finish",
  review_or_comment: "someone reviews or comments",
  ready_to_merge: "it's ready to merge",
  conflicts: "it has conflicts",
  merged_or_closed: "it merges or closes",
  workflow_finished: "the workflow finishes after merge",
  after_merge: "what runs after merge finishes",
};

export function wakeSummary(wakeOn: readonly WakeEventKind[], workflow: string | null): string {
  const phrases = WAKE_EVENTS.filter((kind) => wakeOn.includes(kind)).map((kind) =>
    kind === "workflow_finished" && workflow
      ? `${workflow} finishes after merge`
      : WAKE_PHRASES[kind],
  );
  if (!wakeOn.includes("merged_or_closed")) phrases.push("it closes without merging");
  if (phrases.length === 0) return "Wakes on nothing";
  if (phrases.length === 1) return `Wakes when ${phrases[0]}`;
  return `Wakes when ${phrases.slice(0, -1).join(", ")}, or ${phrases[phrases.length - 1]}`;
}
