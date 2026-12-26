import { onCleanup } from "solid-js";
import { focusFirstAvailable, pickNeighbor } from "../interaction/focusHandoff";
import { createAnimationFrames } from "../platform/clock";
import {
  createDirtyGuard,
  useCloseGuard,
  type RegisterCloseGuard,
  type SettingsCloseGuard,
} from "./settingsDirtyGuard";

interface SettingsDrilldownOptions {
  getRoot?: () => HTMLElement | undefined;
  getScrollEl?: () => HTMLElement | undefined;
}

export function createSettingsDrilldown(options: SettingsDrilldownOptions = {}) {
  const frames = createAnimationFrames();
  let listScrollTop = 0;
  let editNeighborId: string | null = null;

  const saveScroll = (scrollEl?: HTMLElement) => {
    const el = scrollEl ?? options.getScrollEl?.();
    listScrollTop = el?.scrollTop ?? 0;
  };

  const restoreScroll = (scrollEl?: HTMLElement) => {
    const el = scrollEl ?? options.getScrollEl?.();
    if (el) el.scrollTop = listScrollTop;
  };

  const rememberNeighbor = (ids: readonly string[], id: string) => {
    editNeighborId = pickNeighbor(ids, ids.indexOf(id));
  };

  const takeNeighbor = (): string | null => {
    const neighbor = editNeighborId;
    editNeighborId = null;
    return neighbor;
  };

  const clearNeighbor = () => {
    editNeighborId = null;
  };

  const restoreFocus = (
    getTargets: () => readonly (HTMLElement | null | undefined)[],
    opts?: { getScrollEl?: () => HTMLElement | undefined; reveal?: boolean },
  ) => {
    frames.replace(() => {
      restoreScroll(opts?.getScrollEl?.());
      focusFirstAvailable(getTargets(), { reveal: opts?.reveal ?? true });
    });
  };

  const focusSelector = (
    selector: string,
    opts?: { reveal?: boolean; restoreScroll?: boolean },
  ) => {
    frames.replace(() => {
      if (opts?.restoreScroll) restoreScroll();
      const target = options.getRoot?.()?.querySelector<HTMLElement>(selector) ?? null;
      if (!target) return;
      target.focus({ preventScroll: true });
      if (opts?.reveal && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block: "nearest" });
      }
    });
  };

  const focusSelectors = (
    selectors: readonly (string | null | undefined)[],
    opts?: { reveal?: boolean; restoreScroll?: boolean },
  ) => {
    frames.replace(() => {
      if (opts?.restoreScroll) restoreScroll();
      const root = options.getRoot?.();
      for (const selector of selectors) {
        if (!selector) continue;
        const target = root?.querySelector<HTMLElement>(selector);
        if (!target) continue;
        target.focus({ preventScroll: true });
        if ((opts?.reveal ?? true) && typeof target.scrollIntoView === "function") {
          target.scrollIntoView({ block: "nearest" });
        }
        return;
      }
    });
  };

  return {
    frames,
    saveScroll,
    restoreScroll,
    rememberNeighbor,
    takeNeighbor,
    clearNeighbor,
    restoreFocus,
    focusSelector,
    focusSelectors,
  };
}

export function clearSearchOnEscape(root: HTMLElement | undefined, clear: () => void): void {
  const searchEl = root?.querySelector<HTMLInputElement>('input[type="search"]') ?? null;
  const clearEl = root?.querySelector<HTMLElement>('button[data-search-clear="true"]');
  const restoreSearch = Boolean(clearEl && document.activeElement === clearEl);
  clear();
  if (restoreSearch) searchEl?.focus({ preventScroll: true });
}

export function isRestingFocus(anchor?: HTMLElement | null): boolean {
  const active = document.activeElement;
  const dialog = anchor?.closest('[role="dialog"]');
  return !active || active === document.body || active === dialog;
}

export function focusIfResting(
  target: () => HTMLElement | null | undefined,
  options?: {
    anchor?: () => HTMLElement | undefined;
    allowInside?: () => HTMLElement | undefined;
    when?: () => boolean;
  },
): void {
  queueMicrotask(() => {
    if (options?.when && !options.when()) return;
    const active = document.activeElement;
    const inside = options?.allowInside?.();
    const anchor = options?.anchor?.() ?? inside;
    if (active && !inside?.contains(active) && !isRestingFocus(anchor)) return;
    const el = target();
    el?.focus({ preventScroll: true });
  });
}

export async function preserveFocusAcross<T>(options: {
  container: () => HTMLElement | undefined;
  initialOwned?: boolean;
  onOwnershipChange?: (owned: boolean) => void;
  registerStop?: (stop: () => void) => void;
  onStop?: (stop: () => void) => void;
  run: () => Promise<T>;
  onSettled?: (state: {
    owned: boolean;
    moved: boolean;
    ok: boolean;
    value?: T | undefined;
  }) => void;
}): Promise<T> {
  const initiator = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let owned =
    options.initialOwned ?? Boolean(initiator && options.container()?.contains(initiator));
  let moved = false;
  const onFocusIn = (e: FocusEvent) => {
    moved = e.target !== initiator;
    owned = e.target instanceof Node && Boolean(options.container()?.contains(e.target));
    options.onOwnershipChange?.(owned);
  };
  document.addEventListener("focusin", onFocusIn, true);
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    document.removeEventListener("focusin", onFocusIn, true);
    options.onStop?.(stop);
  };
  options.registerStop?.(stop);
  let ok = false;
  let value: T | undefined;
  try {
    value = await options.run();
    ok = true;
    return value;
  } finally {
    stop();
    options.onSettled?.({ owned, moved, ok, ...(ok ? { value } : {}) });
  }
}

export function createFocusWatch() {
  let activeStop: (() => void) | null = null;
  const dispose = () => {
    activeStop?.();
    activeStop = null;
  };
  onCleanup(dispose);
  return {
    dispose,
    preserve: <T>(
      options: Omit<Parameters<typeof preserveFocusAcross<T>>[0], "registerStop" | "onStop">,
    ) =>
      preserveFocusAcross({
        ...options,
        registerStop: (stop) => {
          activeStop?.();
          activeStop = stop;
        },
        onStop: (stop) => {
          if (activeStop === stop) activeStop = null;
        },
      }),
  };
}

interface SettingsDirtyFormOptions {
  dirty: () => boolean;
  saving: () => boolean;
  back: () => void;
  close: () => void;
  registerCloseGuard: RegisterCloseGuard;
  onHold?: () => void;
}

export function createSettingsDirtyForm(options: SettingsDirtyFormOptions) {
  const leaving = createDirtyGuard({
    dirty: options.dirty,
    saving: options.saving,
    back: options.back,
    close: options.close,
  });

  let childGuard: SettingsCloseGuard | null = null;
  useCloseGuard(options.registerCloseGuard, (reason, departing) => {
    if (childGuard?.(reason, departing)) return true;
    const held = leaving.guard(reason, departing);
    if (held) options.onHold?.();
    return held;
  });

  const registerChildGuard: RegisterCloseGuard = (guard) => {
    childGuard = guard;
  };

  return {
    leaving,
    registerChildGuard,
  };
}
