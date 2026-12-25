import { createMemo, Show } from "solid-js";
import Eye from "lucide-solid/icons/eye";
import EyeOff from "lucide-solid/icons/eye-off";
import Pin from "lucide-solid/icons/pin";
import { haptic } from "../../lib/platform/platform";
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
      aria-pressed={props.pinned}
      aria-label={`Pin ${props.label}`}
      data-tooltip={props.pinned ? "Unpin from sidebar" : "Pin to sidebar"}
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
      aria-pressed={props.hidden}
      aria-label={props.hidden ? `Show ${props.label}` : `Hide ${props.label}`}
      data-tooltip={props.hidden ? "Show in usage" : "Hide from usage"}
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
