import type {
  WakeEventKind,
  CheckBrief,
  EventRef,
  PrState,
  PrStatus,
  WakeEvent,
} from "@ren/protocol/ren/pr-watch";
import { sliceSafeHead } from "../utils.js";
import type {
  CommitTarget,
  CommitTargets,
  PrActivity,
  PrCheck,
  PrCursor,
  PrSnapshot,
  WorkflowRun,
} from "./types.js";

export const WORKFLOW_GRACE_MS = 30 * 60_000;
const SEEN_ACTIVITY_CAP = 1000;
const EXCERPT_CHARS = 280;
const READY_STATES = new Set(["CLEAN", "HAS_HOOKS"]);
const PASSED_STATES = new Set<PrCheck["state"]>(["success", "skipped", "neutral"]);

export interface DetectOptions {
  wakeOn: readonly WakeEventKind[];
  ignore: readonly string[];
  workflow: string | null;
  now: number;
}

export type PrDone = "merged" | "closed" | "workflow_finished" | "after_merge" | null;

export interface DetectResult {
  cursor: PrCursor;
  events: WakeEvent[];
  done: PrDone;
  error: string | null;
}

export function emptyCursor(): PrCursor {
  return {
    baselined: false,
    head: null,
    failedKeys: [],
    finishedChecks: null,
    seenActivity: [],
    ready: null,
    conflicting: null,
    state: null,
    mergeCommitSha: null,
    mergedAt: null,
    workflowRunId: null,
    afterMerge: null,
    afterMergeBase: null,
    done: false,
  };
}

function normalizeName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\[bot\]$/, "");
}

function isIgnored(value: string | null | undefined, ignore: readonly string[]): boolean {
  if (!value) return false;
  const name = normalizeName(value);
  return ignore.some((entry) => normalizeName(entry) === name);
}

function relevantChecks(checks: readonly PrCheck[], ignore: readonly string[]): PrCheck[] {
  return checks.filter(
    (check) => !isIgnored(check.name, ignore) && !isIgnored(check.workflow, ignore),
  );
}

function checksFor(
  snap: Pick<PrSnapshot, "checks" | "hiddenChecks">,
  ignore: readonly string[],
): PrCheck[] {
  const checks = relevantChecks(snap.checks, ignore);
  const hidden = snap.hiddenChecks;
  if (!hidden || snap.checks.some((check) => check.state === hidden.state)) return checks;
  return [
    ...checks,
    {
      key: `rollup:more:${hidden.state}`,
      name: `${hidden.count} more checks`,
      workflow: null,
      state: hidden.state,
      url: null,
      description: null,
    },
  ];
}

function readyOf(snap: PrSnapshot, ignore: readonly string[]): boolean | null {
  if (snap.state !== "open") return false;
  if (snap.isDraft) return false;
  const merge = snap.mergeStateStatus?.toUpperCase() ?? "UNKNOWN";
  if (merge === "UNKNOWN") return null;
  if (merge === "UNSTABLE")
    return checksFor(snap, ignore).every((check) => PASSED_STATES.has(check.state));
  return READY_STATES.has(merge);
}

function conflictingOf(snap: PrSnapshot): boolean | null {
  if (snap.state !== "open") return false;
  const mergeable = snap.mergeable?.toUpperCase() ?? "UNKNOWN";
  if (mergeable === "CONFLICTING" || snap.mergeStateStatus?.toUpperCase() === "DIRTY") return true;
  if (mergeable === "MERGEABLE") return false;
  return null;
}

function brief(check: PrCheck): CheckBrief {
  return { name: check.name, url: check.url, description: check.description };
}

function excerpt(body: string): string {
  const flat = body
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length <= EXCERPT_CHARS ? flat : `${sliceSafeHead(flat, EXCERPT_CHARS - 1)}…`;
}

function isQuietReview(activity: PrActivity): boolean {
  return (
    activity.type === "review" &&
    (activity.state ?? "").toUpperCase() === "COMMENTED" &&
    !activity.body.trim()
  );
}

