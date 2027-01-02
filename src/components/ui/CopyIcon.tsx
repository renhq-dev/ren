import { Show } from "solid-js";
import Check from "@lucide/solid/icons/check";
import Copy from "@lucide/solid/icons/copy";
import { createCopyIconState, createSwapState } from "../../lib/motion/copyIcon";
import { Spinner } from "./Spinner";
import styles from "./CopyIcon.module.css";

interface CopyIconProps {
  copied: boolean;
  pending?: boolean | undefined;
  size?: number;
  class?: string | undefined;
  checkClass?: string | undefined;
}

export function CopyIcon(props: CopyIconProps) {
  const size = () => props.size ?? 14;
  const isPending = () => Boolean(props.pending);
  const isCopied = () => !isPending() && props.copied;
  const state = createCopyIconState(isCopied);
  const pendingState = createSwapState(isPending);
  const engaged = () => state.engaged() || pendingState.engaged();
  return (
    <span
      class={`${styles.wrap} ${props.class ?? ""}`}
      data-copied={state.shown() ? "true" : "false"}
      data-pending={pendingState.shown() ? "true" : undefined}
      data-engaged={engaged() ? "true" : undefined}
      aria-hidden="true"
    >
      <span class={`${styles.layer} ${styles.copy}`}>
        <Copy size={size()} strokeWidth={size() <= 12 ? 2 : 1.85} />
      </span>
      <Show when={pendingState.engaged()}>
        <span class={`${styles.layer} ${styles.pending}`}>
          <Spinner size={size()} inheritColor />
        </span>
      </Show>
      <Show when={state.engaged()}>
        <span class={`${styles.layer} ${styles.check} ${props.checkClass ?? ""}`}>
          <Check size={size()} strokeWidth={2} />
        </span>
      </Show>
    </span>
  );
}
