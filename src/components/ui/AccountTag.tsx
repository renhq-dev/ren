import { Show } from "solid-js";
import { resolveAccountTag } from "../../lib/harnesses/accountRegistry";
import { Pill, type PillTone } from "./Pill";
import styles from "./AccountTag.module.css";

interface AccountTagProps {
  harnessId?: string | null | undefined;
  label?: string | null | undefined;
  tooltip?: string | undefined;
  tone?: PillTone | undefined;
  class?: string | undefined;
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
        <Pill
          size="xs"
          tone={props.tone ?? "neutral"}
          class={`${styles.tag} ${props.class ?? ""}`}
          data-account-tag=""
          data-tooltip={props.tooltip || text()}
          data-tooltip-overflow={props.tooltip ? undefined : "true"}
        >
          <span class={styles.text}>{text()}</span>
        </Pill>
      )}
    </Show>
  );
}
