import { Show } from "solid-js";
import Check from "lucide-solid/icons/check";
import type { AppUpdateStatus } from "../../lib/platform/appUpdates";
import list from "../ui/SettingsList.module.css";
import styles from "./UpdateStatus.module.css";

export function UpdateStatus(props: { status: AppUpdateStatus | null; class?: string }) {
  return (
    <span
      class={`${list.subtitle} ${styles.status} ${props.class ?? ""}`}
      data-tone={props.status?.tone ?? undefined}
      role="status"
    >
      <Show when={props.status}>
        {(current) => (
          <>
            <span class={styles.text}>{current().text}</span>
            <Show when={current().confirmed}>
              <Check size={13} strokeWidth={2} class={styles.icon} aria-hidden="true" />
            </Show>
          </>
        )}
      </Show>
    </span>
  );
}
