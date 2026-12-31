import { Show } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import { Shimmer } from "../ui/Shimmer";
import styles from "./Composer.module.css";

export function DictationStatus(props: { transcribing: boolean }) {
  return (
    <span class={styles.dictationStatus} role="status">
      <Show when={props.transcribing}>
        <Shimmer active class={styles.transcribing}>
          {() => t("composer.input.transcribing")}
        </Shimmer>
      </Show>
    </span>
  );
}
