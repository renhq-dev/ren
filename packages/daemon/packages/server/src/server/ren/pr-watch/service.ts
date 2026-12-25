import { randomBytes } from "node:crypto";
import type {
  EndReason,
  WakeEventKind,
  WatchSnapshot,
  WatchView,
} from "@ren/protocol/ren/pr-watch";
import { createSerialQueue } from "../utils.js";
import { createSnapshotEvaluator, toView } from "./evaluate.js";
import { fetchPr, GhError, type GhRunner } from "./gh.js";
import { createPrPoller, IDLE_POLL_MS, PENDING_POLL_MS } from "./poller.js";
import { refFromUrl, samePr } from "./pr-ref.js";
import { loadState, prune, saveState } from "./store.js";
import type { Watch, WatchStateFile } from "./types.js";
import { createWakeDelivery, isWatchCancelled } from "./wake-delivery.js";

const BATCH_MS = 10_000;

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

export type WatchService = ReturnType<typeof createWatchService>;

function newWatchId(): string {
  return `pw_${randomBytes(6).toString("hex")}`;
}

export function createWatchService(deps: WatchServiceDeps) {
  const now = deps.now ?? Date.now;
  const batchMs = deps.batchMs ?? BATCH_MS;
  const log =
    deps.log ??
    ((message: string, error?: unknown) => console.error(`[ren-pr-watch] ${message}`, error ?? ""));
  let state: WatchStateFile = { version: 1, watches: [] };
  let disposed = false;
  const enqueueSave = createSerialQueue();
  const subscribers = new Set<(snapshot: WatchSnapshot) => void>();
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;

  const save = () => {
    state = prune(state, now());
    const snapshot = state;
    return enqueueSave(() => deps.storage.save(snapshot)).catch((error) =>
      log("Couldn't save watches", error),
    );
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

  const assertAlive = () => {
    if (disposed) throw new Error("Pull request watch service is disposed.");
  };

  const finish = (watch: Watch, reason: EndReason, detail: string | null = null) => {
    watch.status = "ended";
    watch.endReason = reason;
    watch.endedAt = new Date(now()).toISOString();
    watch.endDetail = detail;
    if (isWatchCancelled(watch)) delivery.cancelRetries(watch);
    for (const url of watch.prs) poller.release(url);
  };

  const delivery = createWakeDelivery({
    send: (agentId, text, messageId) => deps.send(agentId, text, messageId),
    now,
    batchMs,
    log,
    isDisposed: () => disposed,
    hasWatch: (watch) => state.watches.includes(watch),
    onFinish: finish,
    save,
    notify,
  });

  const evaluator = createSnapshotEvaluator({
    run: deps.run,
    now,
    log,
    queue: delivery.queue,
  });

  const poller = createPrPoller({
    run: deps.run,
    now,
    isDisposed: () => disposed,
    activeWatchesFor,
    applySnapshot: (url, snap, targets) => evaluator.applySnapshot(url, snap, targets),
    queue: delivery.queue,
    notify,
    save,
  });

  const removePrs = (watch: Watch, urls: readonly string[]) => {
    watch.prs = watch.prs.filter((url) => !urls.some((entry) => samePr(entry, url)));
    delivery.prunePrs(watch, urls);
    for (const url of Object.keys(watch.cursors)) {
      if (watch.prs.includes(url)) continue;
      delete watch.cursors[url];
      delete watch.statuses[url];
    }
  };

  const forget = (watches: readonly Watch[]) => {
    state.watches = state.watches.filter((entry) => !watches.includes(entry));
    for (const watch of watches) {
      delivery.clearBatch(watch);
      watch.pending = null;
      finish(watch, "stopped");
    }
  };

  const start = async () => {
    assertAlive();
    const loaded = await deps.storage.load();
    assertAlive();
    state = prune(loaded, now());
    delivery.restore(state.watches);
    for (const watch of state.watches) {
      if (watch.status !== "active") continue;
      for (const url of watch.prs) {
        if (watch.cursors[url]?.done) continue;
        poller.ensure(url, 0);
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
    let baselineDone: EndReason | null = null;
    let baselineError: string | null = null;
    for (const [index, url] of prs.entries()) {
      const snap = snaps.at(index);
      if (!snap) continue;
      const outcome = await evaluator.baselineSnapshot(url, snap, watch, signal);
      if (outcome.error && !baselineError) baselineError = outcome.error;
      if (outcome.done) baselineDone = outcome.done;
    }
    await evaluator.learnBase(watch, snaps, signal);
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
    const removedUrls: string[] = [];
    for (const existing of state.watches) {
      if (existing.status !== "active" || existing.agentId !== input.agentId) continue;
      if (!existing.prs.some((url) => prs.some((entry) => samePr(entry, url)))) continue;
      const removed = existing.prs.filter((url) => prs.some((entry) => samePr(entry, url)));
      removedUrls.push(...removed);
      removePrs(existing, removed);
      if (existing.prs.every((url) => existing.cursors[url]?.done))
        delivery.queue(existing, [], "replaced");
    }
    state.watches.push(watch);
    if (baselineError) {
      delivery.clearBatch(watch);
      watch.pending = null;
      finish(watch, "error", baselineError);
    } else if (watch.status === "active" && watch.prs.every((url) => watch.cursors[url]?.done)) {
      const closed = watch.prs.some((url) => watch.cursors[url]?.state === "closed");
      delivery.clearBatch(watch);
      watch.pending = null;
      finish(watch, closed ? "closed" : (baselineDone ?? "merged"));
    }
    for (const url of removedUrls) poller.release(url);
    if (watch.status === "active") {
      for (const url of prs) {
        if (watch.cursors[url]?.done) continue;
        poller.ensure(url, poller.anyPending(url) ? PENDING_POLL_MS : IDLE_POLL_MS);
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
      for (const url of removed) poller.release(url);
      if (watch.prs.length > 0 && !watch.prs.every((url) => watch.cursors[url]?.done)) {
        await save();
        notify();
        return toView(watch);
      }
      if (watch.pending?.events.length) {
        watch.pending.ending = watch.prs.some((url) => watch.cursors[url]?.state === "closed")
          ? "closed"
          : "merged";
        await delivery.flush(watch);
        return toView(watch);
      }
    }
    if (watch.status === "active") {
      delivery.clearBatch(watch);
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
        delivery.clearBatch(watch);
        watch.pending = null;
        finish(watch, reason);
      }
      if (reason === "archived" && delivery.dropUnsentWakes(watch)) dropped = true;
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
    poller.dispose();
    delivery.dispose();
    if (notifyTimer) clearTimeout(notifyTimer);
    subscribers.clear();
    await enqueueSave(async () => undefined);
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
    pollNow: poller.pollNow,
  };
}
