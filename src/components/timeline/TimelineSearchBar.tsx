import { createEffect, createMemo, onCleanup, Show, untrack } from "solid-js";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronUp from "lucide-solid/icons/chevron-up";
import X from "lucide-solid/icons/x";
import { isImeComposing } from "../../lib/interaction/ime";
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
import { Button } from "../ui/Button";
import { SearchField } from "../ui/SearchField";
import styles from "./TimelineSearchBar.module.css";

interface TimelineSearchBarProps {
  open: boolean;
  motion?: "none";
  search: TimelineSearch;
  onClose: () => void;
  barRef: (el: HTMLDivElement) => void;
  focusRef?: (focus: () => void) => void;
}

export function TimelineSearchBar(props: TimelineSearchBarProps) {
  const search = untrack(() => props.search);
  const bar = createSearchBarPresence(
    () => props.open,
    search,
    () => props.motion === "none",
  );
  const status = createMemo(() => formatMatchStatus(bar.state()));
  const busy = () => ["searching", "loading"].includes(bar.state().phase);
  const canStep = () => bar.state().active !== null && bar.state().phase !== "searching";
  let barEl: HTMLDivElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let previousFocus: HTMLElement | null = null;

  const focusInput = () => {
    inputEl?.focus({ preventScroll: true });
    inputEl?.select();
  };
  untrack(() => props.focusRef?.(focusInput));

  const focusIsInside = () => Boolean(barEl?.contains(document.activeElement));

  const close = (reason: OverlayCloseReason) => {
    if (!props.open) return;
    const restores = focusIsInside() || document.activeElement === document.body;
    props.onClose();
    if (reason === "escape" && restores && previousFocus && canTakeFocus(previousFocus)) {
      previousFocus.focus({ preventScroll: true });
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
    search.step(e.shiftKey ? -1 : 1);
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
        <SearchField
          variant="bar"
          class={styles.bar}
          state={bar.entered() ? "open" : "closed"}
          animated={bar.animated()}
          motion={props.motion}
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
          onKeyDown={onKeyDown}
        >
          <span
            class={`${styles.status} ${bar.state().phase === "error" ? styles.statusError : ""}`}
            role="status"
            data-tooltip={bar.state().error ?? (status() || undefined)}
            data-tooltip-overflow={bar.state().error ? undefined : "true"}
            data-tooltip-tone={bar.state().error ? "danger" : undefined}
          >
            {status()}
          </span>
          <div class={styles.actions}>
            <Show
              when={canRetrySearch(bar.state())}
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
                size="sm"
                variant="ghost"
                class={styles.retryBtn}
                onClick={() => search.retry()}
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
    </Show>
  );
}
