import { createMemo, Show, untrack } from "solid-js";
import ChevronDown from "@lucide/solid/icons/chevron-down";
import ChevronUp from "@lucide/solid/icons/chevron-up";
import X from "@lucide/solid/icons/x";
import { t } from "../../lib/i18n/runtime";
import { isImeComposing } from "../../lib/interaction/inputGuards";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { createEnterPhase, createPresence, PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { ownedRef } from "../../lib/ownedRef";
import type { CodePaneFindController } from "../../lib/timeline/codePaneFind";
import { Button } from "../ui/Button";
import { SearchField } from "../ui/SearchField";
import "./codePaneFind.css";
import styles from "./TimelineSearchBar.module.css";

export interface CodePaneFindBarProps {
  find: CodePaneFindController;
  regionLabel: string;
  inputLabel: string;
  placeholder: string;
}

export function CodePaneFindBar(props: CodePaneFindBarProps) {
  const find = untrack(() => props.find);
  const instant = () => find.motion() === "none";
  const presence = createPresence(find.open, () => (instant() ? 0 : PRESENCE_EXIT_MS));
  const entered = createEnterPhase({
    mounted: presence.mounted,
    visible: presence.visible,
    immediate: () => !presence.animated() || instant(),
  });
  const shownQuery = createMemo<string>((prev = untrack(find.query)) =>
    find.open() ? find.query() : prev,
  );
  const shownStatus = createMemo<string>((prev = untrack(find.status)) =>
    find.open() ? find.status() : prev,
  );

  const onKeyDown = (e: KeyboardEvent) => {
    if (!find.open() || e.key !== "Enter" || isImeComposing(e)) return;
    e.preventDefault();
    e.stopPropagation();
    find.step(e.shiftKey ? -1 : 1);
  };

  return (
    <Show when={presence.mounted()}>
      <search
        ref={ownedRef(find.bindBar)}
        class={styles.wrap}
        style={
          find.dockBottom()
            ? {
                top: "auto",
                bottom:
                  "calc(var(--space-2) + max(var(--sheet-safe-bottom, 0px), var(--reading-safe-bottom, 0px)))",
                "padding-top": "0px",
              }
            : undefined
        }
        data-dock={find.dockBottom() ? "bottom" : undefined}
        aria-label={props.regionLabel}
        inert={presence.exiting()}
      >
        <div
          class={styles.bar}
          data-state={entered() ? "open" : "closed"}
          data-enter={presence.animated() && !instant() ? "true" : undefined}
          data-motion={find.motion()}
        >
          <span class={styles.barGlass} aria-hidden="true" />
          <span ref={glassSheenRef()} class={styles.barRim} aria-hidden="true" />
          <div class={styles.barContent}>
            <SearchField
              variant="bare"
              inputRef={find.bindInput}
              query={shownQuery()}
              onQuery={(value) => find.setQuery(value)}
              clear="none"
              placeholder={props.placeholder}
              aria-label={props.inputLabel}
              onKeyDown={onKeyDown}
            >
              <span
                class={styles.status}
                role="status"
                data-tooltip={shownStatus() || undefined}
                data-tooltip-overflow="true"
              >
                {shownStatus()}
              </span>
              <div class={styles.actions}>
                <Button
                  icon
                  size="xs"
                  variant="ghost"
                  class={styles.iconBtn}
                  disabled={!find.canStep()}
                  onClick={() => find.step(-1)}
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
                  disabled={!find.canStep()}
                  onClick={() => find.step(1)}
                  aria-label={t("timeline.search.nextMatch")}
                  data-tooltip={t("timeline.search.nextMatch")}
                >
                  <ChevronDown size={16} strokeWidth={1.85} />
                </Button>
                <Button
                  icon
                  size="xs"
                  variant="ghost"
                  class={styles.iconBtn}
                  onClick={() => find.close("escape")}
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
