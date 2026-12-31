import type { EndReason, PrStatus, WakeEvent, WatchView } from "@ren/protocol/ren/pr-watch";
import { errorText } from "../utils.js";
import {
  detect,
  detectAfterMerge,
  detectWorkflow,
  emptyCursor,
  learnAfterMerge,
  postMergeChecks,
  summarize,
  type DetectResult,
  type PrDone,
} from "./detect.js";
import { fetchCommitTargets, fetchWorkflowRuns, GhError, type GhRunner } from "./gh.js";
import { refFromUrl, samePr } from "./pr-ref.js";
import type { CommitTargets, PrSnapshot, Watch, WorkflowRun } from "./types.js";

export interface SnapshotEvaluatorDeps {
  run: GhRunner;
  now: () => number;
  log: (message: string, error?: unknown) => void;
  queue: (
    watch: Watch,
    events: WakeEvent[],
    ending: EndReason | null,
    detail?: string | null,
  ) => void;
}

function ownEntry<T>(record: Partial<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function toView(watch: Watch): WatchView {
  return {
    id: watch.id,
    agentId: watch.agentId,
    prs: watch.prs,
    wakeOn: watch.wakeOn,
    workflow: watch.workflow,
    ignore: watch.ignore,
    startedAt: watch.startedAt,
    status: watch.status,
    endReason: watch.endReason,
    endedAt: watch.endedAt,
    endDetail: watch.endDetail,
    statuses: watch.prs.flatMap((url) => {
      const status = ownEntry(watch.statuses, url);
      if (!status) return [];
      const cursor = ownEntry(watch.cursors, url);
      return [
        {
          ...status,
          watching: watch.status === "active" && !cursor?.done,
          afterMerge: cursor?.afterMerge ?? null,
        },
      ];
    }),
    wakes: watch.wakes.map(({ sent: _sent, ...wake }) => wake),
  };
}

export function errorStatus(
  url: string,
  previous: PrStatus | undefined,
  message: string,
  now: number,
): PrStatus {
  const ref = refFromUrl(url) ?? { repo: "", number: 0 };
  return {
    ...(previous ?? {
      url,
      repo: ref.repo,
      number: ref.number,
      title: "",
      state: "open",
      isDraft: false,
      headSha: null,
      checks: { total: 0, passed: 0, pending: 0, failed: [], other: 0, ignored: 0 },
      reviewDecision: null,
      comments: 0,
      mergeStateStatus: null,
      mergeable: null,
      autoMerge: false,
      inMergeQueue: false,
      workflowRun: null,
    }),
    fetchedAt: new Date(now).toISOString(),
    error: message,
  };
}

function endingFor(watch: Watch, done: PrDone): EndReason | null {
  if (!done) return null;
  const allDone = watch.prs.every((url) => ownEntry(watch.cursors, url)?.done);
  return allDone ? done : null;
}

export function createSnapshotEvaluator(deps: SnapshotEvaluatorDeps) {
  const commitTargetsFor = async (
    repo: string,
    expression: string,
    cache: Map<string, CommitTargets | null>,
    signal: AbortSignal,
  ) => {
    const key = `${repo}\0${expression}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    const commit = await fetchCommitTargets(deps.run, repo, expression, signal);
    cache.set(key, commit);
    return commit;
  };

  const snapshotCache = () => ({
    runs: new Map<string, WorkflowRun[]>(),
    commits: new Map<string, CommitTargets | null>(),
  });

  const evaluateWatch = async (
    url: string,
    snap: PrSnapshot,
    watch: Watch,
    cache: ReturnType<typeof snapshotCache>,
    emit: boolean,
    signal: AbortSignal,
  ): Promise<{ done: PrDone; error: string | null } | null> => {
    signal.throwIfAborted();
    const active = () => watch.status === "active" && watch.prs.includes(url);
    const previous = ownEntry(watch.cursors, url);
    if (!active() || previous?.done) return null;
    const { wakeOn, ignore, workflow } = watch;
    const options = { wakeOn, ignore, workflow, now: deps.now() };
    const { events, ...result } = detect(previous ?? emptyCursor(), snap, options);
    const sha = result.cursor.mergeCommitSha;
    let latestRun: WorkflowRun | null = null;
    if (snap.state === "merged" && sha) {
      for (const check of postMergeChecks(options)) {
        if (result.cursor.done) break;
        try {
          let next: DetectResult | undefined;
          if (check.kind === "workflow_finished") {
            const key = check.workflow + "\0" + sha;
            const runs =
              cache.runs.get(key) ??
              (await fetchWorkflowRuns(deps.run, snap.repo, check.workflow, sha, signal));
            cache.runs.set(key, runs);
            const detected = detectWorkflow(result.cursor, snap, runs, options);
            latestRun = detected.latestRun;
            next = detected;
          } else {
            const commit = await commitTargetsFor(snap.repo, sha, cache.commits, signal);
            if (commit) next = detectAfterMerge(result.cursor, snap, commit, options);
          }
          if (next) {
            result.cursor = next.cursor;
            result.done = next.done;
            result.error ??= next.error;
            events.push(...next.events);
          }
        } catch (failure) {
          signal.throwIfAborted();
          const kind = failure instanceof GhError ? failure.kind : "transient";
          if (check.kind === "after_merge") {
            deps.log(`Couldn't read the runs after merge for ${url}`, failure);
          } else if (kind !== "not_found") {
            deps.log(`Couldn't read ${check.workflow} runs for ${url}`, failure);
            if (
              (kind === "auth" || kind === "missing") &&
              detectWorkflow(result.cursor, snap, [], options).error
            ) {
              result.error = `Couldn't read ${check.workflow} runs. ${errorText(failure)}`;
            }
          }
          if (kind === "not_found") result.error = errorText(failure);
        }
        signal.throwIfAborted();
        if (!active()) return null;
      }
    }
    const { cursor, done, error } = result;
    watch.cursors[url] = cursor;
    watch.statuses[url] = summarize(
      snap,
      watch.ignore,
      latestRun,
      new Date(deps.now()).toISOString(),
    );
    if (emit) {
      if (error) {
        deps.queue(
          watch,
          [
            {
              kind: "watch_error",
              repo: snap.repo,
              number: snap.number,
              title: snap.title,
              message: error,
            },
          ],
          "error",
          error,
        );
      } else {
        deps.queue(watch, events, endingFor(watch, done));
      }
    }
    return { done, error };
  };

  const applySnapshot = async (
    url: string,
    snap: PrSnapshot,
    targets: readonly Watch[],
    signal: AbortSignal,
  ) => {
    const cache = snapshotCache();
    for (const watch of targets) {
      await evaluateWatch(url, snap, watch, cache, true, signal);
    }
  };

  const baselineSnapshot = async (
    url: string,
    snap: PrSnapshot,
    watch: Watch,
    signal: AbortSignal,
  ): Promise<{ done: PrDone; error: string | null }> => {
    const outcome = await evaluateWatch(url, snap, watch, snapshotCache(), false, signal);
    return outcome ?? { done: null, error: null };
  };

  const learnBase = async (watch: Watch, snaps: readonly PrSnapshot[], signal: AbortSignal) => {
    if (!watch.wakeOn.includes("after_merge")) return;
    const cache = new Map<string, CommitTargets | null>();
    for (const snap of snaps) {
      signal.throwIfAborted();
      const url = watch.prs.find((entry) => samePr(entry, snap.url));
      const cursor = url ? ownEntry(watch.cursors, url) : undefined;
      if (!url || !cursor || cursor.done || snap.state !== "open" || !snap.baseRef) continue;
      try {
        const commit = await commitTargetsFor(snap.repo, snap.baseRef, cache, signal);
        const fresh = ownEntry(watch.cursors, url);
        if (commit && fresh && !fresh.done) {
          watch.cursors[url] = learnAfterMerge(fresh, commit, watch.ignore);
        }
      } catch (failure) {
        signal.throwIfAborted();
        deps.log(`Couldn't read the runs on ${snap.repo} ${snap.baseRef}`, failure);
      }
    }
  };

  return { applySnapshot, baselineSnapshot, learnBase };
}
