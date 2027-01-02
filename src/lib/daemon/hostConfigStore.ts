import { createEffect, createMemo, createRoot, createSignal, untrack } from "solid-js";
import type { RenApi } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { errorText } from "../errorText";
import { i18n } from "../i18n/runtime";
import { isRecord, asRecord } from "@ren/protocol/ren/records";
import type { RenDaemonClient } from "./client";
import type { DaemonStore } from "./daemon";
import { subscribeRenewedEvent, waitForEventFlush } from "./clientSubscriptions";

export type DaemonConfig = Awaited<ReturnType<RenDaemonClient["config"]["get"]>>["config"];
type DaemonConfigPatch = Parameters<RenDaemonClient["config"]["patch"]>[0];

type HostConfigCapture = {
  isCurrent: () => boolean;
  commit: () => void;
} & (
  | { status: "fulfilled"; config: DaemonConfig }
  | { status: "rejected"; error: string; reason: unknown }
  | { status: "stale" }
);

export type HostConfigStore = ReturnType<typeof createHostConfigStore>;

type ConfigClientLike = { config?: RenDaemonClient["config"] };

function isDaemonConfig(value: unknown): value is DaemonConfig {
  return isRecord(value);
}

type ObservationState =
  | { kind: "idle" }
  | { kind: "subscribing"; epoch: number }
  | { kind: "active"; epoch: number }
  | { kind: "failed" };

