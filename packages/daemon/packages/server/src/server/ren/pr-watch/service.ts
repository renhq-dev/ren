import { randomBytes } from "node:crypto";
import {
  wakeMessageId,
  type EndReason,
  type WakeEventKind,
  type PrStatus,
  type WakeEvent,
  type WatchSnapshot,
  type WatchView,
} from "@ren/protocol/ren/pr-watch";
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
import { fetchCommitTargets, fetchPr, fetchWorkflowRuns, GhError, type GhRunner } from "./gh.js";
import { formatWake } from "./message.js";
import { prUrl, refFromUrl, samePr } from "./pr-ref.js";
import { loadState, prune, saveState } from "./store.js";
import type {
  CommitTargets,
  PrCursor,
  PrSnapshot,
  WakeRecord,
  Watch,
  WatchStateFile,
  WorkflowRun,
} from "./types.js";

const BATCH_MS = 10_000;
const PENDING_POLL_MS = 30_000;
const IDLE_POLL_MS = 60_000;
const MAX_BACKOFF_MS = 10 * 60_000;
const RATE_LIMIT_BACKOFF_MS = 5 * 60_000;
const AUTH_FAILURES_TO_END = 3;
const SEND_RETRIES = 5;

export interface CreateWatchInput {
  agentId: string;
  prs: string[];
  wakeOn: WakeEventKind[];
  workflow?: string | null;
  ignore?: string[] | null;
}

export interface WatchStorage {
  load(): Promise<WatchStateFile>;
  save(state: WatchStateFile): Promise<void>;
}

export function fileStorage(file: string): WatchStorage {
  return { load: () => loadState(file), save: (state) => saveState(file, state) };
}

export interface WatchServiceDeps {
  storage: WatchStorage;
  run: GhRunner;
  send(agentId: string, text: string, messageId: string): Promise<void>;
  isThreadActive?: (agentId: string) => Promise<boolean>;
  now?: () => number;
  batchMs?: number;
  log?: (message: string, error?: unknown) => void;
}

interface Poller {
  url: string;
  timer: ReturnType<typeof setTimeout> | null;
  running: Promise<void> | null;
  failures: number;
  authFailures: number;
}

export type WatchService = ReturnType<typeof createWatchService>;

function newWatchId(): string {
  return `pw_${randomBytes(6).toString("hex")}`;
}

