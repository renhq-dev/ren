import { ownedRef } from "../../lib/ownedRef";
import { createUniqueId, Show } from "solid-js";
import ChevronDown from "@lucide/solid/icons/chevron-down";
import ChevronUp from "@lucide/solid/icons/chevron-up";
import X from "@lucide/solid/icons/x";
import { t } from "../../lib/i18n/runtime";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { Button } from "../ui/Button";
import { SearchField } from "../ui/SearchField";
import styles from "./TimelineSearchBar.module.css";
import { isSearchError } from "../../lib/timeline/timelineSearch";
import {
  createTimelineSearchBar,
  type TimelineSearchBarProps,
} from "../../lib/timeline/searchBarController";

export function TimelineSearchBar(props: TimelineSearchBarProps) {
  const statusId = createUniqueId();
  const {
    bar,
    search,
    bindBar,
    inputRef,
    retryRef,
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
  } = createTimelineSearchBar(props);
  return (
    <Show when={bar.mounted()}>
      <search
        ref={ownedRef(bindBar)}
        class={styles.wrap}
        aria-label={t("timeline.search.regionLabel")}
        inert={bar.exiting()}
      >
        <div
          class={styles.bar}
          data-state={bar.entered() ? "open" : "closed"}
          data-enter={bar.animated() && props.motion !== "none" ? "true" : undefined}
          data-motion={props.motion}
        >
          <span class={styles.barGlass} aria-hidden="true" />
          <span ref={glassSheenRef()} class={styles.barRim} aria-hidden="true" />
          <div class={styles.barContent}>
            <SearchField
              variant="bare"
              inputRef={inputRef}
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
                class={`${styles.status} ${isSearchError(bar.state()) ? styles.statusError : ""}`}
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
                    ref={retryRef}
                    size="xs"
                    variant="secondary"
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
                  <X size={16} strokeWidth={1.85} />
                </Button>
              </div>
            </SearchField>
          </div>
        </div>
      </search>
    </Show>
  );
}
