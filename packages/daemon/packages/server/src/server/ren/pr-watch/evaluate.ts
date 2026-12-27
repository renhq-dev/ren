import type { EndReason, PrStatus, WakeEvent, WatchView } from "@ren/protocol/ren/pr-watch";
import { errorText } from "../utils.js";
import {
  detect,
  detectAfterMerge,
  detectWorkflow,
  emptyCursor,
  learnAfterMerge,
  summarize,
  wantsAfterMerge,
  type DetectOptions,
  type PrDone,
} from "./detect.js";
import { fetchCommitTargets, fetchWorkflowRuns, GhError, type GhRunner } from "./gh.js";
import { refFromUrl, samePr } from "./pr-ref.js";
import type { CommitTargets, PrCursor, PrSnapshot, Watch, WorkflowRun } from "./types.js";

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
  const optionsFor = (watch: Watch): DetectOptions => ({
    wakeOn: watch.wakeOn,
    ignore: watch.ignore,
    workflow: watch.workflow,
    now: deps.now(),
  });

  const workflowRunsFor = async (
    snap: PrSnapshot,
    workflow: string,
    sha: string,
    cache: Map<string, WorkflowRun[]>,
    signal: AbortSignal,
  ) => {
    const key = `${snap.repo}\0${workflow}\0${sha}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const runs = await fetchWorkflowRuns(deps.run, snap.repo, workflow, sha, signal);
    cache.set(key, runs);
    return runs;
  };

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

  const isActive = (watch: Watch) => watch.status === "active";

  const evaluateWatch = async (
    url: string,
    snap: PrSnapshot,
    watch: Watch,
    runCache: Map<string, WorkflowRun[]>,
    commitCache: Map<string, CommitTargets | null>,
    emit: boolean,
    signal: AbortSignal,
  ): Promise<{ done: PrDone; error: string | null } | null> => {
    signal.throwIfAborted();
    if (!isActive(watch) || !watch.prs.includes(url) || ownEntry(watch.cursors, url)?.done)
      return null;
    const options = optionsFor(watch);
    const previous = ownEntry(watch.cursors, url) ?? emptyCursor();
    let result = detect(previous, snap, options);
    let cursor: PrCursor = result.cursor;
    const events = [...result.events];
    let done: PrDone = result.done;
    let latestRun: WorkflowRun | null = null;
    let error: string | null = null;
    if (
      snap.state === "merged" &&
      watch.workflow &&
      watch.wakeOn.includes("workflow_finished") &&
      cursor.mergeCommitSha
    ) {
      try {
        const runs = await workflowRunsFor(
          snap,
          watch.workflow,
          cursor.mergeCommitSha,
          runCache,
          signal,
        );
        latestRun =
          runs
            .filter((run) => run.headSha === cursor.mergeCommitSha)
            .slice()
            .sort((a, b) => b.id - a.id)[0] ?? null;
        result = detectWorkflow(cursor, snap, runs, options);
        cursor = result.cursor;
        events.push(...result.events);
        done = result.done ?? done;
        error = result.error;
      } catch (failure) {
        signal.throwIfAborted();
        const message = errorText(failure);
        const kind = failure instanceof GhError ? failure.kind : "transient";
        if (kind === "not_found") error = message;
        else {
          deps.log(`Couldn't read ${watch.workflow} runs for ${url}`, failure);
          if (
            (kind === "auth" || kind === "missing") &&
            detectWorkflow(cursor, snap, [], options).error
          ) {
            error = `Couldn't read ${watch.workflow} runs. ${message}`;
          }
        }
      }
      signal.throwIfAborted();
      if (!isActive(watch) || !watch.prs.includes(url)) return null;
    }
    if (
      snap.state === "merged" &&
      wantsAfterMerge(watch) &&
      cursor.mergeCommitSha &&
      !cursor.done
    ) {
      try {
        const commit = await commitTargetsFor(
          snap.repo,
          cursor.mergeCommitSha,
          commitCache,
          signal,
        );
        if (commit) {
          result = detectAfterMerge(cursor, snap, commit, options);
          cursor = result.cursor;
          events.push(...result.events);
          done = result.done ?? done;
        }
      } catch (failure) {
        signal.throwIfAborted();
        deps.log(`Couldn't read the runs after merge for ${url}`, failure);
        if (failure instanceof GhError && failure.kind === "not_found") error = failure.message;
      }
      signal.throwIfAborted();
      if (!isActive(watch) || !watch.prs.includes(url)) return null;
    }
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
    const runCache = new Map<string, WorkflowRun[]>();
    const commitCache = new Map<string, CommitTargets | null>();
    for (const watch of targets) {
      await evaluateWatch(url, snap, watch, runCache, commitCache, true, signal);
    }
  };

  const baselineSnapshot = async (
    url: string,
    snap: PrSnapshot,
    watch: Watch,
    signal: AbortSignal,
  ): Promise<{ done: PrDone; error: string | null }> => {
    const outcome = await evaluateWatch(
      url,
      snap,
      watch,
      new Map<string, WorkflowRun[]>(),
      new Map<string, CommitTargets | null>(),
      false,
      signal,
    );
    return outcome ?? { done: null, error: null };
  };

  const learnBase = async (watch: Watch, snaps: readonly PrSnapshot[], signal: AbortSignal) => {
    if (!wantsAfterMerge(watch)) return;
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
          watch.cursors[url] = learnAfterMerge(
            fresh,
            { oid: commit.oid, targets: commit.targets },
            watch.ignore,
          );
        }
      } catch (failure) {
        signal.throwIfAborted();
        deps.log(`Couldn't read the runs on ${snap.repo} ${snap.baseRef}`, failure);
      }
    }
  };

  return { applySnapshot, baselineSnapshot, learnBase };
}
