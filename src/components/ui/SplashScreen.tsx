import { createEffect, createMemo, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import CircleExclamationPoint from "lucide-solid/icons/circle-exclamation-point";
import { loaderPhaseDelay, scheduleSplashExit, type BootPhase } from "../../lib/boot";
import { isDiagnosticText } from "../../lib/errorText";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { Button } from "./Button";
import { DiagnosticBlock } from "./Callout";
import { EditorialCommand, EditorialCompactCard, EditorialStatus } from "./EditorialCard";
import { Shimmer } from "./Shimmer";
import styles from "./SplashScreen.module.css";

const SPLASH_DIAGNOSTIC_RE = /\bprobe failed\b/i;

export function isSplashDiagnostic(text: string): boolean {
  return isDiagnosticText(text) || SPLASH_DIAGNOSTIC_RE.test(text) || text.includes("\n");
}

export function resolveSplashError(input: {
  error: string | null;
  diagnostic?: string | null | undefined;
  hint?: string | null | undefined;
}) {
  const rawError = input.error?.trim() || null;
  const rawHint = input.hint?.trim() || null;
  const explicitDiag = input.diagnostic?.trim() || null;
  if (rawError && !explicitDiag && isSplashDiagnostic(rawError)) {
    return {
      title: "Couldn't reach ren",
      detail: rawHint || "Check that ren is running on the primary host, then retry.",
      diagnostic: rawError,
    };
  }
  if (rawHint && !explicitDiag && isSplashDiagnostic(rawHint)) {
    return {
      title: rawError || "Couldn't reach ren",
      detail: null,
      diagnostic: rawHint,
    };
  }
  return {
    title: rawError || "Couldn't reach ren",
    detail: rawHint,
    diagnostic: explicitDiag,
  };
}

interface SplashErrorCardProps {
  error: string | null;
  diagnostic?: string | null | undefined;
  command?: string | null | undefined;
  hint?: string | null | undefined;
  retrying?: boolean | undefined;
  class?: string | undefined;
  bodyClass?: string | undefined;
  bodyRef?: (el: HTMLDivElement) => void;
  onRetry: () => void;
}

function SplashErrorCard(props: SplashErrorCardProps) {
  const onRetry = createMemo(() => props.onRetry);
  const resolved = createMemo(() => resolveSplashError(props));
  const detail = createMemo(() => resolved().detail ?? undefined);
  const meta = createMemo(() =>
    props.retrying ? <EditorialStatus live>Retrying…</EditorialStatus> : undefined,
  );
  const actions = createMemo(() => (
    <Button variant="secondary" size="sm" onClick={() => onRetry()()}>
      Retry
    </Button>
  ));

  return (
    <EditorialCompactCard
      as="h1"
      tone="danger"
      class={props.class}
      bodyClass={props.bodyClass}
      bodyRef={props.bodyRef}
      icon={<CircleExclamationPoint size={15} strokeWidth={1.85} aria-hidden="true" />}
      title={resolved().title}
      detail={detail()}
      meta={meta()}
      actions={actions()}
    >
      <Show when={props.command}>
        {(command) => <EditorialCommand label="Start it with" command={command()} />}
      </Show>
      <Show when={resolved().diagnostic}>
        {(text) => <DiagnosticBlock>{text()}</DiagnosticBlock>}
      </Show>
    </EditorialCompactCard>
  );
}

interface SplashScreenProps {
  phase: BootPhase;
  error: string | null;
  diagnostic?: string | null;
  command?: string | null;
  hint?: string | null;
  retrying?: boolean;
  onRetry: () => void;
  onExited: () => void;
}

export function SplashScreen(props: SplashScreenProps) {
  const splash = document.getElementById("ren-boot-splash");
  const anchor = splash?.querySelector(".ren-boot-anchor");
  const isError = () => props.phase === "error";

  const shimmerDelay = () => {
    const shimmer = splash?.querySelector(".ren-boot-shimmer-copy");
    const anim =
      shimmer && typeof shimmer.getAnimations === "function"
        ? shimmer.getAnimations().at(0)
        : undefined;
    return loaderPhaseDelay(anim) ?? "0ms";
  };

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
    <Show when={anchor && (isError() || props.phase === "slow") ? anchor : undefined}>
      {(mount) => (
        <Portal mount={mount()}>
          <Show
            when={isError()}
            fallback={
              <div class={styles.statusSlot}>
                <Shimmer active class={styles.hint} delay={shimmerDelay()}>
                  {() => "Still connecting…"}
                </Shimmer>
              </div>
            }
          >
            <div class={styles.statusSlot}>
              <SplashErrorCard
                class={styles.card}
                bodyClass={styles.body}
                bodyRef={(el) => attachScrollFade(el)}
                error={props.error}
                diagnostic={props.diagnostic}
                command={props.command}
                hint={props.hint}
                retrying={props.retrying}
                onRetry={() => props.onRetry()}
              />
            </div>
          </Show>
        </Portal>
      )}
    </Show>
  );
}
