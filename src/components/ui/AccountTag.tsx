import { Show } from "solid-js";
import { resolveAccountTag } from "../../lib/harnesses/accountRegistry";
import styles from "./AccountTag.module.css";

interface AccountTagProps {
  harnessId?: string | null;
  label?: string | null;
  tooltip?: string;
  class?: string;
}

export function AccountTag(props: AccountTagProps) {
  const resolved = () => {
    if (props.label !== undefined) {
      const trimmed = props.label?.trim();
      return trimmed || null;
    }
    return resolveAccountTag(props.harnessId);
  };

  return (
    <Show when={resolved()}>
      {(text) => (
        <span
          class={`${styles.tag} ${props.class ?? ""}`}
          data-account-tag=""
          data-tooltip={props.tooltip || text()}
          data-tooltip-overflow={props.tooltip ? undefined : "true"}
        >
          <span class={styles.text}>{text()}</span>
        </span>
      )}
    </Show>
  );
}