export function createHostConfigStore(client: ConfigClientLike) {
  const [config, setConfig] = createSignal<DaemonConfig | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const loaded = () => config() !== null;
  const listeners = new Set<(next: DaemonConfig | null) => void>();

  let seq = 0;
  let obsSeq = 0;
  let patchSeq = 0;
  let committedPatchSeq = 0;
  let inFlight: { seq: number; startEpoch: number | null; promise: Promise<DaemonConfig> } | null =
    null;
  let observedApi: Pick<RenApi, "observeEvents"> | null = null;
  let observedDaemon: Pick<DaemonClient, "subscribeConnectionStatus" | "isConnected"> | null = null;
  let observation: ObservationState = { kind: "idle" };
  let live = false;

  const isLiveCommit = (startEpoch: number | null) =>
    startEpoch !== null &&
    observation.kind === "active" &&
    observation.epoch === startEpoch &&
    (observedDaemon?.isConnected ?? false);

  const notify = (next: DaemonConfig | null) => {
    for (const listener of listeners) listener(next);
  };

  const commitConfig = (next: DaemonConfig, nextLive: boolean) => {
    live = nextLive;
    setConfig(next);
    setError(null);
    notify(next);
  };

  const staleCapture = (): HostConfigCapture => ({
    status: "stale",
    isCurrent: () => false,
    commit: () => {},
  });

  const capture = async (options?: { reuseLoaded?: boolean }): Promise<HostConfigCapture> => {
    const active = inFlight?.seq === seq ? inFlight : null;
    if (options?.reuseLoaded && !active) {
      const existing = untrack(config);
      if (existing !== null) {
        const reuseSeq = seq;
        return {
          status: "fulfilled",
          config: existing,
          isCurrent: () => reuseSeq === seq,
          commit: () => {},
        };
      }
    }
    const api = client.config;
    const readConfig = async () => {
      if (!api) throw new Error(i18n().t("locations.host.error.settingsUnavailable"));
      const pending = observedApi ? waitForEventFlush(observedApi) : undefined;
      if (pending) await pending;
      return (await api.get()).config;
    };
    const startedEpoch =
      (observation.kind === "subscribing" || observation.kind === "active") &&
      (observedDaemon?.isConnected ?? false)
        ? observation.epoch
        : null;
    const request = active ?? {
      seq: ++seq,
      startEpoch: startedEpoch,
      promise: api
        ? observedApi && waitForEventFlush(observedApi)
          ? readConfig()
          : api.get().then((res) => res.config)
        : Promise.reject(new Error(i18n().t("locations.host.error.settingsUnavailable"))),
    };
    if (!active) inFlight = request;
    const { seq: mySeq, startEpoch, promise } = request;
    try {
      const next = await promise;
      if (inFlight?.promise === promise) inFlight = null;
      if (mySeq !== seq) return staleCapture();
      return {
        status: "fulfilled",
        config: next,
        isCurrent: () => mySeq === seq,
        commit: () => {
          if (mySeq !== seq) return;
          commitConfig(next, isLiveCommit(startEpoch));
        },
      };
    } catch (err) {
      if (inFlight?.promise === promise) inFlight = null;
      if (mySeq !== seq) return staleCapture();
      const message = errorText(err);
      return {
        status: "rejected",
        error: message,
        reason: err,
        isCurrent: () => mySeq === seq,
        commit: () => {
          if (mySeq !== seq) return;
          setError(message);
        },
      };
    }
  };

  const isLive = () =>
    live &&
    observation.kind === "active" &&
    (observedDaemon?.isConnected ?? false) &&
    config() !== null;

  const ensureLoaded = async (): Promise<DaemonConfig | null> => {
    const res = await capture({ reuseLoaded: untrack(isLive) });
    res.commit();
    return res.status === "fulfilled" ? res.config : null;
  };

  const forceRefresh = async (): Promise<DaemonConfig | null> => {
    const res = await capture();
    res.commit();
    if (res.status === "rejected" && res.isCurrent()) throw res.reason;
    return res.status === "fulfilled" ? res.config : null;
  };

  const patch = async (change: DaemonConfigPatch): Promise<DaemonConfig> => {
    const api = client.config;
    if (!api) throw new Error(i18n().t("locations.host.error.settingsUnavailable"));
    const startEpoch =
      observation.kind === "active" && (observedDaemon?.isConnected ?? false)
        ? observation.epoch
        : null;
    const writeId = ++patchSeq;
    seq++;
    inFlight = null;
    const { config: next } = await api.patch(change);
    if (writeId >= committedPatchSeq) {
      committedPatchSeq = writeId;
      seq++;
      inFlight = null;
      commitConfig(next, isLiveCommit(startEpoch));
    }
    return next;
  };

  const applyRemote = (next: DaemonConfig) => {
    seq++;
    inFlight = null;
    commitConfig(next, observation.kind === "active" && (observedDaemon?.isConnected ?? false));
  };

  const observe = (
    daemon: Pick<DaemonClient, "subscribeConnectionStatus" | "isConnected">,
    api: Pick<RenApi, "observeEvents">,
  ) => {
    observedApi = api;
    observedDaemon = daemon;
    observation = { kind: "subscribing", epoch: ++obsSeq };
    live = false;
    const offStatus = daemon.subscribeConnectionStatus(({ status }) => {
      if (status !== "connected") {
        live = false;
        if (observation.kind === "active") {
          observation = { kind: "subscribing", epoch: ++obsSeq };
        }
      }
    });
    const release = subscribeRenewedEvent(
      daemon,
      api,
      "status.daemon_config_changed",
      (msg) => {
        if (msg.type !== "status") return;
        const payload = asRecord(msg.payload);
        if (payload?.status !== "daemon_config_changed") return;
        if (!isDaemonConfig(payload.config)) return;
        if (observation.kind === "subscribing") {
          observation = { kind: "active", epoch: observation.epoch };
        }
        applyRemote(payload.config);
      },
      {
        onEstablished: () => {
          if (observation.kind === "subscribing") {
            observation = { kind: "active", epoch: observation.epoch };
          } else {
            observation = { kind: "active", epoch: ++obsSeq };
            live = false;
          }
        },
        onFailed: () => {
          observation = { kind: "failed" };
          live = false;
        },
        onRestored: () => {
          live = false;
        },
      },
    ).release;
    return () => {
      if (observedApi === api) {
        observedApi = null;
        observedDaemon = null;
        observation = { kind: "idle" };
        live = false;
      }
      offStatus();
      release();
    };
  };

  const subscribe = (listener: (config: DaemonConfig | null) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const cancelPending = () => {
    const hadPending = inFlight !== null;
    live = false;
    seq++;
    inFlight = null;
    return hadPending;
  };

  const clear = () => {
    live = false;
    seq++;
    committedPatchSeq = ++patchSeq;
    inFlight = null;
    setConfig(null);
    setError(null);
    notify(null);
  };

  return {
    config,
    loaded,
    isLive,
    error,
    capture,
    ensureLoaded,
    forceRefresh,
    patch,
    applyRemote,
    observe,
    subscribe,
    cancelPending,
    clear,
  };
}

const stores = new WeakMap<object, HostConfigStore>();

export function getHostConfigStore(client: ConfigClientLike): HostConfigStore {
  const key: object = client.config ?? client;
  const existing = stores.get(key);
  if (existing) return existing;
  const store = createHostConfigStore(client);
  stores.set(key, store);
  return store;
}

const [primaryStore, setPrimaryStore] = createRoot(() =>
  createSignal<HostConfigStore | null>(null),
);

export function primaryHostConfigStore(): HostConfigStore | null {
  return primaryStore();
}

export function primaryHostConfig(): DaemonConfig | null {
  return primaryStore()?.config() ?? null;
}

export function setPrimaryHostConfigStore(store: HostConfigStore | null): void {
  setPrimaryStore(store);
}

export function createConnectionConfigSync(options: {
  daemon: {
    connState: DaemonStore["connState"];
    getClientForHost: (hostId: null) => ConfigClientLike | null;
  };
  reloadInstructions?: () => Promise<void>;
}): void {
  const { daemon, reloadInstructions } = options;
  const target = createMemo(
    () => ({
      client: daemon.getClientForHost(null),
      connState: daemon.connState(),
    }),
    { equals: (a, b) => a.client === b.client && a.connState === b.connState },
  );
  createEffect(target, ({ client, connState }) => {
    if (client && connState === "reconnecting") {
      const store = getHostConfigStore(client);
      store.cancelPending();
      if (untrack(primaryHostConfigStore) !== store) setPrimaryHostConfigStore(store);
      return undefined;
    }
    if (!client || connState !== "connected") {
      untrack(primaryHostConfigStore)?.clear();
      setPrimaryHostConfigStore(null);
      return undefined;
    }
    const store = getHostConfigStore(client);
    setPrimaryHostConfigStore(store);
    if (reloadInstructions) void untrack(reloadInstructions);
    void store.ensureLoaded();
    return () => {
      store.cancelPending();
    };
  });
}
