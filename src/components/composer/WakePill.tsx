import Bell from "lucide-solid/icons/bell";
import type { WakePill as WakePillState } from "../../lib/threads/subscriptions";
import { Button } from "../ui/Button";
import styles from "./WakePill.module.css";

export const WAKE_PILL_RESERVE = 176;

export function WakePill(props: { class?: string | undefined; pill: WakePillState }) {
  return (
    <Button
      type="button"
      variant="secondary"
      tone="accent"
      size="md"
      class={`${styles.pill} ${props.class ?? ""}`}
      aria-disabled="true"
      aria-label={props.pill.label}
      data-tooltip={props.pill.tooltip}
    >
      <Bell size={14} strokeWidth={1.85} aria-hidden="true" />
      <span class={styles.text}>{props.pill.label}</span>
    </Button>
  );
}
