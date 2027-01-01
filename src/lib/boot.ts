import { t } from "./i18n/runtime";
import { createEffect, createMemo, createSignal } from "solid-js";
import type { DaemonConnState, DaemonStore } from "./daemon/daemon";
import { createReachProbe, describeUnreachable } from "./daemon/reachability";
import { isDiagnosticText } from "./errorText";

const SPLASH_DIAGNOSTIC_RE = /\bprobe failed\b/i;

export function isSplashDiagnostic(text: string): boolean {
  return isDiagnosticText(text) || SPLASH_DIAGNOSTIC_RE.test(text) || text.includes("\n");
}

export async function withBootDeadline<T>(load: Promise<T>, timeoutMs = 8000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(["boot_timeout", String(timeoutMs) + "ms"].join(":"))),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([load, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export const SLOW_BOOT_MS = 2500;
export const STAGE_BOOT_TIMEOUT_MS = 2000;
export const SPLASH_EXIT_MS = 280;
const SPLASH_REMOVE_MS = SPLASH_EXIT_MS + 60;

export interface BootGateInput {
  connState: DaemonConnState;
  initialLoaded: boolean;
  sidebarSettled: boolean;
  selectedThreadId: string | null;
  readyTimelineThreadId: string | null;
  inDraft: boolean;
  threadCount: number;
  stageSettled?: boolean;
  hasBooted: boolean;
  slowBootElapsed: boolean;
}

export type BootPhase = "booting" | "slow" | "error" | "ready";

export function isCoreBootReady(
  input: Omit<BootGateInput, "slowBootElapsed" | "stageSettled">,
): boolean {
  if (input.hasBooted) return true;
  if (input.connState !== "connected" || !input.initialLoaded || !input.sidebarSettled)
    return false;
  if (input.inDraft || input.threadCount === 0 || !input.selectedThreadId) return true;
  return input.readyTimelineThreadId === input.selectedThreadId;
}

export function isBootReady(input: Omit<BootGateInput, "slowBootElapsed">): boolean {
  if (input.hasBooted) return true;
  return isCoreBootReady(input) && (input.stageSettled ?? true);
}

export function resolveBootPhase(input: BootGateInput): BootPhase {
  if (isBootReady(input)) return "ready";
  if (input.connState === "error") return "error";
  if (input.slowBootElapsed) {
    return input.connState === "reconnecting" ? "error" : "slow";
  }
  return "booting";
}

interface AppBootOptions {
  daemon: Pick<
    DaemonStore,
    "connState" | "initialLoaded" | "selectedId" | "threads" | "error" | "clientEpoch"
  >;
  sidebarSettled: () => boolean;
  readyTimelineThreadId: () => string | null;
  inDraft: () => boolean;
  stageSettled?: () => boolean;
  splashMounted: () => boolean;
}

export function createAppBoot(options: AppBootOptions) {
  const { daemon } = options;
  const [slowBootElapsed, setSlowBootElapsed] = createSignal(() => {
    daemon.clientEpoch();
    return false;
  });
  const [stageTimedOut, setStageTimedOut] = createSignal(() => {
    daemon.clientEpoch();
    return false;
  });

  const coreReady = createMemo(() =>
    isCoreBootReady({
      connState: daemon.connState(),
      initialLoaded: daemon.initialLoaded(),
      sidebarSettled: options.sidebarSettled(),
      selectedThreadId: daemon.selectedId(),
      readyTimelineThreadId: options.readyTimelineThreadId(),
      inDraft: options.inDraft(),
      threadCount: daemon.threads().length,
      hasBooted: false,
    }),
  );
  const stageSettled = createMemo(
    () => coreReady() && (stageTimedOut() || (options.stageSettled?.() ?? true)),
  );

  const phase = createMemo<BootPhase>((prev) =>
    prev === "ready"
      ? prev
      : resolveBootPhase({
          connState: daemon.connState(),
          initialLoaded: daemon.initialLoaded(),
          sidebarSettled: options.sidebarSettled(),
          selectedThreadId: daemon.selectedId(),
          readyTimelineThreadId: options.readyTimelineThreadId(),
          inDraft: options.inDraft(),
          threadCount: daemon.threads().length,
          stageSettled: stageSettled(),
          hasBooted: false,
          slowBootElapsed: slowBootElapsed(),
        }),
  );

  const connFailing = createMemo(() => {
    const state = daemon.connState();
    return options.splashMounted() && (state === "reconnecting" || state === "error");
  });
  const unreachable = createReachProbe(connFailing);
  const splashError = createMemo(() => {
    const error = daemon.error();
    return error
      ? { title: error, command: null, hint: null }
      : describeUnreachable(unreachable(), import.meta.env.DEV);
  });

  const hasBooted = createMemo(() => phase() === "ready");
  createEffect(
    () => [daemon.clientEpoch(), hasBooted()] as const,
    ([, booted]) => {
      if (booted) return undefined;
      const timer = setTimeout(() => setSlowBootElapsed(true), SLOW_BOOT_MS);
      return () => clearTimeout(timer);
    },
  );
  createEffect(
    () => [daemon.clientEpoch(), hasBooted(), coreReady(), stageSettled()] as const,
    ([, booted, core, settled]) => {
      if (booted || !core || settled) return undefined;
      const timer = setTimeout(() => setStageTimedOut(true), STAGE_BOOT_TIMEOUT_MS);
      return () => clearTimeout(timer);
    },
  );

  return { phase, hasBooted, splashError };
}

interface LoaderClock {
  currentTime: CSSNumberish | null;
  effect: { getTiming: () => { duration?: number | string | CSSNumericValue } } | null;
}

export function loaderPhaseDelay(clock: LoaderClock | null | undefined): string | null {
  if (!clock || clock.currentTime === null) return null;
  const elapsed = Number(clock.currentTime);
  const period = Number(clock.effect?.getTiming().duration);
  if (!Number.isFinite(elapsed) || !Number.isFinite(period) || period <= 0) return null;
  return `${-Math.round(elapsed % period)}ms`;
}

interface SplashExitHost {
  document: { hidden: boolean };
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(handle: number): void;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

interface SplashExitSteps {
  start: () => void;
  remove: () => void;
}

export function scheduleSplashExit(host: SplashExitHost, steps: SplashExitSteps): () => void {
  let frame: number | null = null;
  let timer: number | null = null;
  const begin = () => {
    frame = null;
    steps.start();
    timer = host.setTimeout(steps.remove, SPLASH_REMOVE_MS);
  };
  if (host.document.hidden) begin();
  else frame = host.requestAnimationFrame(() => (frame = host.requestAnimationFrame(begin)));
  return () => {
    if (frame !== null) host.cancelAnimationFrame(frame);
    if (timer !== null) host.clearTimeout(timer);
  };
}

export function createSplashController(props: { phase: BootPhase; onExited: () => void }) {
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

  return { anchor, isError, shimmerDelay };
}