type PostMergeCheck = { kind: "workflow_finished"; workflow: string } | { kind: "after_merge" };

export function postMergeChecks({
  wakeOn,
  workflow,
}: Pick<DetectOptions, "wakeOn" | "workflow">): PostMergeCheck[] {
  const checks: PostMergeCheck[] = [];
  if (workflow && wakeOn.includes("workflow_finished"))
    checks.push({ kind: "workflow_finished", workflow });
  if (wakeOn.includes("after_merge")) checks.push({ kind: "after_merge" });
  return checks;
}

function doneFor(state: PrState, options: DetectOptions): PrDone {
  if (state === "closed") return "closed";
  if (state === "merged" && postMergeChecks(options).length === 0) return "merged";
  return null;
}

function checksKey(head: string | null, checks: readonly PrCheck[]): string {
  return `${head ?? ""} ${checks
    .map((check) => check.key)
    .slice()
    .sort()
    .join(" ")}`;
}

function baseline(snap: PrSnapshot, options: DetectOptions): DetectResult {
  const checks = checksFor(snap, options.ignore);
  const allFinal = checks.length > 0 && checks.every((check) => check.state !== "pending");
  const done = doneFor(snap.state, options);
  return {
    cursor: {
      baselined: true,
      head: snap.headSha,
      failedKeys: checks.filter((check) => check.state === "failure").map((check) => check.key),
      finishedChecks: allFinal ? checksKey(snap.headSha, checks) : null,
      seenActivity: snap.activity.map((activity) => activity.id).slice(-SEEN_ACTIVITY_CAP),
      ready: readyOf(snap, options.ignore),
      conflicting: conflictingOf(snap),
      state: snap.state,
      mergeCommitSha: snap.mergeCommitSha,
      mergedAt: snap.state === "merged" ? options.now : null,
      workflowRunId: null,
      afterMerge: null,
      afterMergeBase: null,
      done: done !== null,
    },
    events: [],
    done,
    error: null,
  };
}

