import type { DaemonConnState } from "./daemon/daemon";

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
