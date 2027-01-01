import { ownedRef } from "../../lib/ownedRef";
import { createEffect, createMemo, createUniqueId, Show, untrack } from "solid-js";
import ChevronDown from "@lucide/solid/icons/chevron-down";
import ChevronUp from "@lucide/solid/icons/chevron-up";
import X from "@lucide/solid/icons/x";
import { bindObserver } from "../../lib/interaction/reactive";
import { isFocusLost } from "../../lib/interaction/focusHandoff";
import { truncateText } from "../../lib/timeFormat";
import { t } from "../../lib/i18n/runtime";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isImeComposing,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import {
  attachOverlay,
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
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { Button } from "../ui/Button";
import { SearchField } from "../ui/SearchField";
import { measureTopOverlaysBottom } from "./timelineSearchView";
import styles from "./TimelineSearchBar.module.css";

export type TimelineSearchView = Pick<
  TimelineSearch,
  "query" | "state" | "setQuery" | "reset" | "step" | "retry"
>;

interface TimelineSearchBarProps {
  open: boolean;
  motion?: "none" | undefined;
  search: TimelineSearchView;
  onClose: () => void;
  barRef: (el: HTMLElement) => void;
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
    return base ? t("timeline.search.statusWithReason", { status: base, reason }) : reason;
  });
  const errorDetail = createMemo(() => {
    const reason = errorReason()
      ?.split(/\.(?:\s|$)|[。！？\r\n]/, 1)[0]
      ?.trim();
    return reason && reason !== status() ? truncateText(reason, 120) : undefined;
  });
  const canRetry = createMemo(() => canRetrySearch(bar.state()));
  const busy = () => ["searching", "loading"].includes(bar.state().phase);
  const canStep = () => bar.state().active !== null && bar.state().phase !== "searching";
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

  createEffect(
    () => props.open,
    (open) => {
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

  return (
    <Show when={bar.mounted()}>
      <search
        ref={ownedRef((el) => {
          barEl = el;
          props.barRef(el);
          return () => {
            if (barEl === el) {
              barEl = undefined;
              inputEl = undefined;
              retryBtnEl = undefined;
            }
          };
        })}
        class={styles.wrap}
        aria-label={t("timeline.search.regionLabel")}
        inert={bar.exiting()}
      >
        <div
          ref={glassSheenRef()}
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
              }}
              query={bar.query()}
              onQuery={(value) => search.setQuery(value)}
              clear="none"
              busy={busy()}
              busyLabel={
                bar.state().phase === "loading"
                  ? t("timeline.search.loadingEarlier")
                  : t("timeline.search.searching")
              }
              placeholder={t("timeline.search.placeholder")}
              aria-label={t("timeline.search.inputLabel")}
              aria-describedby={errorReason() ? statusId : undefined}
              onKeyDown={onKeyDown}
            >
              <span
                id={statusId}
                class={`${styles.status} ${bar.state().phase === "error" ? styles.statusError : ""}`}
                role="status"
                data-tooltip={status() || undefined}
                data-tooltip-detail={errorDetail()}
                data-tooltip-overflow="true"
                data-tooltip-tone={errorDetail() ? "danger" : undefined}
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
                        aria-label={t("timeline.search.previousMatch")}
                        data-tooltip={t("timeline.search.previousMatch")}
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
                        aria-label={t("timeline.search.nextMatch")}
                        data-tooltip={t("timeline.search.nextMatch")}
                      >
                        <ChevronDown size={16} strokeWidth={1.85} />
                      </Button>
                    </>
                  }
                >
                  <Button
                    ref={(el) => {
                      retryBtnEl = el;
                    }}
                    size="sm"
                    variant="ghost"
                    class={styles.retryBtn}
                    aria-describedby={errorReason() ? statusId : undefined}
                    onKeyDown={(e) => {
                      blockRepeatedEnter(e);
                    }}
                    onClick={retrySearch}
                  >
                    {t("timeline.state.retry")}
                  </Button>
                </Show>
                <Button
                  icon
                  size="xs"
                  variant="ghost"
                  class={styles.iconBtn}
                  onClick={() => close("escape")}
                  aria-label={t("timeline.search.closeSearch")}
                  data-tooltip={t("common.actions.close")}
                >
                  <X size={15} strokeWidth={1.85} />
                </Button>
              </div>
            </SearchField>
          </div>
        </div>
      </search>
    </Show>
  );
}
