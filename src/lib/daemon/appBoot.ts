import { createEffect, createMemo, createSignal } from "solid-js";
import {
  isCoreBootReady,
  resolveBootPhase,
  SLOW_BOOT_MS,
  STAGE_BOOT_TIMEOUT_MS,
  type BootPhase,
} from "../boot";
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
  const stageSettled = createMemo(() =>
    options.stageSettled ? options.stageSettled() || stageTimedOut() : true,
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
