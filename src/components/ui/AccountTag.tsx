import { createMemo, Show } from "solid-js";
import { resolveAccountTag } from "../../lib/harnesses/accountRegistry";
import { tooltipFocusRef } from "../../lib/interaction/tooltip";
import { Pill, type PillTone } from "./Pill";
import styles from "./AccountTag.module.css";

interface AccountTagProps {
  harnessId?: string | null | undefined;
  label?: string | null | undefined;
  tooltip?: string | false | undefined;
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

  const hasDetails = createMemo(() => Boolean(props.tooltip));

  return (
    <Show when={resolved()}>
      {(text) => (
        <Pill
          ref={tooltipFocusRef(hasDetails)}
          size="xs"
          tone={props.tone ?? "neutral"}
          class={`${styles.tag} ${props.class ?? ""}`}
          data-account-tag=""
          data-tooltip={props.tooltip === false ? undefined : props.tooltip || text()}
          data-tooltip-overflow={hasDetails() || props.tooltip === false ? undefined : "true"}
        >
          <span class={styles.text}>{text()}</span>
        </Pill>
      )}
    </Show>
  );
}