export function detect(previous: PrCursor, snap: PrSnapshot, options: DetectOptions): DetectResult {
  if (!previous.baselined) return baseline(snap, options);
  const wants = (kind: WakeEventKind) => options.wakeOn.includes(kind);
  const ref: EventRef = { repo: snap.repo, number: snap.number, title: snap.title };
  const events: WakeEvent[] = [];
  const cursor: PrCursor = {
    ...previous,
    failedKeys: [...previous.failedKeys],
    seenActivity: [...previous.seenActivity],
  };
  const open = snap.state === "open";

  if (snap.headSha !== cursor.head) {
    cursor.head = snap.headSha;
    cursor.failedKeys = [];
    cursor.finishedChecks = null;
  }

  const checks = checksFor(snap, options.ignore);
  const pending = checks.filter((check) => check.state === "pending").length;
  for (const check of checks) {
    if (check.state !== "failure" || cursor.failedKeys.includes(check.key)) continue;
    cursor.failedKeys.push(check.key);
    if (open && wants("check_failed")) {
      events.push({
        kind: "check_failed",
        ...ref,
        headSha: snap.headSha,
        pending,
        check: brief(check),
      });
    }
  }

  const finishedChecks = checksKey(snap.headSha, checks);
  if (pending > 0) {
    cursor.finishedChecks = null;
  } else if (checks.length > 0 && cursor.finishedChecks !== finishedChecks) {
    cursor.finishedChecks = finishedChecks;
    if (open && wants("checks_finished")) {
      events.push({
        kind: "checks_finished",
        ...ref,
        headSha: snap.headSha,
        passed: checks.filter((check) => check.state === "success").length,
        failed: checks.filter((check) => check.state === "failure").map(brief),
        other: checks
          .filter((check) => check.state !== "success" && check.state !== "failure")
          .map((check) => ({ ...brief(check), state: check.state })),
      });
    }
  }

  const author = snap.author ? normalizeName(snap.author) : null;
  const seen = new Set(cursor.seenActivity);
  for (const activity of snap.activity) {
    if (seen.has(activity.id)) continue;
    seen.add(activity.id);
    cursor.seenActivity.push(activity.id);
    if (!wants("review_or_comment") || isQuietReview(activity)) continue;
    if (normalizeName(activity.author) === author || isIgnored(activity.author, options.ignore))
      continue;
    events.push({
      kind: "review_or_comment",
      ...ref,
      author: activity.author.replace(/\[bot\]$/i, ""),
      type: activity.type,
      state: activity.state,
      path: activity.path,
      line: activity.line,
      url: activity.url,
      excerpt: excerpt(activity.body),
    });
  }
  if (cursor.seenActivity.length > SEEN_ACTIVITY_CAP) {
    const currentIds = new Set(snap.activity.map((activity) => activity.id));
    const older = cursor.seenActivity.filter((id) => !currentIds.has(id));
    const current = cursor.seenActivity.filter((id) => currentIds.has(id));
    cursor.seenActivity = [...older, ...current].slice(-SEEN_ACTIVITY_CAP);
  }

  const ready = readyOf(snap, options.ignore);
  if (ready !== null) {
    if (ready && cursor.ready !== true && wants("ready_to_merge")) {
      events.push({
        kind: "ready_to_merge",
        ...ref,
        headSha: snap.headSha,
        mergeState: snap.mergeStateStatus?.toUpperCase() ?? "CLEAN",
      });
    }
    cursor.ready = ready;
  }

  const conflicting = conflictingOf(snap);
  if (conflicting !== null) {
    if (conflicting && cursor.conflicting !== true && wants("conflicts")) {
      events.push({ kind: "conflicts", ...ref, headSha: snap.headSha });
    }
    cursor.conflicting = conflicting;
  }

  if (snap.state !== cursor.state) {
    if (snap.state === "merged") {
      cursor.mergeCommitSha = snap.mergeCommitSha;
      cursor.mergedAt = options.now;
      if (wants("merged_or_closed")) {
        events.push({
          kind: "merged_or_closed",
          ...ref,
          state: "merged",
          mergeCommitSha: snap.mergeCommitSha,
        });
      }
    } else if (snap.state === "closed") {
      events.push({ kind: "merged_or_closed", ...ref, state: "closed", mergeCommitSha: null });
    }
    cursor.state = snap.state;
  }
  if (snap.state === "merged" && !cursor.mergeCommitSha)
    cursor.mergeCommitSha = snap.mergeCommitSha;

  const done = doneFor(snap.state, options);
  cursor.done = done !== null || (previous.done && snap.state === previous.state);
  return { cursor, events, done, error: null };
}

export function detectWorkflow(
  previous: PrCursor,
  ref: EventRef,
  runs: readonly WorkflowRun[],
  options: DetectOptions,
): DetectResult & { latestRun: WorkflowRun | null } {
  const cursor = { ...previous };
  const workflow = options.workflow;
  const idle = { cursor, events: [], done: null, error: null, latestRun: null };
  if (cursor.done || !workflow || cursor.state !== "merged" || !cursor.mergeCommitSha) return idle;
  let latest: WorkflowRun | null = null;
  for (const run of runs) {
    if (run.headSha === cursor.mergeCommitSha && (!latest || run.id > latest.id)) latest = run;
  }
  if (latest?.status === "completed" && latest.id !== cursor.workflowRunId) {
    cursor.workflowRunId = latest.id;
    cursor.done = true;
    return {
      latestRun: latest,
      cursor,
      events: [
        {
          kind: "workflow_finished",
          repo: ref.repo,
          number: ref.number,
          title: ref.title,
          workflow: latest.name,
          conclusion: latest.conclusion ?? "unknown",
          runId: latest.id,
          url: latest.url,
          sha: latest.headSha,
        },
      ],
      done: "workflow_finished",
      error: null,
    };
  }
  if (!latest && cursor.mergedAt !== null && options.now - cursor.mergedAt > WORKFLOW_GRACE_MS) {
    return {
      ...idle,
      error: `No ${workflow} run started on ${cursor.mergeCommitSha.slice(0, 7)} within 30 minutes of the merge.`,
    };
  }
  return { ...idle, latestRun: latest };
}

