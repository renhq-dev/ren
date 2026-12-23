import { createEffect, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import CircleAlert from "lucide-solid/icons/circle-exclamation-point";
import { loaderPhaseDelay, scheduleSplashExit, type BootPhase } from "../../lib/boot";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { Button } from "./Button";
import { CopyIcon } from "./CopyIcon";
import { LiveDot } from "./LiveDot";
import { Shimmer } from "./Shimmer";
import styles from "./SplashScreen.module.css";

interface SplashScreenProps {
  phase: BootPhase;
  error: string | null;
  command?: string | null;
  hint?: string | null;
  retrying?: boolean;
  onRetry: () => void;
  onExited: () => void;
}

function CommandChip(props: { command: string }) {
  const feedback = createCopyFeedback();
  const copied = () => feedback.isCopied();
  return (
    <div class={styles.start}>
      <span class={styles.note}>Start it with</span>
      <div class={styles.command}>
        <code class={styles.code}>{props.command}</code>
        <Button
          icon
          size="xs"
          class={styles.copy}
          aria-label={`Copy ${props.command}`}
          data-tooltip={copied() ? "Copied" : "Copy"}
          onClick={() => void feedback.copy(props.command)}
        >
          <CopyIcon copied={copied()} checkClass={styles.copied} />
        </Button>
      </div>
    </div>
  );
}

export function SplashScreen(props: SplashScreenProps) {
  const splash = document.getElementById("ren-boot-splash");
  const anchor = splash?.querySelector(".ren-boot-anchor");
  const isError = () => props.phase === "error";

  const bloomDelay = () =>
    loaderPhaseDelay(splash?.querySelector(".ren-boot-bloom")?.getAnimations?.()[0]) ?? "0ms";

  createEffect(() => {
    if (!splash) return;
    splash.dataset.phase = props.phase;
    splash.setAttribute("aria-busy", String(props.phase !== "ready" && !isError()));
    splash.setAttribute("aria-label", isError() ? "Connection error" : "Loading ren");
  });

  createEffect(() => {
    if (props.phase !== "ready") return;
    const cancel = scheduleSplashExit(window, {
      start: () => splash?.setAttribute("data-exit", ""),
      remove: () => {
        splash?.remove();
        document.getElementById("ren-boot-splash-style")?.remove();
        props.onExited();
      },
    });
    onCleanup(cancel);
  });

  return (
    <Show when={anchor && (isError() || props.phase === "slow")}>
      <Portal mount={anchor!}>
        <Show
          when={isError()}
          fallback={
            <div class={styles.statusSlot}>
              <Shimmer active class={styles.hint} delay={bloomDelay()}>
                {() => "Still connecting…"}
              </Shimmer>
            </div>
          }
        >
          <div class={styles.statusSlot}>
            <div class={styles.card} data-selectable="true">
              <div class={styles.body} ref={(el) => attachScrollFade(el)}>
                <div class={styles.header}>
                  <span class={styles.well}>
                    <CircleAlert size={15} strokeWidth={2} aria-hidden="true" />
                  </span>
                  <div class={styles.message}>
                    <span class={styles.title}>{props.error || "Couldn't reach ren"}</span>
                    <Show when={props.hint}>
                      {(hint) => <span class={styles.note}>{hint()}</span>}
                    </Show>
                  </div>
                </div>
                <Show when={props.command}>{(command) => <CommandChip command={command()} />}</Show>
              </div>
              <div class={styles.footer}>
                <Show when={props.retrying}>
                  <span class={styles.retrying}>
                    <LiveDot size={6} />
                    Retrying…
                  </span>
                </Show>
                <Button
                  variant="secondary"
                  size="md"
                  class={styles.retryBtn}
                  onClick={() => props.onRetry()}
                >
                  Retry
                </Button>
              </div>
            </div>
          </div>
        </Show>
      </Portal>
    </Show>
  );
}
