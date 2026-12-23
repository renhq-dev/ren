import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { SERVER_MODES, type ServerMode } from "../platform/devServer";

export const DAEMON_ADDRESS_URL = "/api/daemon";
export const LOCAL_RESTART_URL = "/api/restart";
export const REACH_PROBE_MS = 5000;
const DEV_START_COMMAND = "pnpm run up";
const PROD_START_COMMAND = "ren restart";
const APP_DAEMON_PORT = "6767";

export type Unreachable = { kind: "server" } | { kind: "daemon"; address: string };

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export async function probeUnreachable(
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<Unreachable> {
  try {
    const res = await fetcher(DAEMON_ADDRESS_URL, { cache: "no-store" });
    const body: unknown = res.ok ? await res.json() : null;
    const address = (body as { address?: unknown } | null)?.address;
    if (typeof address === "string" && address.trim())
      return { kind: "daemon", address: address.trim() };
  } catch {
    return { kind: "server" };
  }
  return { kind: "server" };
}

export async function probeServerMode(
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<ServerMode | null> {
  try {
    const res = await fetcher(DAEMON_ADDRESS_URL, { cache: "no-store" });
    const body: unknown = res.ok ? await res.json() : null;
    const mode = (body as { serverMode?: unknown } | null)?.serverMode;
    return SERVER_MODES.find((known) => known === mode) ?? null;
  } catch {
    return null;
  }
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

const DAEMON_HINT = "Start ren on this host and try again.";
const START_HINT = "Check that ren is running on this host, then retry.";

export interface UnreachableCopy {
  title: string;
  command: string | null;
  hint: string | null;
}

export function describeUnreachable(
  unreachable: Unreachable | null,
  dev: boolean,
): UnreachableCopy {
  if (unreachable?.kind === "daemon") {
    const ownDaemon = unreachable.address.split(":").pop() !== APP_DAEMON_PORT;
    const command = ownDaemon ? (dev ? DEV_START_COMMAND : PROD_START_COMMAND) : null;
    return {
      title: `Couldn't reach ren at ${unreachable.address}`,
      command,
      hint: command ? START_HINT : DAEMON_HINT,
    };
  }
  return { title: "Couldn't reach ren", command: null, hint: null };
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