function targetNames(targets: readonly CommitTarget[], ignore: readonly string[]): string[] {
  return [
    ...new Set(
      targets.filter((target) => !isIgnored(target.name, ignore)).map((target) => target.name),
    ),
  ];
}

export function targetLabel(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]} and ${names.length - 1} more`;
}

export function learnAfterMerge(
  cursor: PrCursor,
  base: { oid: string; targets: CommitTarget[] } | null,
  ignore: readonly string[],
): PrCursor {
  if (!base || (base.oid === cursor.afterMergeBase && cursor.afterMerge?.length)) return cursor;
  const names = targetNames(base.targets, ignore);
  if (names.length === 0 && cursor.afterMerge?.length) return cursor;
  return { ...cursor, afterMerge: names, afterMergeBase: base.oid };
}

export function detectAfterMerge(
  previous: PrCursor,
  ref: EventRef,
  commit: CommitTargets,
  options: DetectOptions,
): DetectResult {
  if (previous.done) return { cursor: { ...previous }, events: [], done: null, error: null };
  const cursor = learnAfterMerge(previous, commit.parent, options.ignore);
  const sha = cursor.mergeCommitSha;
  if (cursor.state !== "merged" || !sha || commit.oid !== sha)
    return { cursor, events: [], done: null, error: null };
  const expected = cursor.afterMerge ?? [];
  if (expected.length === 0)
    return { cursor: { ...cursor, done: true }, events: [], done: "merged", error: null };
  const byName = new Map<string, CommitTarget[]>();
  for (const target of commit.targets)
    byName.set(target.name, [...(byName.get(target.name) ?? []), target]);
  const late = cursor.mergedAt !== null && options.now - cursor.mergedAt > WORKFLOW_GRACE_MS;
  const finished: { name: string; url: string | null }[] = [];
  const failed: { name: string; url: string | null }[] = [];
  const missing: string[] = [];
  for (const name of expected) {
    const runs = byName.get(name) ?? [];
    if (runs.length === 0) {
      if (!late) return { cursor, events: [], done: null, error: null };
      missing.push(name);
    } else if (runs.some((run) => run.state === "pending")) {
      return { cursor, events: [], done: null, error: null };
    } else {
      const failure = runs.find((run) => run.state === "failure");
      const first = runs.at(0);
      if (failure) failed.push({ name, url: failure.url });
      else if (first) finished.push({ name, url: first.url });
    }
  }
  return {
    cursor: { ...cursor, done: true },
    events: [
      {
        kind: "after_merge",
        repo: ref.repo,
        number: ref.number,
        title: ref.title,
        target: targetLabel(expected),
        sha,
        finished,
        failed,
        missing,
      },
    ],
    done: "after_merge",
    error: null,
  };
}

export function summarize(
  snap: PrSnapshot,
  ignore: readonly string[],
  run: WorkflowRun | null,
  fetchedAt: string,
): PrStatus {
  const checks = checksFor(snap, ignore);
  return {
    url: snap.url,
    repo: snap.repo,
    number: snap.number,
    title: snap.title,
    state: snap.state,
    isDraft: snap.isDraft,
    headSha: snap.headSha,
    checks: {
      total: checks.length,
      passed: checks.filter((check) => check.state === "success").length,
      pending: checks.filter((check) => check.state === "pending").length,
      failed: checks.filter((check) => check.state === "failure").map(brief),
      other: checks.filter((check) => !["success", "pending", "failure"].includes(check.state))
        .length,
      ignored: snap.checks.length - relevantChecks(snap.checks, ignore).length,
    },
    reviewDecision: snap.reviewDecision,
    comments: snap.commentCount,
    mergeStateStatus: snap.mergeStateStatus,
    mergeable: snap.mergeable,
    autoMerge: snap.autoMerge,
    inMergeQueue: snap.inMergeQueue,
    workflowRun: run
      ? { name: run.name, status: run.status, conclusion: run.conclusion, url: run.url }
      : null,
    fetchedAt,
    error: null,
  };
}
