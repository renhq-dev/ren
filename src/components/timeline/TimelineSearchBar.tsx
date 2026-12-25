import {
  createComputed,
  createEffect,
  createMemo,
  createUniqueId,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronUp from "lucide-solid/icons/chevron-up";
import X from "lucide-solid/icons/x";
import { isFocusLost } from "../../lib/interaction/focusHandoff";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import { isImeComposing } from "../../lib/interaction/ime";
import { blockRepeatedEnter, isKeyboardActivation } from "../../lib/interaction/keyGuards";
import {
  bindOverlay,
  canTakeFocus,
  popoverOpener,
  type OverlayCloseReason,
} from "../../lib/interaction/overlay";
import {
  canRetrySearch,
  createSearchBarPresence,
  formatMatchStatus,
  type TimelineSearch,
} from "../../lib/timeline/timelineSearch";
import { glassSheen } from "../../lib/motion/glassSheen";
import { Button } from "../ui/Button";
import { SearchField } from "../ui/SearchField";
import { measureTopOverlaysBottom } from "./timelineSearchView";
import styles from "./TimelineSearchBar.module.css";

interface TimelineSearchBarProps {
  open: boolean;
  motion?: "none" | undefined;
  search: TimelineSearch;
  onClose: () => void;
  barRef: (el: HTMLDivElement) => void;
  focusRef?: (focus: () => void) => void;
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

export function TimelineSearchBar(props: TimelineSearchBarProps) {
  const search = untrack(() => props.search);
  const statusId = createUniqueId();
  const bar = createSearchBarPresence(
    () => props.open,
    search,
    () => props.motion === "none",
  );
  const status = createMemo(() => formatMatchStatus(bar.state()));
  const errorReason = createMemo(() =>
    bar.state().phase === "error" ? bar.state().error?.trim() || null : null,
  );
  const statusText = createMemo(() => {
    const base = status();
    const reason = errorReason();
    if (!reason || reason === base) return base;
    return base ? `${base}: ${reason}` : reason;
  });
  const canRetry = createMemo(() => canRetrySearch(bar.state()));
  const busy = () => ["searching", "loading"].includes(bar.state().phase);
  const canStep = () => bar.state().active !== null && bar.state().phase !== "searching";
  let barEl: HTMLDivElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let retryBtnEl: HTMLButtonElement | undefined;
  let previousFocus: HTMLElement | null = null;
  let prevCanRetry = false;

  createComputed(() => {
    const nextCanRetry = canRetry();
    untrack(() => {
      const leavingRetry = prevCanRetry && !nextCanRetry;
      prevCanRetry = nextCanRetry;
      if (!leavingRetry) return;
      const retryEl = retryBtnEl;
      if (!retryEl || document.activeElement !== retryEl) return;
      queueMicrotask(() => {
        if (!isFocusLost(retryEl)) return;
        inputEl?.focus({ preventScroll: true });
      });
    });
  });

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

  const close = (reason: OverlayCloseReason) => {
    if (!props.open) return;
    const restores = focusIsInside() || document.activeElement === document.body;
    const scroll = resolveScrollEl();
    const bottomInset = props.bottomInset?.() ?? 0;
    const bar = barEl;
    props.onClose();
    if (reason !== "escape" || !restores) return;
    if (
      previousFocus &&
      canTakeFocus(previousFocus) &&
      (!scroll || isVisibleInScrollport(previousFocus, scroll, bottomInset, bar))
    ) {
      previousFocus.focus({ preventScroll: true });
    } else if (scroll && canTakeFocus(scroll)) {
      scroll.focus({ preventScroll: true });
    }
  };

  createEffect(() => {
    if (!props.open) {
      search.reset();
      return;
    }
    if (!focusIsInside()) {
      const active = document.activeElement;
      const focused = active instanceof HTMLElement && active !== document.body ? active : null;
      previousFocus = (focused && popoverOpener(focused)) ?? focused;
    }
    bindOverlay({
      modal: false,
      persistent: true,
      contains: () => true,
      opener: () => (focusIsInside() ? (previousFocus ?? undefined) : undefined),
      onClose: close,
    });
    const frame = requestAnimationFrame(focusInput);
    onCleanup(() => cancelAnimationFrame(frame));
  });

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

  return (
    <Show when={bar.mounted()}>
      <div
        ref={(el) => {
          barEl = el;
          props.barRef(el);
          onCleanup(() => {
            if (barEl === el) barEl = undefined;
          });
        }}
        class={styles.wrap}
        role="search"
        aria-label="Search this thread"
        inert={bar.exiting()}
      >
        <div
          ref={glassSheen}
          class={styles.bar}
          data-state={bar.entered() ? "open" : "closed"}
          data-enter={bar.animated() && props.motion !== "none" ? "true" : undefined}
          data-motion={props.motion}
        >
          <span class={styles.barGlass} aria-hidden="true" />
          <div class={styles.barContent}>
            <SearchField
              variant="bare"
              inputRef={(el) => {
                inputEl = el;
                onCleanup(() => {
                  if (inputEl === el) inputEl = undefined;
                });
              }}
              query={bar.query()}
              onQuery={(value) => search.setQuery(value)}
              clear="none"
              busy={busy()}
              busyLabel={bar.state().phase === "loading" ? "Loading earlier messages" : "Searching"}
              placeholder="Find in thread…"
              aria-label="Find in thread"
              aria-describedby={errorReason() ? statusId : undefined}
              onKeyDown={onKeyDown}
            >
              <span
                id={statusId}
                class={`${styles.status} ${bar.state().phase === "error" ? styles.statusError : ""}`}
                role="status"
                data-tooltip={statusText() || undefined}
                data-tooltip-overflow="true"
                data-tooltip-tone={errorReason() ? "danger" : undefined}
              >
                {statusText()}
              </span>
              <div class={styles.actions}>
                <Show
                  when={canRetry()}
                  fallback={
                    <>
                      <Button
                        icon
                        size="xs"
                        variant="ghost"
                        class={styles.iconBtn}
                        disabled={!canStep()}
                        onClick={() => search.step(-1)}
                        aria-label="Previous match"
                        data-tooltip="Previous match"
                      >
                        <ChevronUp size={16} strokeWidth={1.85} />
                      </Button>
                      <Button
                        icon
                        size="xs"
                        variant="ghost"
                        class={styles.iconBtn}
                        disabled={!canStep()}
                        onClick={() => search.step(1)}
                        aria-label="Next match"
                        data-tooltip="Next match"
                      >
                        <ChevronDown size={16} strokeWidth={1.85} />
                      </Button>
                    </>
                  }
                >
                  <Button
                    ref={(el) => {
                      retryBtnEl = el;
                      onCleanup(() => {
                        if (retryBtnEl === el) retryBtnEl = undefined;
                      });
                    }}
                    size="sm"
                    variant="ghost"
                    class={styles.retryBtn}
                    aria-describedby={errorReason() ? statusId : undefined}
                    data-tooltip={errorReason() ?? undefined}
                    data-tooltip-tone={errorReason() ? "danger" : undefined}
                    onKeyDown={(e) => {
                      blockRepeatedEnter(e);
                    }}
                    onClick={retrySearch}
                  >
                    Retry
                  </Button>
                </Show>
                <Button
                  icon
                  size="xs"
                  variant="ghost"
                  class={styles.iconBtn}
                  onClick={() => close("escape")}
                  aria-label="Close search"
                  data-tooltip="Close"
                >
                  <X size={15} strokeWidth={1.85} />
                </Button>
              </div>
            </SearchField>
          </div>
        </div>
      </div>
    </Show>
  );
}
