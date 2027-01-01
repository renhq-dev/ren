import { ownedRef } from "../../lib/ownedRef";
import { Show } from "solid-js";
import { Portal } from "@solidjs/web";
import styles from "./TooltipHost.module.css";
import { createTooltipController } from "../../lib/interaction/tooltipController";

export function TooltipHost() {
  const {
    tooltipId,
    presence,
    shownContent,
    entered,
    instant,
    bindPanel,
    positionerRef,
    linesRef,
  } = createTooltipController();
  return (
    <Portal>
      <Show when={presence.mounted() && shownContent()}>
        {(content) => (
          <div ref={positionerRef} class={styles.positioner}>
            <div
              ref={ownedRef(bindPanel)}
              id={tooltipId}
              role="tooltip"
              class={styles.tooltip}
              data-state={entered() ? "open" : "closed"}
              data-tone={content().tone ?? undefined}
              data-instant={instant() ? "" : undefined}
            >
              <span class={styles.glass} aria-hidden="true" />
              <div class={styles.content}>
                <div ref={linesRef} class={styles.lines}>
                  <span class={styles.primary}>{content().text}</span>
                  <Show when={content().detail}>
                    {(detail) => <span class={styles.detail}>{detail()}</span>}
                  </Show>
                </div>
              </div>
            </div>
          </div>
        )}
      </Show>
    </Portal>
  );
}
