import { createEffect, createMemo, Show, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import { resolveContextUsage } from "../../lib/threads/activeWork";
import { t } from "../../lib/i18n/runtime";
import { ComposerPopover } from "./Picker";
import styles from "./ContextMeter.module.css";

const RING_RADIUS = 7;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const DETAILS_FIRST = ["[data-context-details]"];

interface ContextMeterProps {
  class?: string | undefined;
  lastUsage: RenAgent["lastUsage"] | null | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ContextMeter(props: ContextMeterProps) {
  let triggerEl: HTMLButtonElement | undefined;
  const usage = createMemo(() => resolveContextUsage(props.lastUsage));
  const arrivesLater = untrack(usage) === null;
  const alertTone = createMemo(() => {
    const tone = usage()?.tone;
    return tone === "normal" ? undefined : tone;
  });

  createEffect(
    () => props.open && !usage(),
    (shouldClose) => {
      if (shouldClose) props.onOpenChange(false);
    },
  );

  createEffect(
    () => props.open,
    (isOpen) => {
      const el = triggerEl;
      if (!isOpen || !el) return undefined;
      const ro = new ResizeObserver(() => {
        if (!el.offsetWidth) props.onOpenChange(false);
      });
      ro.observe(el);
      return () => ro.disconnect();
    },
  );

  return (
    <Show when={usage()}>
      {(info) => (
        <ComposerPopover
          popoverName="context"
          variant="ghost"
          size="md"
          icon
          class={`${styles.trigger} ${props.class ?? ""}`}
          triggerRef={(el) => {
            triggerEl = el;
          }}
          open={props.open}
          onOpenChange={props.onOpenChange}
          data-tone={alertTone()}
          data-enter={arrivesLater ? "true" : undefined}
          aria-label={t("composer.context.ariaLabel", {
            used: info().usedLabel,
            max: info().maxLabel,
            percent: info().percent,
          })}
          data-tooltip={t("composer.context.tooltip")}
          data-tooltip-detail={t("composer.context.tooltipDetail", {
            used: info().usedLabel,
            max: info().maxLabel,
            percent: info().percent,
          })}
          data-tooltip-tone={alertTone()}
          initialFocus={DETAILS_FIRST}
          popoverClass={styles.popover}
          popoverRole="dialog"
          popoverLabel={t("composer.context.window")}
          trigger={
            <>
              <svg class={styles.ring} viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle class={styles.track} cx="8" cy="8" r={RING_RADIUS} />
                <circle
                  class={styles.arc}
                  cx="8"
                  cy="8"
                  r={RING_RADIUS}
                  transform="rotate(-90 8 8)"
                  stroke-dasharray={`${RING_LENGTH}`}
                  style={{ "stroke-dashoffset": `${RING_LENGTH * (1 - info().percent / 100)}` }}
                />
              </svg>
              <span class={styles.percent}>
                {t("composer.context.percent", { percent: info().percent })}
              </span>
            </>
          }
        >
          <div class={styles.details} data-tone={alertTone()} data-context-details="" tabindex={-1}>
            <div class={styles.header}>
              <span>{t("composer.context.window")}</span>
              <span class={styles.value}>
                {t("composer.context.percent", { percent: info().percent })}
              </span>
            </div>
            <div
              class={styles.bar}
              role="progressbar"
              aria-label={t("composer.context.usageLabel")}
              aria-valuenow={info().percent}
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <div class={styles.fill} style={{ width: `${info().percent}%` }} />
            </div>
            <div class={styles.footer}>
              <span>
                {t("composer.context.tokens", {
                  used: info().usedLabel,
                  max: info().maxLabel,
                })}
              </span>
              <Show when={info().tone === "danger"}>
                <span>{t("composer.context.nearLimit")}</span>
              </Show>
            </div>
          </div>
        </ComposerPopover>
      )}
    </Show>
  );
}
