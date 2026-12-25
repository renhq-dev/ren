import { Show } from "solid-js";
import { splitFileExtension } from "../../lib/git/locationDiff";
import styles from "./FileName.module.css";

export function FileName(props: { name: string; class?: string | undefined }) {
  const parts = () => splitFileExtension(props.name);
  return (
    <span class={`${styles.name} ${props.class ?? ""}`} translate="no">
      <span class={styles.stem}>{parts().stem}</span>
      <Show when={parts().extension}>
        <span class={styles.extension}>{parts().extension}</span>
      </Show>
    </span>
  );
}
