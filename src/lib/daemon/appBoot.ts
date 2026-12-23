import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { resolveBootPhase, SLOW_BOOT_MS } from "../boot";
import type { createDaemonStore } from "./daemon";
import { createReachProbe, describeUnreachable } from "./reachability";

interface AppBootOptions {
  daemon: Pick<
    ReturnType<typeof createDaemonStore>,
    "connState" | "initialLoaded" | "selectedId" | "threads" | "error" | "clientEpoch"
  >;
  hasBooted: () => boolean;
  sidebarSettled: () => boolean;
  readyTimelineThreadId: () => string | null;
  inDraft: () => boolean;
  splashMounted: () => boolean;
  onReady: () => void;
}

export function createAppBoot(options: AppBootOptions) {
  const { daemon, hasBooted } = options;
  const [slowBootElapsed, setSlowBootElapsed] = createSignal(false);

  const phase = createMemo(() =>
    resolveBootPhase({
      connState: daemon.connState(),
      initialLoaded: daemon.initialLoaded(),
      sidebarSettled: options.sidebarSettled(),
      selectedThreadId: daemon.selectedId(),
      readyTimelineThreadId: options.readyTimelineThreadId(),
      inDraft: options.inDraft(),
      threadCount: daemon.threads().length,
      hasBooted: hasBooted(),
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

  createEffect(() => {
    if (!hasBooted() && phase() === "ready") options.onReady();
  });

  createEffect(() => {
    void daemon.clientEpoch();
    if (hasBooted()) {
      setSlowBootElapsed(false);
      return;
    }
    setSlowBootElapsed(false);
    const timer = setTimeout(() => setSlowBootElapsed(true), SLOW_BOOT_MS);
    onCleanup(() => clearTimeout(timer));
  });

  return { phase, splashError };
}
