import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { ServerMode } from "../platform/devServer";
import { callEdgeRoute, type EdgeFetcher } from "../platform/edgeClient";
import { parseDaemonInfo } from "../platform/edgeContract";

export const REACH_PROBE_MS = 5000;
const DEV_START_COMMAND = "pnpm run up";
const PROD_START_COMMAND = "ren restart";
const APP_DAEMON_PORT = "6767";

export type Unreachable = { kind: "server" } | { kind: "daemon"; address: string };

export async function probeUnreachable(fetcher?: EdgeFetcher): Promise<Unreachable> {
  const res = await callEdgeRoute("daemon", {
    cache: "no-store",
    fetcher,
    parse: parseDaemonInfo,
  });
  return res.ok ? { kind: "daemon", address: res.data.address } : { kind: "server" };
}

export async function probeServerMode(fetcher?: EdgeFetcher): Promise<ServerMode | null> {
  const res = await callEdgeRoute("daemon", {
    cache: "no-store",
    fetcher,
    parse: parseDaemonInfo,
  });
  return res.ok ? (res.data.serverMode ?? null) : null;
}

let serverModeRequest: Promise<ServerMode | null> | null = null;
let knownServerMode: ServerMode | null = null;

export function loadServerMode(
  probe: () => Promise<ServerMode | null> = probeServerMode,
): Promise<ServerMode | null> {
  serverModeRequest ??= probe()
    .then((mode) => {
      if (mode) knownServerMode = mode;
      return mode;
    })
    .finally(() => {
      serverModeRequest = null;
    });
  return serverModeRequest;
}

export function createServerMode(
  connected: Accessor<boolean>,
  load: () => Promise<ServerMode | null> = loadServerMode,
): Accessor<ServerMode | null> {
  const [mode, setMode] = createSignal(knownServerMode);
  const refresh = () => {
    void load().then((next) => {
      if (next) setMode(next);
    });
  };
  refresh();
  createEffect(
    on(
      connected,
      (isConnected) => {
        if (isConnected) refresh();
      },
      { defer: true },
    ),
  );
  return mode;
}

export interface UnreachableCopy {
  title: string;
  command: string | null;
  hint: string | null;
}

export function describeUnreachable(
  unreachable: Unreachable | null,
  dev: boolean,
  translator: Translator = i18n(),
): UnreachableCopy {
  if (unreachable?.kind === "daemon") {
    const ownDaemon = unreachable.address.split(":").pop() !== APP_DAEMON_PORT;
    const command = ownDaemon ? (dev ? DEV_START_COMMAND : PROD_START_COMMAND) : null;
    return {
      title: translator.t("locations.reachability.unreachableAt", { address: unreachable.address }),
      command,
      hint: command
        ? translator.t("locations.reachability.startHint")
        : translator.t("locations.reachability.daemonHint"),
    };
  }
  return { title: translator.t("locations.reachability.unreachable"), command: null, hint: null };
}

export function createReachProbe(
  active: Accessor<boolean>,
  probe: () => Promise<Unreachable> = () => probeUnreachable(),
): Accessor<Unreachable | null> {
  const [result, setResult] = createSignal<Unreachable | null>(null);
  createEffect(() => {
    if (!active()) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      void probe().then((next) => {
        if (!live) return;
        setResult(next);
        timer = setTimeout(run, REACH_PROBE_MS);
      });
    };
    run();
    onCleanup(() => {
      live = false;
      clearTimeout(timer);
    });
  });
  return result;
}
