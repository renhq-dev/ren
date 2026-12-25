import { createMemo, Show, untrack, type JSX } from "solid-js";
import { createShimmerDelay, syncShimmerPhase } from "../../lib/timeline/statusRow";
import styles from "./Shimmer.module.css";

interface ShimmerProps {
  active: boolean;
  primed?: boolean;
  class?: string | undefined;
  delay?: string;
  children: (copy: boolean) => JSX.Element;
}

export function Shimmer(props: ShimmerProps) {
  const active = createMemo(() => props.active);
  const mounted = createMemo(() => active() || Boolean(props.primed));
  const followsClock = createMemo(() => props.delay === undefined);
  const clockDelay = createShimmerDelay(() => active() && followsClock());
  const delay = () => props.delay ?? clockDelay();
  const render = (copy: boolean) => untrack(() => props.children(copy));

  return (
    <span
      class={`${styles.shimmer} ${props.class ?? ""}`}
      data-shimmer={active() ? "" : undefined}
      style={{ "--shimmer-delay": active() ? delay() : undefined }}
      onAnimationStart={(event) => {
        if (followsClock()) syncShimmerPhase(event);
      }}
    >
      {render(false)}
      <Show when={mounted()}>
        <span class={styles.window} data-shimmer-window="" aria-hidden="true">
          <span class={styles.copy} data-shimmer-copy="">
            {render(true)}
          </span>
        </span>
      </Show>
    </span>
  );
}
