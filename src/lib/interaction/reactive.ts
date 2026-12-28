import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
  type Setter,
} from "solid-js";
import { createAnimationFrames } from "../platform/clock";

export type AccessorValues<T, K extends keyof T> = {
  [P in K]: T[P] extends Accessor<infer Value> ? Value : never;
};

export function createKeyedSignal<T, K>(
  key: Accessor<K>,
  initial: (key: K) => T,
): [Accessor<T>, Setter<T>] {
  const resolvedKey = createMemo(key);
  const keyVersion = createMemo<number>((prev) => {
    resolvedKey();
    return prev + 1;
  }, 0);
  const [entry, setEntry] = createSignal<{ version: number; value: T } | null>(null);
  const initialValue = createMemo(() => {
    const currentKey = resolvedKey();
    keyVersion();
    return untrack(() => initial(currentKey));
  });
  const read = createMemo<T>(() => {
    const version = keyVersion();
    const current = entry();
    return current?.version === version ? current.value : initialValue();
  });
  const write = ((next: T | ((prev: T) => T)) => {
    const version = untrack(keyVersion);
    const prev = untrack(read);
    const value = typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
    setEntry((current) =>
      current?.version === version && Object.is(current.value, value)
        ? current
        : { version, value },
    );
    return value;
  }) as Setter<T>;
  return [read, write];
}

export function bindEvent<K extends keyof WindowEventMap>(
  target: Accessor<Window | null | undefined>,
  type: K,
  listener: (event: WindowEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
): void;
export function bindEvent<K extends keyof DocumentEventMap>(
  target: Accessor<Document | null | undefined>,
  type: K,
  listener: (event: DocumentEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
): void;
export function bindEvent<K extends keyof HTMLElementEventMap>(
  target: Accessor<HTMLElement | null | undefined>,
  type: K,
  listener: (event: HTMLElementEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions,
): void;
export function bindEvent(
  target: Accessor<EventTarget | null | undefined>,
  type: string,
  listener: EventListener,
  options?: boolean | AddEventListenerOptions,
): void;
export function bindEvent(
  target: Accessor<EventTarget | null | undefined>,
  type: string,
  listener: EventListener,
  options?: boolean | AddEventListenerOptions,
): void {
  createEffect(() => {
    const el = target();
    if (!el) return;
    el.addEventListener(type, listener, options);
    onCleanup(() => el.removeEventListener(type, listener, options));
  });
}

export function bindObserver<T>(
  source: Accessor<T | null | undefined | false>,
  attach: (value: T) => (() => void) | void,
  options?: { defer?: boolean },
): void {
  const resolved = createMemo(source);
  createEffect(
    on(
      resolved,
      (value) => {
        if (value === null || value === undefined || value === false) return;
        const cleanup = untrack(() => attach(value));
        if (typeof cleanup === "function") onCleanup(cleanup);
      },
      { defer: options?.defer ?? false },
    ),
  );
}

export function snapSelection(el: HTMLElement | undefined): void {
  if (!el) return;
  el.dataset.selectionSnap = "";
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      delete el.dataset.selectionSnap;
    });
  });
  onCleanup(() => cancelAnimationFrame(frame));
}

export function bindSelectionSnap(el: HTMLElement, active: Accessor<boolean>): void {
  bindObserver(
    () => (active() ? 1 : 0),
    () => snapSelection(el),
    { defer: true },
  );
}

interface DeferredFocusOptions {
  sync?: boolean;
}

export function bindDeferredFocus<T>(
  source: Accessor<T>,
  resolve: (value: T, prev: T | undefined) => HTMLElement | null | undefined,
  options?: DeferredFocusOptions,
): void {
  const frames = createAnimationFrames();
  createEffect(
    on(
      source,
      (value, prev) => {
        frames.cancel();
        if (options?.sync) {
          resolve(value, prev)?.focus({ preventScroll: true });
          return;
        }
        frames.replace(() => {
          resolve(value, prev)?.focus({ preventScroll: true });
        });
      },
      { defer: true },
    ),
  );
}

export function bindScrollReset(
  element: () => HTMLElement | null | undefined,
  key: Accessor<unknown>,
): void {
  createEffect(
    on(
      key,
      () => {
        const el = element();
        if (el) el.scrollTop = 0;
      },
      { defer: true },
    ),
  );
}
