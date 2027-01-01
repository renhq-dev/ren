import { onCleanup } from "solid-js";

const PRELOAD_DELAY_MS = 1500;
const IDLE_FALLBACK_MS = 50;

const queue: Array<() => Promise<unknown>> = [];
let cancelScheduled: (() => void) | null = null;
let running = false;

function schedule(run: () => void, initialDelay: boolean): () => void {
  if (!initialDelay && typeof globalThis.requestIdleCallback === "function") {
    let active = true;
    const id = globalThis.requestIdleCallback(() => {
      if (active) run();
    });
    return () => {
      active = false;
      if (typeof globalThis.cancelIdleCallback === "function") {
        globalThis.cancelIdleCallback(id);
      }
    };
  }
  const timer = setTimeout(run, initialDelay ? PRELOAD_DELAY_MS : IDLE_FALLBACK_MS);
  return () => clearTimeout(timer);
}

function scheduleNext(initialDelay: boolean): void {
  if (running || cancelScheduled || queue.length === 0) return;
  cancelScheduled = schedule(() => {
    cancelScheduled = null;
    drain();
  }, initialDelay);
}

function drain(): void {
  const load = queue.shift();
  if (!load) return;
  running = true;
  const done = () => {
    running = false;
    scheduleNext(false);
  };
  try {
    void Promise.resolve(load()).then(done, done);
  } catch {
    done();
  }
}

export function preloadOnIntent(load: () => Promise<unknown>) {
  return () => void load().catch(() => {});
}

export function preloadSoon(load: () => Promise<unknown>): void {
  onCleanup(schedulePreload(load));
}

function schedulePreload(load: () => Promise<unknown>): () => void {
  const entry = () => load();
  queue.push(entry);
  scheduleNext(true);
  return () => {
    const index = queue.indexOf(entry);
    if (index !== -1) queue.splice(index, 1);
    if (queue.length === 0 && cancelScheduled) {
      cancelScheduled();
      cancelScheduled = null;
    }
  };
}
