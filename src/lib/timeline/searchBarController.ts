import { createEffect, createMemo, untrack } from "solid-js";
import { bindObserver } from "../interaction/reactive";
import { isFocusLost } from "../interaction/focusHandoff";
import { truncateText } from "../timeFormat";
import { t } from "../i18n/runtime";
import { ignoreHeldKey, isImeComposing, isKeyboardActivation } from "../interaction/inputGuards";
import {
  attachOverlay,
  canTakeFocus,
  popoverOpener,
  type OverlayCloseReason,
} from "../interaction/overlay";
import {
  canRetrySearch,
  createSearchBarPresence,
  formatMatchStatus,
  type TimelineSearch,
} from "./timelineSearch";
import { measureTopOverlaysBottom } from "./timelineEffects";

export type TimelineSearchView = Pick<
  TimelineSearch,
  "query" | "state" | "setQuery" | "reset" | "step" | "retry"
>;

export interface SearchHandoffState {
  selectionStart: number | null;
  selectionEnd: number | null;
}

export interface ManagedSearchOverlay {
  setBarEl: (el: HTMLElement) => void;
  clearBarEl: (el: HTMLElement) => void;
  setRestoreFocus: (
    restore: ((opener: HTMLElement | null, bar: HTMLElement | undefined) => void) | null,
  ) => void;
  close: (reason: OverlayCloseReason) => void;
  consumeFocusTransfer: () => SearchHandoffState | null;
  consumePendingOpenFocus: () => boolean;
}

export interface TimelineSearchBarProps {
  open: boolean;
  motion?: "none" | undefined;
  search: TimelineSearchView;
  onClose: () => void;
  barRef: (el: HTMLElement) => void;
  focusRef?: (focus: () => void) => void;
  managedOverlay?: ManagedSearchOverlay;
  scrollEl?: () => HTMLElement | undefined;
  bottomInset?: () => number;
}

function isVisibleInScrollport(
  el: HTMLElement,
  scroll: HTMLElement,
  bottomInset: number,
  exclude?: HTMLElement,
): boolean {
  if (!scroll.contains(el)) return true;
  const scrollRect = scroll.getBoundingClientRect();
  if (scrollRect.height <= 0 || scrollRect.width <= 0) return true;
  const rect = el.getBoundingClientRect();
  if (rect.height <= 0 || rect.width <= 0) return false;
  const barHeader = scroll.closest("main")?.querySelector<HTMLElement>("[data-top-bar-header]");
  const headerBottom = barHeader ? barHeader.getBoundingClientRect().bottom : scrollRect.top;
  const visibleTop = Math.max(
    scrollRect.top,
    headerBottom,
    measureTopOverlaysBottom(scroll, { exclude }),
  );
  const visibleBottom = scrollRect.bottom - Math.max(0, bottomInset);
  if (visibleBottom <= visibleTop) return false;
  const visibleHeight = visibleBottom - visibleTop;
  const fitsY =
    rect.height > visibleHeight
      ? rect.bottom > visibleTop && rect.top < visibleBottom
      : rect.top >= visibleTop && rect.bottom <= visibleBottom;
  const fitsX =
    rect.width > scrollRect.width
      ? rect.right > scrollRect.left && rect.left < scrollRect.right
      : rect.left >= scrollRect.left && rect.right <= scrollRect.right;
  const jumpBtn = scroll.parentElement?.querySelector<HTMLElement>(
    '[data-timeline-jump]:not([tabindex="-1"])',
  );
  const jumpRect = jumpBtn?.getBoundingClientRect();
  const overlapsJump = Boolean(
    jumpRect &&
    jumpRect.height > 0 &&
    jumpRect.width > 0 &&
    rect.right > jumpRect.left &&
    rect.left < jumpRect.right &&
    rect.bottom > jumpRect.top &&
    rect.top < jumpRect.bottom,
  );
  return fitsY && fitsX && !overlapsJump;
}

