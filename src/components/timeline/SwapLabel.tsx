import { createMemo, onCleanup, Show, untrack, type Accessor, type JSX } from "solid-js";
import { prefersReducedMotion } from "../../lib/platform/media";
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
  class: string | undefined;
  textClass: string | undefined;
  outClass: string | undefined;
  twin?: SwapLabelTwin;
  mirror?: boolean;
  overflowTooltip?: boolean;
}

export function SwapLabel(props: SwapLabelProps) {
  let trackEl: HTMLSpanElement | undefined;
  let currentEl: HTMLSpanElement | undefined;
  let exitingEl: HTMLSpanElement | undefined;

  const twin = untrack(() => props.twin);
  const followedTwin = untrack(() => props.mirror) && twin?.state ? twin : null;
  const state =
    followedTwin?.state ??
    createStatusLabelState({
      label: () => props.text,
      resetKey: () => props.resetKey,
      reducedMotion: prefersReducedMotion,
      elements: () => ({ trackEl, currentEl, exitingEl, mirror: twin?.mirror }),
    });
  if (twin && !followedTwin) twin.state = state;
  if (followedTwin) {
    onCleanup(() => {
      if (followedTwin.mirror.currentEl === currentEl) followedTwin.mirror.currentEl = undefined;
      if (followedTwin.mirror.exitingEl === exitingEl) followedTwin.mirror.exitingEl = undefined;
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
          if (followedTwin) followedTwin.mirror.currentEl = el;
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
            if (followedTwin) followedTwin.mirror.exitingEl = el;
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

interface SwapContentProps<T> {
  value: T;
  equals?: (a: T, b: T) => boolean;
  class: string | undefined;
  currentClass: string | undefined;
  outClass: string | undefined;
  children: (value: Accessor<T>, exiting: boolean) => JSX.Element;
}

export function SwapContent<T>(props: SwapContentProps<T>) {
  let trackEl: HTMLSpanElement | undefined;
  let currentEl: HTMLSpanElement | undefined;
  let exitingEl: HTMLSpanElement | undefined;

  const state = createStatusLabelState<T>({
    label: () => props.value,
    equals: untrack(() => props.equals),
    reducedMotion: prefersReducedMotion,
    elements: () => ({ trackEl, currentEl, exitingEl }),
  });

  const displayed = () => state.displayed() as T;
  const exitingBox = createMemo(() => {
    const out = state.exiting();
    return out === null ? null : { value: out };
  });
  const render = (value: Accessor<T>, exiting: boolean) =>
    untrack(() => props.children(value, exiting));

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
        }}
        class={props.currentClass}
      >
        {render(displayed, false)}
      </span>
      <Show when={exitingBox()}>
        {(box) => (
          <span
            ref={(el) => {
              exitingEl = el;
            }}
            class={props.outClass}
            aria-hidden="true"
          >
            {render(() => box().value, true)}
          </span>
        )}
      </Show>
    </span>
  );
}
