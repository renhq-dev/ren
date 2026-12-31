import {
  createEffect,
  createMemo,
  createSignal,
  getOwner,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

function startInterval(fn: () => void, intervalMs: number): ReturnType<typeof setInterval> {
  return typeof window !== "undefined" && typeof window.setInterval === "function"
    ? window.setInterval(fn, intervalMs)
    : globalThis.setInterval(fn, intervalMs);
}

function stopInterval(id: ReturnType<typeof setInterval>): void {
  if (typeof window !== "undefined" && typeof window.clearInterval === "function")
    window.clearInterval(id);
  else globalThis.clearInterval(id);
}

function startTimeout(fn: () => void, delayMs?: number): ReturnType<typeof setTimeout> {
  return typeof window !== "undefined" && typeof window.setTimeout === "function"
    ? window.setTimeout(fn, delayMs)
    : globalThis.setTimeout(fn, delayMs);
}

function stopTimeout(id: ReturnType<typeof setTimeout>): void {
  if (typeof window !== "undefined" && typeof window.clearTimeout === "function")
    window.clearTimeout(id);
  else globalThis.clearTimeout(id);
}

function startFrame(fn: () => void): number | null {
  if (typeof requestAnimationFrame === "function") return requestAnimationFrame(fn);
  return null;
}

function stopFrame(id: number): void {
  if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
}

interface IntervalOptions {
  when?: Accessor<unknown>;
  immediate?: boolean;
}

const isActive = (value: unknown) => value !== false && value !== null && value !== undefined;

export function createInterval(
  callback: () => void,
  intervalMs: number,
  options?: IntervalOptions,
): void {
  const whenOption = options?.when;
  const active = createMemo(() => (whenOption ? whenOption() : true));
  const immediate = options?.immediate ?? false;
  createEffect(
    () => active(),
    (value) => {
      if (!isActive(value)) return undefined;
      if (immediate) untrack(callback);
      const id = startInterval(callback, intervalMs);
      return () => stopInterval(id);
    },
  );
}

export function createSharedClock(intervalMs: number): () => Accessor<number> {
  const [tick, setTick] = createSignal(0);
  let currentMs = 0;
  let subscribers = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const now: Accessor<number> = () => {
    tick();
    return currentMs;
  };

  return () => {
    if (subscribers === 0) {
      currentMs = Date.now();
      timer = startInterval(() => {
        currentMs = Date.now();
        setTick((n) => n + 1);
      }, intervalMs);
    }
    subscribers++;
    onCleanup(() => {
      subscribers--;
      if (subscribers === 0 && timer !== undefined) {
        stopInterval(timer);
        timer = undefined;
      }
    });
    return now;
  };
}

interface ScopedFrames {
  schedule: (fn: () => void) => () => void;
  replace: (fn: () => void) => void;
  cancel: () => void;
}

export function createAnimationFrames(): ScopedFrames {
  const ids = new Set<number>();
  let disposed = false;
  let latestId: number | null = null;

  const cancelId = (id: number) => {
    if (!ids.delete(id)) return;
    if (latestId === id) latestId = null;
    stopFrame(id);
  };

  const schedule = (fn: () => void): (() => void) => {
    if (disposed) return () => {};
    let handle = 0;
    const id = startFrame(() => {
      ids.delete(handle);
      if (latestId === handle) latestId = null;
      if (!disposed) fn();
    });
    if (id === null) return () => {};
    handle = id;
    ids.add(id);
    return () => cancelId(id);
  };

  const replace = (fn: () => void) => {
    if (latestId !== null) cancelId(latestId);
    if (disposed) return;
    let handle = 0;
    const id = startFrame(() => {
      ids.delete(handle);
      if (latestId === handle) latestId = null;
      if (!disposed) fn();
    });
    if (id === null) return;
    handle = id;
    latestId = id;
    ids.add(id);
  };

  const cancel = () => {
    if (ids.size === 0) return;
    for (const id of ids) stopFrame(id);
    ids.clear();
    latestId = null;
  };

  if (getOwner()) {
    onCleanup(() => {
      disposed = true;
      cancel();
    });
  }

  return { schedule, replace, cancel };
}

export function scheduleAnimationFrame(fn: () => void): () => void {
  let cancelled = false;
  let done = false;
  const id = startFrame(() => {
    done = true;
    if (!cancelled) fn();
  });
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (!done && id !== null) stopFrame(id);
  };
  if (getOwner()) onCleanup(cancel);
  return cancel;
}

interface ScopedTimeouts {
  schedule: (fn: () => void, delayMs?: number) => () => void;
  replace: (fn: () => void, delayMs?: number) => void;
  cancel: () => void;
}

export function createTimeouts(): ScopedTimeouts {
  const ids = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;
  let latestId: ReturnType<typeof setTimeout> | null = null;

  const cancelId = (id: ReturnType<typeof setTimeout>) => {
    if (!ids.delete(id)) return;
    if (latestId === id) latestId = null;
    stopTimeout(id);
  };

  const schedule = (fn: () => void, delayMs?: number): (() => void) => {
    if (disposed) return () => {};
    let handle: ReturnType<typeof setTimeout> | null = null;
    const id = startTimeout(() => {
      if (handle !== null) {
        ids.delete(handle);
        if (latestId === handle) latestId = null;
      }
      if (!disposed) fn();
    }, delayMs);
    handle = id;
    ids.add(id);
    return () => cancelId(id);
  };

  const replace = (fn: () => void, delayMs?: number) => {
    if (latestId !== null) cancelId(latestId);
    if (disposed) return;
    let handle: ReturnType<typeof setTimeout> | null = null;
    const id = startTimeout(() => {
      if (handle !== null) {
        ids.delete(handle);
        if (latestId === handle) latestId = null;
      }
      if (!disposed) fn();
    }, delayMs);
    handle = id;
    latestId = id;
    ids.add(id);
  };

  const cancel = () => {
    if (ids.size === 0) return;
    for (const id of ids) stopTimeout(id);
    ids.clear();
    latestId = null;
  };

  if (getOwner()) {
    onCleanup(() => {
      disposed = true;
      cancel();
    });
  }

  return { schedule, replace, cancel };
}