export function createTimelineSearchBar(props: TimelineSearchBarProps) {
  const search = untrack(() => props.search);
  const bar = createSearchBarPresence(
    () => props.open,
    search,
    () => props.motion === "none",
  );
  const status = createMemo(() => formatMatchStatus(bar.state()));
  const errorReason = createMemo(() => {
    const current = bar.state();
    return current.phase === "search-error" || current.phase === "load-error"
      ? current.error.trim() || null
      : null;
  });
  const statusText = createMemo(() => {
    const base = status();
    const reason = errorReason();
    if (!reason || reason === base) return base;
    return base ? t("timeline.search.statusWithReason", { status: base, reason }) : reason;
  });
  const errorDetail = createMemo(() => {
    const reason = errorReason()
      ?.split(/\.(?:\s|$)|[。！？\r\n]/, 1)[0]
      ?.trim();
    return reason && reason !== status() ? truncateText(reason, 120) : undefined;
  });
  const canRetry = createMemo(() => canRetrySearch(bar.state()));
  const busy = () => {
    const phase = bar.state().phase;
    return phase === "searching" || phase === "loading";
  };
  const canStep = () => {
    const current = bar.state();
    return (
      current.phase === "loading" ||
      current.phase === "load-error" ||
      (current.phase === "ready" && current.active !== null)
    );
  };
  let barEl: HTMLElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let retryBtnEl: HTMLButtonElement | undefined;
  let previousFocus: HTMLElement | null = null;
  bindObserver(
    () => !canRetry() && document.activeElement === retryBtnEl && retryBtnEl,
    (retryEl) => {
      queueMicrotask(() => {
        if (!isFocusLost(retryEl)) return;
        inputEl?.focus({ preventScroll: true });
      });
    },
  );

  const focusInput = () => {
    inputEl?.focus({ preventScroll: true });
    inputEl?.select();
  };
  untrack(() => props.focusRef?.(focusInput));

  const focusIsInside = () => Boolean(barEl?.contains(document.activeElement));

  const resolveScrollEl = () =>
    props.scrollEl?.() ??
    barEl?.closest("[data-context-scope]")?.querySelector<HTMLElement>("[data-timeline-scroll]") ??
    undefined;

  const restoreOpenerFocus = (opener: HTMLElement | null, bar: HTMLElement | undefined) => {
    const scroll = resolveScrollEl();
    const bottomInset = props.bottomInset?.() ?? 0;
    if (
      opener &&
      canTakeFocus(opener) &&
      (!scroll || isVisibleInScrollport(opener, scroll, bottomInset, bar))
    ) {
      opener.focus({ preventScroll: true });
    } else if (scroll && canTakeFocus(scroll)) {
      scroll.focus({ preventScroll: true });
    }
  };

  const close = (reason: OverlayCloseReason) => {
    const managed = untrack(() => props.managedOverlay);
    if (managed) {
      managed.close(reason);
      return;
    }
    if (!props.open) return;
    const restores = focusIsInside() || document.activeElement === document.body;
    const bar = barEl;
    props.onClose();
    if (reason !== "escape" || !restores) return;
    restoreOpenerFocus(previousFocus, bar);
  };

  createEffect(
    () => props.open,
    (open) => {
      const managed = untrack(() => props.managedOverlay);
      if (managed) {
        if (!open) return undefined;
        managed.setRestoreFocus(restoreOpenerFocus);
        const handoff = managed.consumeFocusTransfer();
        if (handoff) {
          let active = true;
          const applyFocus = () => {
            if (!active || !inputEl) return;
            inputEl.focus({ preventScroll: true });
            const len = inputEl.value.length;
            const start = handoff.selectionStart ?? len;
            const end = handoff.selectionEnd ?? len;
            inputEl.setSelectionRange(start, end);
          };
          if (inputEl) applyFocus();
          else queueMicrotask(applyFocus);
          return () => {
            active = false;
            managed.setRestoreFocus(null);
          };
        }
        if (managed.consumePendingOpenFocus()) {
          const frame = requestAnimationFrame(focusInput);
          return () => {
            cancelAnimationFrame(frame);
            managed.setRestoreFocus(null);
          };
        }
        return () => {
          managed.setRestoreFocus(null);
        };
      }
      if (!open) {
        search.reset();
        return undefined;
      }
      if (!focusIsInside()) {
        const active = document.activeElement;
        const focused = active instanceof HTMLElement && active !== document.body ? active : null;
        previousFocus = (focused && popoverOpener(focused)) ?? focused;
      }
      const remove = attachOverlay({
        modal: false,
        persistent: true,
        contains: () => true,
        opener: () => (focusIsInside() ? (previousFocus ?? undefined) : undefined),
        onClose: close,
      });
      const frame = requestAnimationFrame(focusInput);
      return () => {
        cancelAnimationFrame(frame);
        remove();
      };
    },
  );

  const onKeyDown = (e: KeyboardEvent) => {
    if (!props.open || e.key !== "Enter" || isImeComposing(e)) return;
    e.preventDefault();
    if (e.repeat && canRetry()) return;
    search.step(e.shiftKey ? -1 : 1);
  };

  const retrySearch = (e: MouseEvent) => {
    const fromRetry = document.activeElement === retryBtnEl;
    if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
    search.retry();
    if (fromRetry || isFocusLost(barEl)) {
      inputEl?.focus({ preventScroll: true });
    }
  };

  const onBar = createMemo(() => props.barRef);
  const bindBar = (el: HTMLElement) => {
    barEl = el;
    props.managedOverlay?.setBarEl(el);
    onBar()(el);
    return () => {
      if (barEl === el) {
        barEl = undefined;
        inputEl = undefined;
        retryBtnEl = undefined;
        props.managedOverlay?.clearBarEl(el);
      }
    };
  };
  return {
    bar,
    search,
    bindBar,
    inputRef: (el: HTMLInputElement) => {
      inputEl = el;
    },
    retryRef: (el: HTMLButtonElement) => {
      retryBtnEl = el;
    },
    busy,
    canRetry,
    canStep,
    onKeyDown,
    retrySearch,
    close,
    status,
    statusText,
    errorDetail,
    errorReason,
  };
}
