import { batch, createSignal, type Accessor } from "solid-js";
import { errorText } from "../errorText";
import { i18n } from "../i18n/runtime";
import type { RenDaemonClient } from "./client";

export type DaemonConfig = Awaited<ReturnType<RenDaemonClient["config"]["get"]>>["config"];
type DaemonConfigPatch = Parameters<RenDaemonClient["config"]["patch"]>[0];

interface HostConfigCapture {
  status: "fulfilled" | "rejected" | "stale";
  config: DaemonConfig | null;
  error: string | null;
  reason: unknown;
  isCurrent: () => boolean;
  commit: () => void;
}

export interface HostConfigStore {
  config: Accessor<DaemonConfig | null>;
  loaded: Accessor<boolean>;
  error: Accessor<string | null>;
  capture: (options?: { reuseLoaded?: boolean }) => Promise<HostConfigCapture>;
  refresh: () => Promise<DaemonConfig | null>;
  patch: (change: DaemonConfigPatch) => Promise<DaemonConfig>;
  cancelPending: () => boolean;
  clear: () => void;
}

const configApiOf = (client: { config?: RenDaemonClient["config"] }) => client.config;

export function createHostConfigStore(client: RenDaemonClient): HostConfigStore {
  const [config, setConfig] = createSignal<DaemonConfig | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const loaded = () => config() !== null;

  let seq = 0;
  let patchSeq = 0;
  let committedPatchSeq = 0;
  let inFlight: { seq: number; promise: Promise<DaemonConfig> } | null = null;

  const staleCapture = (): HostConfigCapture => ({
    status: "stale",
    config: null,
    error: null,
    reason: null,
    isCurrent: () => false,
    commit: () => {},
  });

  const capture = async (options?: { reuseLoaded?: boolean }): Promise<HostConfigCapture> => {
    const active = inFlight?.seq === seq ? inFlight : null;
    if (options?.reuseLoaded && !active) {
      const existing = config();
      if (existing !== null) {
        const reuseSeq = seq;
        return {
          status: "fulfilled",
          config: existing,
          error: null,
          reason: null,
          isCurrent: () => reuseSeq === seq,
          commit: () => {},
        };
      }
    }
    const api = configApiOf(client);
    const request = active ?? {
      seq: ++seq,
      promise: api
        ? api.get().then((res) => res.config)
        : Promise.reject(new Error(i18n().t("locations.host.error.settingsUnavailable"))),
    };
    if (!active) inFlight = request;
    const { seq: mySeq, promise } = request;
    try {
      const next = await promise;
      if (inFlight?.promise === promise) inFlight = null;
      if (mySeq !== seq) return staleCapture();
      return {
        status: "fulfilled",
        config: next,
        error: null,
        reason: null,
        isCurrent: () => mySeq === seq,
        commit: () => {
          if (mySeq !== seq) return;
          batch(() => {
            setConfig(next);
            setError(null);
          });
        },
      };
    } catch (err) {
      if (inFlight?.promise === promise) inFlight = null;
      if (mySeq !== seq) return staleCapture();
      const message = errorText(err);
      return {
        status: "rejected",
        config: null,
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

  const refresh = async (): Promise<DaemonConfig | null> => {
    const res = await capture();
    res.commit();
    if (res.status === "rejected" && res.isCurrent()) throw res.reason;
    return res.config;
  };

  const patch = async (change: DaemonConfigPatch): Promise<DaemonConfig> => {
    const api = configApiOf(client);
    if (!api) throw new Error(i18n().t("locations.host.error.settingsUnavailable"));
    const writeId = ++patchSeq;
    seq++;
    inFlight = null;
    const { config: next } = await api.patch(change);
    if (writeId >= committedPatchSeq) {
      committedPatchSeq = writeId;
      seq++;
      inFlight = null;
      batch(() => {
        setConfig(next);
        setError(null);
      });
    }
    return next;
  };

  const cancelPending = () => {
    const hadPending = inFlight !== null;
    seq++;
    inFlight = null;
    return hadPending;
  };

  const clear = () => {
    seq++;
    committedPatchSeq = ++patchSeq;
    inFlight = null;
    batch(() => {
      setConfig(null);
      setError(null);
    });
  };

  return {
    config,
    loaded,
    error,
    capture,
    refresh,
    patch,
    cancelPending,
    clear,
  };
}

const stores = new WeakMap<object, HostConfigStore>();

export function peekHostConfigStore(client: RenDaemonClient): HostConfigStore | null {
  const key: object = configApiOf(client) ?? client;
  return stores.get(key) ?? null;
}

export function getHostConfigStore(client: RenDaemonClient): HostConfigStore {
  const key: object = configApiOf(client) ?? client;
  const existing = stores.get(key);
  if (existing) return existing;
  const store = createHostConfigStore(client);
  stores.set(key, store);
  return store;
}

const [primaryStore, setPrimaryStore] = createSignal<HostConfigStore | null>(null);

export function primaryHostConfigStore(): HostConfigStore | null {
  return primaryStore();
}

export function primaryHostConfig(): DaemonConfig | null {
  return primaryStore()?.config() ?? null;
}

export function setPrimaryHostConfigStore(store: HostConfigStore | null): void {
  setPrimaryStore(store);
}
