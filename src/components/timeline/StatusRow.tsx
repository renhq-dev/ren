import { Show, type JSX } from "solid-js";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { createElapsedClock, ElapsedTimer } from "./ElapsedTimer";
import { Shimmer } from "../ui/Shimmer";
import styles from "./StatusRow.module.css";
import { createSwapLabelTwin, SwapLabel } from "./SwapLabel";

interface StatusRowProps {
  label: string;
  trailing?: JSX.Element;
  running: boolean;
  shimmer?: boolean;
  tone?: "warn" | "wait";
  startedAtMs: number | null | undefined;
  resetKey?: string | null;
  onClick?: (e?: MouseEvent) => void;
  onPointerDown?: () => void;
  expanded?: boolean;
  haspopup?: "menu" | "dialog";
  tooltip?: string;
  buttonRef?: (el: HTMLElement) => void;
  class?: string;
}

export function StatusRow(props: StatusRowProps) {
  const interactive = () => Boolean(props.onClick);
  const opensMenu = () => Boolean(props.haspopup) && props.expanded !== undefined;
  const shouldShimmer = () => props.shimmer ?? props.running;
  const clock = createElapsedClock({
    startedAtMs: () => (props.running ? props.startedAtMs : null),
    resetKey: () => props.resetKey,
  });
  const labelTwin = createSwapLabelTwin();

  const onKeyDown = (e: KeyboardEvent) => {
    if (!props.onClick || e.defaultPrevented) return;
    if (e.key === "Enter" && !e.repeat) {
      e.preventDefault();
      props.onClick();
    } else if (e.key === " ") {
      e.preventDefault();
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (!props.onClick || e.defaultPrevented) return;
    if (e.key === " ") {
      e.preventDefault();
      props.onClick();
    }
  };

  return (
    <div class={`${styles.row} ${props.class ?? ""}`}>
      <div
        ref={(el) => props.buttonRef?.(el)}
        role={interactive() ? "button" : undefined}
        tabIndex={interactive() ? 0 : undefined}
        class={`${styles.pill} ${interactive() ? styles.pillButton : ""}`}
        data-tone={props.tone}
        data-tooltip={props.tooltip}
        data-disclosure=""
        aria-expanded={interactive() ? props.expanded : undefined}
        aria-haspopup={interactive() ? props.haspopup : undefined}
        onPointerDown={() => props.onPointerDown?.()}
        onClick={(e) => props.onClick?.(e)}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
      >
        <Shimmer active={shouldShimmer()} primed={props.running} class={styles.body}>
          {(copy) => (
            <>
              <SwapLabel
                text={props.label}
                resetKey={props.resetKey}
                class={styles.labelTrack}
                textClass={styles.label}
                outClass={styles.labelOut}
                twin={labelTwin}
                mirror={copy}
                overflowTooltip={!copy && !props.tooltip && !props.expanded}
              />
              {copy ? null : props.trailing}
              <ElapsedTimer clock={clock} />
            </>
          )}
        </Shimmer>
        <Show when={interactive()}>
          <DisclosureChevron down={opensMenu()} open={Boolean(props.expanded)} rest="open" />
        </Show>
      </div>
    </div>
  );
}
