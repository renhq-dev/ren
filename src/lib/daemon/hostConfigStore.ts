import { batch, createSignal, type Accessor } from "solid-js";
import { errorText } from "../errorText";
import type { RenDaemonClient } from "./client";

export type DaemonConfig = Awaited<ReturnType<RenDaemonClient["config"]["get"]>>["config"];
type DaemonConfigPatch = Parameters<RenDaemonClient["config"]["patch"]>[0];

interface HostConfigCapture {
  status: "fulfilled" | "rejected" | "stale";
  config: DaemonConfig | null;
  error: string | null;
  reason: unknown;
  commit: () => void;
}

export interface HostConfigStore {
  config: Accessor<DaemonConfig | null>;
  loaded: Accessor<boolean>;
  error: Accessor<string | null>;
  capture: () => Promise<HostConfigCapture>;
  refresh: () => Promise<DaemonConfig | null>;
  patch: (change: DaemonConfigPatch) => Promise<DaemonConfig>;
  cancelPending: () => void;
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

  const capture = async (): Promise<HostConfigCapture> => {
    const active = inFlight?.seq === seq ? inFlight : null;
    const api = configApiOf(client);
    const request = active ?? {
      seq: ++seq,
      promise: api
        ? api.get().then((res) => res.config)
        : Promise.reject(new Error("Host settings are unavailable.")),
    };
    if (!active) inFlight = request;
    const { seq: mySeq, promise } = request;
    try {
      const next = await promise;
      if (inFlight?.promise === promise) inFlight = null;
      if (mySeq !== seq) {
        return { status: "stale", config: null, error: null, reason: null, commit: () => {} };
      }
      return {
        status: "fulfilled",
        config: next,
        error: null,
        reason: null,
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
      if (mySeq !== seq) {
        return { status: "stale", config: null, error: null, reason: null, commit: () => {} };
      }
      const message = errorText(err);
      return {
        status: "rejected",
        config: null,
        error: message,
        reason: err,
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
    if (res.status === "rejected") throw res.reason;
    return res.config;
  };

  const patch = async (change: DaemonConfigPatch): Promise<DaemonConfig> => {
    const api = configApiOf(client);
    if (!api) throw new Error("Host settings are unavailable.");
    const writeId = ++patchSeq;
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
    seq++;
    inFlight = null;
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
