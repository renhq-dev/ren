import { createEffect, createMemo, createSignal } from "solid-js";
import { resolveBootPhase, SLOW_BOOT_MS, type BootPhase } from "../boot";
import type { DaemonStore } from "./daemon";
import { createReachProbe, describeUnreachable } from "./reachability";

interface AppBootOptions {
  daemon: Pick<
    DaemonStore,
    "connState" | "initialLoaded" | "selectedId" | "threads" | "error" | "clientEpoch"
  >;
  sidebarSettled: () => boolean;
  readyTimelineThreadId: () => string | null;
  inDraft: () => boolean;
  splashMounted: () => boolean;
}

export function createAppBoot(options: AppBootOptions) {
  const { daemon } = options;
  const [slowBootElapsed, setSlowBootElapsed] = createSignal(() => {
    daemon.clientEpoch();
    return false;
  });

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

  return { phase, hasBooted, splashError };
}
