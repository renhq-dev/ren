import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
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
  return createSignal<T>(() => {
    const currentKey = resolvedKey();
    return untrack(() => initial(currentKey));
  });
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
  createEffect(target, (el) => {
    if (!el) return undefined;
    el.addEventListener(type, listener, options);
    return () => el.removeEventListener(type, listener, options);
  });
}

export function bindObserver<T>(
  source: Accessor<T | null | undefined | false>,
  attach: (value: T) => (() => void) | void,
  options?: { defer?: boolean },
): void {
  const resolved = createMemo(source);
  createEffect(
    resolved,
    (value) => {
      if (value === null || value === undefined || value === false) return undefined;
      const cleanup = untrack(() => attach(value));
      return typeof cleanup === "function" ? cleanup : undefined;
    },
    { defer: options?.defer ?? false },
  );
}

export function snapSelection(el: HTMLElement | undefined): () => void {
  if (!el) return () => {};
  el.dataset.selectionSnap = "";
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      delete el.dataset.selectionSnap;
    });
  });
  return () => cancelAnimationFrame(frame);
}

export function selectionSnapRef(active: Accessor<boolean>): (el: HTMLElement) => void {
  let current: HTMLElement | undefined;
  if (getOwner()) {
    bindObserver(
      () => (active() ? 1 : 0),
      () => snapSelection(current),
      { defer: true },
    );
    onCleanup(() => {
      current = undefined;
    });
  }
  return (el) => {
    current = el;
  };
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
  let prev: T | undefined = untrack(source);
  createEffect(
    source,
    (value) => {
      const previous = prev;
      prev = value;
      frames.cancel();
      if (options?.sync) {
        untrack(() => resolve(value, previous))?.focus({ preventScroll: true });
        return;
      }
      frames.replace(() => {
        resolve(value, previous)?.focus({ preventScroll: true });
      });
    },
    { defer: true },
  );
}

export function bindScrollReset(
  element: () => HTMLElement | null | undefined,
  key: Accessor<unknown>,
): void {
  createEffect(
    key,
    () => {
      const el = untrack(element);
      if (el) el.scrollTop = 0;
    },
    { defer: true },
  );
}

export function waitUntilSettled(isPending: Accessor<boolean>, timeoutMs: number): Promise<void> {
  if (!untrack(isPending)) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let dispose: (() => void) | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      dispose?.();
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    createRoot((stop) => {
      dispose = stop;
      createEffect(isPending, (pending) => {
        if (!pending) finish();
      });
    });
  });
}

export function focusWhenReadyRef(ready: Accessor<boolean>, shouldFocus: () => boolean) {
  let element: HTMLElement | undefined;
  createEffect(ready, (active) => {
    if (active && untrack(shouldFocus)) element?.focus({ preventScroll: true });
  });
  return (el: HTMLElement) => {
    element = el;
  };
}
