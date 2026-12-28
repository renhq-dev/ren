import { Show } from "solid-js";

export function SwapLabel(props: {
  text: string;
  class: string | undefined;
  textClass: string | undefined;
  overflowTooltip?: boolean;
}) {
  return (
    <span class={props.class}>
      <Show when={props.text} keyed>
        {(text) => (
          <span
            class={props.textClass}
            data-swap=""
            data-tooltip={props.overflowTooltip ? text : undefined}
            data-tooltip-overflow={props.overflowTooltip ? "true" : undefined}
          >
            {text}
          </span>
        )}
      </Show>
    </span>
  );
}