function toView(watch: Watch): WatchView {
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
      const status = watch.statuses[url];
      if (!status) return [];
      const cursor = watch.cursors[url];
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

function errorStatus(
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

export function createWatchService(deps: WatchServiceDeps) {
  const now = deps.now ?? Date.now;
  const batchMs = deps.batchMs ?? BATCH_MS;
  const log =
    deps.log ??
    ((message: string, error?: unknown) => console.error(`[ren-pr-watch] ${message}`, error ?? ""));
  let state: WatchStateFile = { version: 1, watches: [] };
  let disposed = false;
  let saving: Promise<void> = Promise.resolve();
  const pollers = new Map<string, Poller>();
  const batchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const subscribers = new Set<(snapshot: WatchSnapshot) => void>();
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;

  const save = () => {
    state = prune(state, now());
    const snapshot = state;
    saving = saving.then(
      () => deps.storage.save(snapshot),
      () => deps.storage.save(snapshot),
    );
    return saving.catch((error) => log("Couldn't save watches", error));
  };

  const snapshot = (agentId?: string): WatchSnapshot => ({
    watches: state.watches.filter((watch) => !agentId || watch.agentId === agentId).map(toView),
  });

  const notify = () => {
    if (notifyTimer || disposed) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      const current = snapshot();
      for (const subscriber of subscribers) subscriber(current);
    }, 50);
  };

  const activeWatchesFor = (url: string) =>
    state.watches.filter(
      (watch) => watch.status === "active" && watch.prs.includes(url) && !watch.cursors[url]?.done,
    );

  const optionsFor = (watch: Watch): DetectOptions => ({
    wakeOn: watch.wakeOn,
    ignore: watch.ignore,
    workflow: watch.workflow,
    now: now(),
  });

  const cancelled = (watch: Watch) =>
    watch.endReason === "stopped" ||
    watch.endReason === "archived" ||
    watch.endReason === "replaced";

  const cancelRetries = (watch: Watch) => {
    for (const wake of watch.wakes) {
      const timer = retryTimers.get(wake.messageId);
      if (timer) clearTimeout(timer);
      retryTimers.delete(wake.messageId);
    }
  };

  const assertAlive = () => {
    if (disposed) throw new Error("Pull request watch service is disposed.");
  };

  const deliverable = (watch: Watch, wake: WakeRecord) =>
    !disposed &&
    state.watches.includes(watch) &&
    watch.wakes.includes(wake) &&
    wake.events.length > 0 &&
    (!cancelled(watch) || wake.ending === "replaced");

  const sendWake = async (watch: Watch, wake: WakeRecord, attempt = 0): Promise<void> => {
    if (!deliverable(watch, wake)) return;
    const text = formatWake(watch.id, wake.events, wake.ending);
    try {
      await deps.send(watch.agentId, text, wake.messageId);
      wake.sent = true;
      await save();
    } catch (error) {
      if (disposed) return;
      log(`Couldn't wake thread ${watch.agentId} for ${wake.messageId}`, error);
      if (attempt + 1 >= SEND_RETRIES || !deliverable(watch, wake)) return;
      const timer = setTimeout(
        () => {
          retryTimers.delete(wake.messageId);
          void sendWake(watch, wake, attempt + 1);
        },
        Math.min(MAX_BACKOFF_MS, 15_000 * 2 ** attempt),
      );
      retryTimers.set(wake.messageId, timer);
    }
  };

  const clearBatch = (watch: Watch) => {
    const timer = batchTimers.get(watch.id);
    if (timer) clearTimeout(timer);
    batchTimers.delete(watch.id);
  };

  const finish = (watch: Watch, reason: EndReason, detail: string | null = null) => {
    watch.status = "ended";
    watch.endReason = reason;
    watch.endedAt = new Date(now()).toISOString();
    watch.endDetail = detail;
    if (cancelled(watch)) cancelRetries(watch);
    for (const url of watch.prs) releasePoller(url);
  };

  const flush = async (watch: Watch) => {
    clearBatch(watch);
    const pending = watch.pending;
    if (!pending) return;
    watch.pending = null;
    if (pending.ending) finish(watch, pending.ending, watch.endDetail);
    if (pending.events.length === 0) {
      await save();
      notify();
      return;
    }
    watch.seq += 1;
    const wake: WakeRecord = {
      seq: watch.seq,
      messageId: wakeMessageId(watch.id, watch.seq),
      at: new Date(now()).toISOString(),
      events: pending.events,
      ending: pending.ending,
      sent: false,
    };
    watch.wakes.push(wake);
    await save();
    notify();
    await sendWake(watch, wake);
  };

  const queue = (
    watch: Watch,
    events: WakeEvent[],
    ending: EndReason | null,
    detail: string | null = null,
  ) => {
    if (disposed || watch.status !== "active" || (events.length === 0 && !ending)) return;
    if (!watch.pending) watch.pending = { events: [], firstAt: now(), ending: null };
    watch.pending.events.push(...events);
    if (ending) {
      watch.pending.ending = ending;
      if (detail) watch.endDetail = detail;
      void flush(watch);
      return;
    }
    if (!batchTimers.has(watch.id)) {
      const delay = Math.max(0, watch.pending.firstAt + batchMs - now());
      batchTimers.set(
        watch.id,
        setTimeout(() => void flush(watch), delay),
      );
    }
  };

  const endingFor = (watch: Watch, done: PrDone): EndReason | null => {
    if (!done) return null;
    const allDone = watch.prs.every((url) => watch.cursors[url]?.done);
    if (!allDone) return null;
    return done;
  };

  const workflowRunsFor = async (
    snap: PrSnapshot,
    workflow: string,
    sha: string,
    cache: Map<string, WorkflowRun[]>,
    signal?: AbortSignal,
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
    signal?: AbortSignal,
  ) => {
    const key = `${repo}\0${expression}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    const commit = await fetchCommitTargets(deps.run, repo, expression, signal);
    cache.set(key, commit);
    return commit;
  };

  const isActive = (watch: Watch) => watch.status === "active";

  const applySnapshot = async (
    url: string,
    snap: PrSnapshot,
    targets: readonly Watch[],
    signal?: AbortSignal,
  ) => {
    const runCache = new Map<string, WorkflowRun[]>();
    const commitCache = new Map<string, CommitTargets | null>();
    for (const watch of targets) {
      if (!isActive(watch) || !watch.prs.includes(url) || watch.cursors[url]?.done) continue;
      const options = optionsFor(watch);
      const previous = watch.cursors[url] ?? emptyCursor();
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
          const message = failure instanceof Error ? failure.message : String(failure);
          const kind = failure instanceof GhError ? failure.kind : "transient";
          if (kind === "not_found") error = message;
          else {
            log(`Couldn't read ${watch.workflow} runs for ${url}`, failure);
            if (
              (kind === "auth" || kind === "missing") &&
              detectWorkflow(cursor, snap, [], options).error
            ) {
              error = `Couldn't read ${watch.workflow} runs. ${message}`;
            }
          }
        }
        if (!isActive(watch) || !watch.prs.includes(url)) continue;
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
          log(`Couldn't read the runs after merge for ${url}`, failure);
          if (failure instanceof GhError && failure.kind === "not_found") error = failure.message;
        }
        if (!isActive(watch) || !watch.prs.includes(url)) continue;
      }
      watch.cursors[url] = cursor;
      watch.statuses[url] = summarize(snap, watch.ignore, latestRun, new Date(now()).toISOString());
      if (error) {
        queue(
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
        continue;
      }
      queue(watch, events, endingFor(watch, done));
    }
  };

  const learnBase = async (watch: Watch, snaps: readonly PrSnapshot[], signal?: AbortSignal) => {
    if (!wantsAfterMerge(watch)) return;
    const cache = new Map<string, CommitTargets | null>();
    for (const snap of snaps) {
      const url = watch.prs.find((entry) => samePr(entry, snap.url));
      const cursor = url ? watch.cursors[url] : undefined;
      if (!url || !cursor || cursor.done || snap.state !== "open" || !snap.baseRef) continue;
      try {
        const commit = await commitTargetsFor(snap.repo, snap.baseRef, cache, signal);
        const fresh = watch.cursors[url];
        if (commit && fresh && !fresh.done)
          watch.cursors[url] = learnAfterMerge(
            fresh,
            { oid: commit.oid, targets: commit.targets },
            watch.ignore,
          );
      } catch (failure) {
        log(`Couldn't read the runs on ${snap.repo} ${snap.baseRef}`, failure);
      }
    }
  };

  const removePrs = (watch: Watch, urls: readonly string[]) => {
    watch.prs = watch.prs.filter((url) => !urls.some((entry) => samePr(entry, url)));
    const keepEvent = (event: WakeEvent) => !urls.some((entry) => samePr(entry, prUrl(event)));
    if (watch.pending) {
      watch.pending.events = watch.pending.events.filter(keepEvent);
      if (watch.pending.events.length === 0 && !watch.pending.ending) {
        watch.pending = null;
        clearBatch(watch);
      }
    }
    const keptWakes: WakeRecord[] = [];
    for (const wake of watch.wakes) {
      if (wake.sent) {
        keptWakes.push(wake);
        continue;
      }
      wake.events = wake.events.filter(keepEvent);
      if (wake.events.length > 0) {
        keptWakes.push(wake);
      } else {
        const timer = retryTimers.get(wake.messageId);
        if (timer) clearTimeout(timer);
        retryTimers.delete(wake.messageId);
      }
    }
    watch.wakes.splice(0, watch.wakes.length, ...keptWakes);
    for (const url of Object.keys(watch.cursors)) {
      if (watch.prs.includes(url)) continue;
      delete watch.cursors[url];
      delete watch.statuses[url];
    }
  };

  const stillWatching = (url: string, targets: readonly Watch[]) =>
    targets.filter(
      (watch) => watch.status === "active" && watch.prs.includes(url) && !watch.cursors[url]?.done,
    );

  const failWatches = (
    url: string,
    message: string,
    targets: readonly Watch[] = activeWatchesFor(url),
  ) => {
    const ref = refFromUrl(url) ?? { repo: "", number: 0 };
    for (const watch of stillWatching(url, targets)) {
      const title = watch.statuses[url]?.title ?? "";
      watch.statuses[url] = errorStatus(url, watch.statuses[url], message, now());
      queue(watch, [{ kind: "watch_error", ...ref, title, message }], "error", message);
    }
  };

  const markError = (url: string, message: string, targets: readonly Watch[]) => {
    for (const watch of stillWatching(url, targets))
      watch.statuses[url] = errorStatus(url, watch.statuses[url], message, now());
  };

  const anyPending = (url: string) =>
    activeWatchesFor(url).some((watch) => {
      const status = watch.statuses[url];
      return (status?.checks.pending ?? 0) > 0 || status?.state === "merged";
    });

  const schedule = (poller: Poller, delay: number) => {
    if (disposed) return;
    if (poller.timer) clearTimeout(poller.timer);
    poller.timer = setTimeout(() => {
      poller.timer = null;
      void pollNow(poller.url);
    }, delay);
  };

  const releasePoller = (url: string) => {
    if (activeWatchesFor(url).length > 0) return;
    const poller = pollers.get(url);
    if (!poller) return;
    if (poller.timer) clearTimeout(poller.timer);
    pollers.delete(url);
  };

  const pollOnce = async (poller: Poller) => {
    const ref = refFromUrl(poller.url);
    if (!ref) {
      failWatches(poller.url, `${poller.url} isn't a GitHub pull request URL.`);
      return;
    }
    const targets = activeWatchesFor(poller.url);
    try {
      const snap = await fetchPr(deps.run, ref);
      poller.failures = 0;
      poller.authFailures = 0;
      await applySnapshot(poller.url, snap, targets);
      releasePoller(poller.url);
      if (pollers.get(poller.url) !== poller) return;
      schedule(poller, anyPending(poller.url) ? PENDING_POLL_MS : IDLE_POLL_MS);
    } catch (error) {
      const failure = error instanceof GhError ? error : new GhError("transient", String(error));
      let delay = Math.min(MAX_BACKOFF_MS, PENDING_POLL_MS * 2 ** Math.min(poller.failures + 1, 6));
      if (failure.kind === "rate_limit") delay = RATE_LIMIT_BACKOFF_MS;
      if (failure.kind === "missing" || failure.kind === "auth") {
        poller.authFailures += 1;
      }
      if (failure.kind === "not_found" || poller.authFailures >= AUTH_FAILURES_TO_END) {
        failWatches(poller.url, failure.message, targets);
        delay = PENDING_POLL_MS;
      } else {
        markError(poller.url, failure.message, targets);
        poller.failures += 1;
      }
      releasePoller(poller.url);
      if (pollers.get(poller.url) !== poller) return;
      schedule(poller, delay);
    }
  };

  const pollNow = (url: string): Promise<void> => {
    const poller = pollers.get(url);
    if (!poller || disposed) return Promise.resolve();
    if (poller.running) return poller.running;
    if (poller.timer) {
      clearTimeout(poller.timer);
      poller.timer = null;
    }
    poller.running = pollOnce(poller).finally(() => {
      poller.running = null;
      notify();
      void save();
    });
    return poller.running;
  };

  const ensurePoller = (url: string) => {
    let poller = pollers.get(url);
    if (!poller) {
      poller = {
        url,
        timer: null,
        running: null,
        failures: 0,
        authFailures: 0,
      };
      pollers.set(url, poller);
    }
    return poller;
  };

  const forget = (watches: readonly Watch[]) => {
    state.watches = state.watches.filter((entry) => !watches.includes(entry));
    for (const watch of watches) {
      clearBatch(watch);
      watch.pending = null;
      finish(watch, "stopped");
    }
  };

  const start = async () => {
    assertAlive();
    const loaded = await deps.storage.load();
    assertAlive();
    state = prune(loaded, now());
    for (const watch of state.watches) {
      for (const wake of watch.wakes) if (!wake.sent) void sendWake(watch, wake);
      if (watch.status !== "active") continue;
      if (watch.pending) {
        const delay = Math.max(0, watch.pending.firstAt + batchMs - now());
        batchTimers.set(
          watch.id,
          setTimeout(() => void flush(watch), delay),
        );
      }
      for (const url of watch.prs) {
        if (watch.cursors[url]?.done) continue;
        const poller = ensurePoller(url);
        if (!poller.timer && !poller.running) schedule(poller, 0);
      }
    }
    notify();
  };

  const create = async (input: CreateWatchInput, signal?: AbortSignal): Promise<WatchView> => {
    assertAlive();
    signal?.throwIfAborted();
    const prs = [...new Set(input.prs)];
    const snaps = await Promise.all(
      prs.map((url) => {
        const ref = refFromUrl(url);
        if (!ref) throw new GhError("not_found", `${url} isn't a GitHub pull request URL.`);
        return fetchPr(deps.run, ref, signal);
      }),
    );
    const threadActive = (await deps.isThreadActive?.(input.agentId)) ?? true;
    assertAlive();
    signal?.throwIfAborted();
    if (!threadActive)
      throw new Error("This thread was archived or deleted, so nothing is watched.");
    const watch: Watch = {
      id: newWatchId(),
      agentId: input.agentId,
      prs,
      wakeOn: [...new Set(input.wakeOn)],
      workflow: input.workflow?.trim() || null,
      ignore: input.ignore ?? [],
      startedAt: new Date(now()).toISOString(),
      status: "active",
      endReason: null,
      endedAt: null,
      endDetail: null,
      seq: 0,
      cursors: {},
      statuses: {},
      pending: null,
      wakes: [],
    };
    for (const [index, url] of prs.entries()) {
      await applySnapshot(url, snaps[index], [watch], signal);
    }
    await learnBase(watch, snaps, signal);
    if (disposed || signal?.aborted) {
      forget([watch]);
      assertAlive();
      await save();
      notify();
      signal?.throwIfAborted();
    }
    const stillActive = (await deps.isThreadActive?.(input.agentId)) ?? true;
    assertAlive();
    signal?.throwIfAborted();
    if (!stillActive) {
      forget([watch]);
      throw new Error("This thread was archived or deleted, so nothing is watched.");
    }
    for (const existing of state.watches) {
      if (existing.status !== "active" || existing.agentId !== input.agentId) continue;
      if (!existing.prs.some((url) => prs.some((entry) => samePr(entry, url)))) continue;
      const removed = existing.prs.filter((url) => prs.some((entry) => samePr(entry, url)));
      removePrs(existing, removed);
      if (existing.prs.every((url) => existing.cursors[url]?.done)) queue(existing, [], "replaced");
    }
    state.watches.push(watch);
    if (watch.status === "active" && watch.prs.every((url) => watch.cursors[url]?.done)) {
      const closed = watch.prs.some((url) => watch.cursors[url]?.state === "closed");
      clearBatch(watch);
      watch.pending = null;
      finish(watch, closed ? "closed" : "merged");
    }
    if (watch.status === "active") {
      for (const url of prs) {
        if (watch.cursors[url]?.done) continue;
        const poller = ensurePoller(url);
        if (!poller.timer && !poller.running)
          schedule(poller, anyPending(url) ? PENDING_POLL_MS : IDLE_POLL_MS);
      }
    }
    await save();
    notify();
    return toView(watch);
  };

  const stop = async (
    watchId: string,
    reason: EndReason = "stopped",
    pr: string | null = null,
  ): Promise<WatchView | null> => {
    assertAlive();
    const watch = state.watches.find((entry) => entry.id === watchId);
    if (!watch) return null;
    if (watch.status === "active" && pr) {
      const removed = watch.prs.filter((url) => samePr(url, pr));
      if (removed.length === 0) return null;
      removePrs(watch, removed);
      for (const url of removed) releasePoller(url);
      if (watch.prs.length > 0 && !watch.prs.every((url) => watch.cursors[url]?.done)) {
        await save();
        notify();
        return toView(watch);
      }
      if (watch.pending?.events.length) {
        watch.pending.ending = watch.prs.some((url) => watch.cursors[url]?.state === "closed")
          ? "closed"
          : "merged";
        await flush(watch);
        return toView(watch);
      }
    }
    if (watch.status === "active") {
      clearBatch(watch);
      watch.pending = null;
      finish(watch, reason);
      await save();
      notify();
    }
    return toView(watch);
  };

  const stopForAgent = async (agentId: string, reason: EndReason) => {
    assertAlive();
    const owned = state.watches.filter((watch) => watch.agentId === agentId);
    const ids = owned.filter((watch) => watch.status === "active").map((watch) => watch.id);
    let dropped = false;
    for (const watch of owned) {
      if (watch.status === "active") {
        clearBatch(watch);
        watch.pending = null;
        finish(watch, reason);
      }
      if (reason !== "archived" || watch.wakes.every((wake) => wake.sent)) continue;
      cancelRetries(watch);
      watch.wakes.splice(0, watch.wakes.length, ...watch.wakes.filter((wake) => wake.sent));
      dropped = true;
    }
    if (ids.length > 0 || dropped) {
      await save();
      notify();
    }
    return ids.length;
  };

  const deleteForAgent = async (agentId: string) => {
    assertAlive();
    const owned = state.watches.filter((watch) => watch.agentId === agentId);
    if (owned.length === 0) return;
    forget(owned);
    await save();
    notify();
  };

  const subscribe = (subscriber: (snapshot: WatchSnapshot) => void) => {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
  };

  const dispose = async () => {
    disposed = true;
    for (const poller of pollers.values()) {
      if (poller.timer) clearTimeout(poller.timer);
    }
    pollers.clear();
    for (const timer of batchTimers.values()) clearTimeout(timer);
    batchTimers.clear();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
    if (notifyTimer) clearTimeout(notifyTimer);
    subscribers.clear();
    await saving.catch(() => undefined);
  };

  return {
    start,
    create,
    stop,
    stopForAgent,
    deleteForAgent,
    subscribe,
    snapshot,
    dispose,
    pollNow,
  };
}
