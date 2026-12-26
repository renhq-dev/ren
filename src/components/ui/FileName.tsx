import { createMemo, Show } from "solid-js";
import { splitFileExtension } from "../../lib/git/locationDiff";
import styles from "./FileName.module.css";

export function FileName(props: { name: string; class?: string | undefined }) {
  const parts = createMemo(() => splitFileExtension(props.name.replace(/\r\n|\r|\n/g, " ")));
  return (
    <span class={`${styles.name} ${props.class ?? ""}`} translate="no">
      <span class={styles.stem}>{parts().stem}</span>
      <Show when={parts().extension}>
        {(extension) => <span class={styles.extension}>{extension()}</span>}
      </Show>
    </span>
  );
}
