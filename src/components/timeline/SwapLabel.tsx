import { onCleanup, Show, untrack, type Accessor } from "solid-js";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import { createStatusLabelState, type StatusLabelMirror } from "../../lib/timeline/statusRow";

interface SwapLabelTwin {
  state?: { displayed: Accessor<string | null>; exiting: Accessor<string | null> };
  mirror: StatusLabelMirror;
}

export function createSwapLabelTwin(): SwapLabelTwin {
  return { mirror: {} };
}

interface SwapLabelProps {
  text: string;
  resetKey?: unknown;
  class: string;
  textClass: string;
  outClass: string;
  twin?: SwapLabelTwin;
  mirror?: boolean;
  overflowTooltip?: boolean;
}

export function SwapLabel(props: SwapLabelProps) {
  let trackEl: HTMLSpanElement | undefined;
  let currentEl: HTMLSpanElement | undefined;
  let exitingEl: HTMLSpanElement | undefined;

  const twin = untrack(() => props.twin);
  const follows = Boolean(untrack(() => props.mirror) && twin?.state);
  const state = follows
    ? twin!.state!
    : createStatusLabelState({
        label: () => props.text,
        resetKey: () => props.resetKey,
        reducedMotion: prefersReducedMotion,
        elements: () => ({ trackEl, currentEl, exitingEl, mirror: twin?.mirror }),
      });
  if (twin && !follows) twin.state = state;
  if (follows) {
    onCleanup(() => {
      if (twin!.mirror.currentEl === currentEl) twin!.mirror.currentEl = undefined;
      if (twin!.mirror.exitingEl === exitingEl) twin!.mirror.exitingEl = undefined;
    });
  }

  return (
    <span
      ref={(el) => {
        trackEl = el;
      }}
      class={props.class}
    >
      <span
        ref={(el) => {
          currentEl = el;
          if (follows) twin!.mirror.currentEl = el;
        }}
        class={props.textClass}
        data-tooltip={props.overflowTooltip ? (state.displayed() ?? undefined) : undefined}
        data-tooltip-overflow={props.overflowTooltip ? "true" : undefined}
      >
        {state.displayed()}
      </span>
      <Show when={state.exiting() !== null}>
        <span
          ref={(el) => {
            exitingEl = el;
            if (follows) twin!.mirror.exitingEl = el;
          }}
          class={props.outClass}
          aria-hidden="true"
        >
          {state.exiting()}
        </span>
      </Show>
    </span>
  );
}
