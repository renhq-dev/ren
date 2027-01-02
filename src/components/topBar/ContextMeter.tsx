import { createMemo, onSettled, Show, untrack } from "solid-js";
import CircleExclamationPoint from "@lucide/solid/icons/circle-exclamation-point";
import TriangleExclamationPoint from "@lucide/solid/icons/triangle-exclamation-point";
import type { Thread } from "../../lib/daemon/domain";
import { resolveContextUsage } from "../../lib/threads/activeWork";
import { t } from "../../lib/i18n/runtime";
import { TopBarPopover } from "./TopBarPopover";
import styles from "./ContextMeter.module.css";

const RING_RADIUS = 6.5;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const DETAILS_FIRST = ["[data-context-details]"];

interface ContextMeterProps {
  lastUsage: Thread["lastUsage"] | null | undefined;
  open: boolean;
  motion?: "none" | undefined;
  byKeyboard?: boolean | undefined;
  onOpenChange: (open: boolean, byKeyboard?: boolean) => void;
}

export function ContextMeter(props: ContextMeterProps) {
  const usage = createMemo(() => resolveContextUsage(props.lastUsage));
  const arrivesLater = untrack(usage) === null;
  const alertTone = createMemo(() => {
    const tone = usage()?.tone;
    return tone === "normal" ? undefined : tone;
  });

  const requested = createMemo(() => props.open);
  const open = createMemo(() => requested() && usage() !== null);
  const onOpenChange = createMemo(() => props.onOpenChange);
  return (
    <Show when={usage()}>
      {(info) => {
        onSettled(() => () => {
          if (requested() && !usage()) onOpenChange()(false);
        });
        return (
          <TopBarPopover
            align="right"
            open={open()}
            motion={props.motion}
            byKeyboard={props.byKeyboard}
            onOpenChange={onOpenChange()}
            label={t("composer.context.window")}
            triggerVariant="ghost"
            triggerSize="md"
            triggerIcon
            triggerClass={styles.trigger}
            triggerDataTone={alertTone()}
            triggerDataEnter={arrivesLater ? "true" : undefined}
            triggerLabel={t("composer.context.ariaLabel", {
              used: info().usedLabel,
              max: info().maxLabel,
              percent: info().percent,
            })}
            triggerTooltip={t("composer.context.tooltip")}
            triggerTooltipDetail={t("composer.context.tooltipDetail", {
              used: info().usedLabel,
              max: info().maxLabel,
              percent: info().percent,
            })}
            triggerTooltipTone={alertTone()}
            initialFocus={DETAILS_FIRST}
            popoverClass={styles.popover}
            trigger={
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
            }
          >
            <div
              class={styles.details}
              data-tone={alertTone()}
              data-context-details=""
              tabindex={-1}
            >
              <div class={styles.header}>
                <span>{t("composer.context.window")}</span>
                <span class={styles.value}>
                  <Show when={info().tone === "warn"}>
                    <TriangleExclamationPoint
                      size={12}
                      strokeWidth={2}
                      class={styles.valueIcon ?? ""}
                      aria-hidden="true"
                    />
                  </Show>
                  <Show when={info().tone === "danger"}>
                    <CircleExclamationPoint
                      size={12}
                      strokeWidth={2}
                      class={styles.valueIcon ?? ""}
                      aria-hidden="true"
                    />
                  </Show>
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
          </TopBarPopover>
        );
      }}
    </Show>
  );
}
