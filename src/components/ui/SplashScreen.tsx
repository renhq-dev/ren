import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import CircleExclamationPoint from "@lucide/solid/icons/circle-exclamation-point";
import { loaderPhaseDelay, scheduleSplashExit, type BootPhase } from "../../lib/boot";
import { isDiagnosticText } from "../../lib/errorText";
import { t } from "../../lib/i18n/runtime";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { Button } from "./Button";
import { DiagnosticBlock } from "./Callout";
import { EditorialCommand, EditorialCompactCard, EditorialStatus } from "./EditorialCard";
import { Shimmer } from "./Shimmer";
import styles from "./SplashScreen.module.css";

const SPLASH_DIAGNOSTIC_RE = /\bprobe failed\b/i;

export function isSplashDiagnostic(text: string): boolean {
  return isDiagnosticText(text) || SPLASH_DIAGNOSTIC_RE.test(text) || text.includes("\n");
}

function resolveSplashError(input: Pick<SplashErrorCardProps, "error" | "diagnostic" | "hint">) {
  const rawError = input.error?.trim() || null;
  const rawHint = input.hint?.trim() || null;
  const explicitDiag = input.diagnostic?.trim() || null;
  const fallbackTitle = t("platform.splash.unreachableTitle");
  if (rawError && !explicitDiag && isSplashDiagnostic(rawError)) {
    return {
      title: fallbackTitle,
      detail: rawHint || t("platform.splash.unreachableDetail"),
      diagnostic: rawError,
    };
  }
  if (rawHint && !explicitDiag && isSplashDiagnostic(rawHint)) {
    return {
      title: rawError || fallbackTitle,
      detail: null,
      diagnostic: rawHint,
    };
  }
  return {
    title: rawError || fallbackTitle,
    detail: rawHint,
    diagnostic: explicitDiag,
  };
}

interface SplashErrorCardProps extends Pick<SplashScreenProps, "error" | "onRetry" | "actions"> {
  diagnostic?: SplashScreenProps["diagnostic"];
  command?: SplashScreenProps["command"];
  hint?: SplashScreenProps["hint"];
  retrying?: SplashScreenProps["retrying"];
  class?: string | undefined;
  bodyClass?: string | undefined;
  bodyRef?: (el: HTMLDivElement) => void;
}

function SplashErrorCard(props: SplashErrorCardProps) {
  const onRetry = createMemo(() => props.onRetry);
  const resolved = createMemo(() => resolveSplashError(props));
  const detail = createMemo(() => resolved().detail ?? undefined);
  const meta = createMemo(() =>
    props.retrying ? (
      <EditorialStatus live>{t("platform.splash.retrying")}</EditorialStatus>
    ) : undefined,
  );
  const actions = createMemo(
    () =>
      props.actions ?? (
        <Button variant="secondary" size="sm" onClick={() => onRetry()()}>
          {t("startup.retry")}
        </Button>
      ),
  );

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
        {(command) => (
          <EditorialCommand label={t("platform.splash.startCommandLabel")} command={command()} />
        )}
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
  actions?: JSX.Element;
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

  createEffect(
    () => ({
      phase: props.phase,
      error: isError(),
      label: isError() ? t("platform.splash.errorAriaLabel") : t("startup.splash.ariaLabel"),
    }),
    ({ phase, error, label }) => {
      if (!splash) return;
      splash.dataset.phase = phase;
      splash.setAttribute("aria-busy", String(phase !== "ready" && !error));
      splash.setAttribute("aria-label", label);
    },
  );

  createEffect(
    () => props.phase === "ready",
    (ready) => {
      if (!ready) return undefined;
      return scheduleSplashExit(window, {
        start: () => splash?.setAttribute("data-exit", ""),
        remove: () => {
          splash?.remove();
          document.getElementById("ren-boot-splash-style")?.remove();
          props.onExited();
        },
      });
    },
  );

  return (
    <Show when={anchor && (isError() || props.phase === "slow") ? anchor : undefined}>
      {(mount) => (
        <Portal mount={mount()}>
          <Show
            when={isError()}
            fallback={
              <div class={styles.statusSlot}>
                <Shimmer active class={styles.hint} delay={shimmerDelay()}>
                  {() => t("platform.splash.stillConnecting")}
                </Shimmer>
              </div>
            }
          >
            <div class={styles.statusSlot}>
              <SplashErrorCard
                class={styles.card}
                bodyClass={styles.body}
                bodyRef={scrollFadeRef()}
                error={props.error}
                diagnostic={props.diagnostic}
                command={props.command}
                hint={props.hint}
                retrying={props.retrying}
                onRetry={() => props.onRetry()}
                actions={props.actions}
              />
            </div>
          </Show>
        </Portal>
      )}
    </Show>
  );
}
