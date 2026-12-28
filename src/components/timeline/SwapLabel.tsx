import { Show } from "solid-js";
import { createStatusSwap } from "../../lib/timeline/statusRow";

export function SwapLabel(props: {
  text: string;
  resetKey?: string | null | undefined;
  class: string | undefined;
  textClass: string | undefined;
  overflowTooltip?: boolean;
}) {
  const label = createStatusSwap(
    () => props.text,
    () => props.resetKey,
  );
  return (
    <span class={props.class}>
      <Show when={label()} keyed>
        {({ value, animate }) => (
          <span
            class={props.textClass}
            data-swap={animate ? "" : undefined}
            data-tooltip={props.overflowTooltip ? value : undefined}
            data-tooltip-overflow={props.overflowTooltip ? "true" : undefined}
          >
            {value}
          </span>
        )}
      </Show>
    </span>
  );
}
