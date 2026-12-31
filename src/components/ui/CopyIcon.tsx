import { Show } from "solid-js";
import Check from "@lucide/solid/icons/check";
import Copy from "@lucide/solid/icons/copy";
import { createCopyIconState } from "../../lib/motion/copyIcon";
import styles from "./CopyIcon.module.css";

interface CopyIconProps {
  copied: boolean;
  size?: number;
  checkClass?: string | undefined;
}

export function CopyIcon(props: CopyIconProps) {
  const size = () => props.size ?? 14;
  const state = createCopyIconState(() => props.copied);
  return (
    <span
      class={styles.wrap}
      data-copied={state.shown() ? "true" : "false"}
      data-engaged={state.engaged() ? "true" : undefined}
      aria-hidden="true"
    >
      <span class={`${styles.layer} ${styles.copy}`}>
        <Copy size={size()} strokeWidth={size() <= 12 ? 2 : 1.85} />
      </span>
      <Show when={state.engaged()}>
        <span class={`${styles.layer} ${styles.check} ${props.checkClass ?? ""}`}>
          <Check size={size()} strokeWidth={2} />
        </span>
      </Show>
    </span>
  );
}
