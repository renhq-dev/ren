import { errorStatus, type SnapshotEvaluatorDeps } from "./evaluate.js";
import { fetchPr, GhError } from "./gh.js";
import { refFromUrl } from "./pr-ref.js";
import type { PrSnapshot, Watch } from "./types.js";

export const PENDING_POLL_MS = 30_000;
export const IDLE_POLL_MS = 60_000;
const MAX_BACKOFF_MS = 10 * 60_000;
const RATE_LIMIT_BACKOFF_MS = 5 * 60_000;
const AUTH_FAILURES_TO_END = 3;

interface Poller {
  url: string;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
  running: Promise<void> | null;
  failures: number;
  authFailures: number;
}

export interface PrPollerDeps extends Pick<SnapshotEvaluatorDeps, "run" | "now" | "queue"> {
  isDisposed: () => boolean;
  activeWatchesFor: (url: string) => Watch[];
  applySnapshot: (
    url: string,
    snap: PrSnapshot,
    targets: readonly Watch[],
    signal: AbortSignal,
  ) => Promise<void>;
  notify: () => void;
  save: () => Promise<void>;
}

export function createPrPoller(deps: PrPollerDeps) {
  const pollers = new Map<string, Poller>();

  const stillWatching = (url: string, targets: readonly Watch[]) =>
    targets.filter(
      (watch) => watch.status === "active" && watch.prs.includes(url) && !watch.cursors[url]?.done,
    );

  const failWatches = (
    url: string,
    message: string,
    targets: readonly Watch[] = deps.activeWatchesFor(url),
  ) => {
    const ref = refFromUrl(url) ?? { repo: "", number: 0 };
    for (const watch of stillWatching(url, targets)) {
      const title = watch.statuses[url]?.title ?? "";
      watch.statuses[url] = errorStatus(url, watch.statuses[url], message, deps.now());
      deps.queue(watch, [{ kind: "watch_error", ...ref, title, message }], "error", message);
    }
  };

  const markError = (url: string, message: string, targets: readonly Watch[]) => {
    for (const watch of stillWatching(url, targets))
      watch.statuses[url] = errorStatus(url, watch.statuses[url], message, deps.now());
  };

  const anyPending = (url: string) =>
    deps.activeWatchesFor(url).some((watch) => {
      const status = watch.statuses[url];
      return (status?.checks.pending ?? 0) > 0 || status?.state === "merged";
    });

  const schedule = (poller: Poller, delay: number) => {
    if (deps.isDisposed()) return;
    if (poller.timer) clearTimeout(poller.timer);
    poller.timer = setTimeout(() => {
      poller.timer = null;
      void pollNow(poller.url);
    }, delay);
  };

  const release = (url: string) => {
    if (deps.activeWatchesFor(url).length > 0) return;
    const poller = pollers.get(url);
    if (!poller) return;
    if (poller.timer) clearTimeout(poller.timer);
    poller.controller.abort();
    pollers.delete(url);
  };

  const pollOnce = async (poller: Poller) => {
    const ref = refFromUrl(poller.url);
    if (!ref) {
      failWatches(poller.url, `${poller.url} isn't a GitHub pull request URL.`);
      return;
    }
    const targets = deps.activeWatchesFor(poller.url);
    const { signal } = poller.controller;
    let delay: number;
    try {
      const snap = await fetchPr(deps.run, ref, signal);
      signal.throwIfAborted();
      poller.failures = 0;
      poller.authFailures = 0;
      await deps.applySnapshot(poller.url, snap, targets, signal);
      delay = anyPending(poller.url) ? PENDING_POLL_MS : IDLE_POLL_MS;
    } catch (error) {
      if (signal.aborted) return;
      const failure = error instanceof GhError ? error : new GhError("transient", String(error));
      delay = Math.min(MAX_BACKOFF_MS, PENDING_POLL_MS * 2 ** Math.min(poller.failures + 1, 6));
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
    }
    release(poller.url);
    if (!signal.aborted) schedule(poller, delay);
  };

  const pollNow = (url: string): Promise<void> => {
    const poller = pollers.get(url);
    if (!poller || deps.isDisposed()) return Promise.resolve();
    if (poller.running) return poller.running;
    if (poller.timer) {
      clearTimeout(poller.timer);
      poller.timer = null;
    }
    poller.running = pollOnce(poller).finally(() => {
      poller.running = null;
      deps.notify();
      void deps.save();
    });
    return poller.running;
  };

  const ensure = (url: string, delay: number) => {
    let poller = pollers.get(url);
    if (!poller) {
      poller = {
        url,
        controller: new AbortController(),
        timer: null,
        running: null,
        failures: 0,
        authFailures: 0,
      };
      pollers.set(url, poller);
    }
    if (!poller.timer && !poller.running) schedule(poller, delay);
  };

  const dispose = () => {
    for (const poller of pollers.values()) {
      poller.controller.abort();
      if (poller.timer) clearTimeout(poller.timer);
    }
    pollers.clear();
  };

  return {
    anyPending,
    ensure,
    release,
    pollNow,
    dispose,
  };
}
