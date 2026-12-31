import { createMemo, Show } from "solid-js";
import Eye from "@lucide/solid/icons/eye";
import EyeOff from "@lucide/solid/icons/eye-off";
import Pin from "@lucide/solid/icons/pin";
import { haptic } from "../../lib/platform/platform";
import { t } from "../../lib/i18n/runtime";
import { Button } from "../ui/Button";
import styles from "./UsageMenu.module.css";

export function UsagePinToggle(props: { pinned: boolean; label: string; onToggle: () => void }) {
  const onToggle = createMemo(() => props.onToggle);
  return (
    <Button
      icon
      size="xs"
      variant="ghost"
      tone={props.pinned ? "accent" : undefined}
      class={styles.pin}
      aria-pressed={props.pinned ? "true" : "false"}
      aria-label={t("sidebar.usage.pinLabel", { label: props.label })}
      data-tooltip={props.pinned ? t("sidebar.usage.unpinTooltip") : t("sidebar.usage.pinTooltip")}
      onClick={() => {
        haptic("select");
        onToggle()();
      }}
    >
      <Pin size={13} strokeWidth={1.85} />
    </Button>
  );
}

export function UsageHideToggle(props: { hidden: boolean; label: string; onToggle: () => void }) {
  const onToggle = createMemo(() => props.onToggle);
  return (
    <Button
      icon
      size="xs"
      variant="ghost"
      class={`${styles.hide} ${props.hidden ? styles.hideActive : ""}`}
      aria-pressed={props.hidden ? "true" : "false"}
      aria-label={
        props.hidden
          ? t("sidebar.usage.showLabel", { label: props.label })
          : t("sidebar.usage.hideLabel", { label: props.label })
      }
      data-tooltip={props.hidden ? t("sidebar.usage.showTooltip") : t("sidebar.usage.hideTooltip")}
      onClick={() => {
        haptic("select");
        onToggle()();
      }}
    >
      <Show when={props.hidden} fallback={<Eye size={13} strokeWidth={1.85} />}>
        <EyeOff size={13} strokeWidth={1.85} />
      </Show>
    </Button>
  );
}
