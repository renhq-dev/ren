import { createEffect, createMemo, onCleanup, Show, untrack } from "solid-js";
import type { RenAgent } from "@ren/client";
import { placePicker } from "../../lib/interaction/placement";
import { resolveContextUsage } from "../../lib/threads/activeWork";
import { Button } from "../ui/Button";
import { Popover } from "../ui/Popover";
import styles from "./ContextMeter.module.css";

const RING_RADIUS = 7;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const DETAILS_FIRST = ["[data-context-details]"];

interface ContextMeterProps {
  class?: string;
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

  createEffect(() => {
    if (props.open && !usage()) props.onOpenChange(false);
  });

  createEffect(() => {
    const el = triggerEl;
    if (!props.open || !el) return;
    const ro = new ResizeObserver(() => {
      if (!el.offsetWidth) props.onOpenChange(false);
    });
    ro.observe(el);
    onCleanup(() => ro.disconnect());
  });

  return (
    <Show when={usage()}>
      {(info) => (
        <>
          <Button
            ref={(el) => {
              triggerEl = el;
            }}
            type="button"
            variant="ghost"
            size="md"
            icon
            class={`${styles.trigger} ${props.class ?? ""}`}
            data-tone={alertTone()}
            data-enter={arrivesLater ? "true" : undefined}
            onMouseDown={(e) => {
              if (props.open) e.preventDefault();
            }}
            onClick={() => props.onOpenChange(!props.open)}
            aria-expanded={props.open}
            aria-haspopup="dialog"
            aria-label={`Context: ${info().usedLabel} of ${info().maxLabel} tokens, ${info().percent}%`}
            data-tooltip="Context"
            data-tooltip-detail={`${info().usedLabel} / ${info().maxLabel} (${info().percent}%)`}
            data-tooltip-tone={alertTone()}
          >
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
            <span class={styles.percent}>{info().percent}%</span>
          </Button>
          <Popover
            when={props.open}
            anchor={() => triggerEl}
            place={placePicker}
            onClose={() => props.onOpenChange(false)}
            initialFocus={DETAILS_FIRST}
            class={styles.popover}
            role="dialog"
            aria-label="Context window"
            data-picker-popover="context"
          >
            {() => (
              <div
                class={styles.details}
                data-tone={alertTone()}
                data-context-details=""
                tabindex={-1}
              >
                <div class={styles.header}>
                  <span>Context window</span>
                  <span class={styles.value}>{info().percent}%</span>
                </div>
                <div
                  class={styles.bar}
                  role="progressbar"
                  aria-label="Context window usage"
                  aria-valuenow={info().percent}
                  aria-valuemin="0"
                  aria-valuemax="100"
                >
                  <div class={styles.fill} style={{ width: `${info().percent}%` }} />
                </div>
                <div class={styles.footer}>
                  <span>
                    {info().usedLabel} / {info().maxLabel} tokens
                  </span>
                  <Show when={info().tone === "danger"}>
                    <span>Near limit</span>
                  </Show>
                </div>
              </div>
            )}
          </Popover>
        </>
      )}
    </Show>
  );
}
