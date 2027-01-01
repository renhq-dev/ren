import Bell from "@lucide/solid/icons/bell";
import { t } from "../../lib/i18n/runtime";
import type { WakePill as WakePillState } from "../../lib/threads/subscriptions";
import { Pill } from "../ui/Pill";
import styles from "./WakePill.module.css";

export const WAKE_PILL_RESERVE = 176;

export function WakePill(props: { class?: string | undefined; pill: WakePillState }) {
  return (
    <Pill
      size="sm"
      tone="accent"
      class={`${styles.pill} ${props.class ?? ""}`}
      role="status"
      tabindex={0}
      data-tooltip-detail={t("threads.wake.detail")}
      aria-label={props.pill.label}
      data-tooltip={props.pill.tooltip}
    >
      <Bell size={14} strokeWidth={1.85} class={styles.icon ?? ""} aria-hidden="true" />
      <span class={styles.text} aria-hidden="true">
        {props.pill.label}
      </span>
    </Pill>
  );
}
