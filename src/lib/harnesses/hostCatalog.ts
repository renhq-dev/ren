import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import { createCatalogRetry } from "../daemon/catalogRetry";
import type { RenDaemonClient } from "../daemon/daemon";
import { hostHarnessCatalog, primaryHarnessCatalog, type HarnessSnapshotInput } from "./harnesses";
import type { HarnessCatalogEntry } from "./models";

type CatalogClient = Pick<RenDaemonClient, "harnesses">;
type ObservationState =
  | { kind: "subscribing"; epoch: number }
  | { kind: "active"; epoch: number }
  | { kind: "failed" };

const EMPTY_LOADING: readonly string[] = [];
const liveSnapshots = new WeakMap<RenDaemonClient["harnesses"], HarnessSnapshotInput>();

export function getLiveHarnessSnapshot(client: CatalogClient): HarnessSnapshotInput | null {
  return liveSnapshots.get(client.harnesses) ?? null;
}

function createHostCatalog(client: CatalogClient, primary: boolean) {
  const cache = primary ? primaryHarnessCatalog : hostHarnessCatalog(client);
  const [catalog, setCatalog] = createSignal(cache.getCached());
  const [loaded, setLoaded] = createSignal(false);
  const [loading, setLoading] = createSignal<readonly string[]>(EMPTY_LOADING);
  const [ready, setReady] = createSignal<HarnessCatalogEntry[]>([]);
  let active = true;
  let obsSeq = 0;
  let observation: ObservationState = { kind: "subscribing", epoch: ++obsSeq };
  const retry = createCatalogRetry(() => load());
  const applyResult = (
    result: Awaited<ReturnType<typeof cache.load>>,
    startEpoch: number | null,
  ) => {
    if (!result || !active) return;
    const { entries, settled, loading: nextLoading } = result;
    setCatalog(entries);
    setLoading(nextLoading.length > 0 ? nextLoading : EMPTY_LOADING);
    if (!settled) {
      retry.schedule();
      return;
    }
    const rawSnapshot = cache.getRawSnapshot();
    if (
      rawSnapshot &&
      !rawSnapshot.cwd &&
      startEpoch !== null &&
      observation.kind === "active" &&
      observation.epoch === startEpoch
    ) {
      liveSnapshots.set(client.harnesses, rawSnapshot);
    }
    retry.reset();
    setLoaded(true);
    if (primary)
      setReady((known) =>
        entries.filter(
          ({ harnessId }) =>
            !nextLoading.includes(harnessId) ||
            known.some((entry) => entry.harnessId === harnessId),
        ),
      );
  };
  const load = (force = false) => {
    if (!active) return;
    const startEpoch =
      observation.kind === "subscribing" || observation.kind === "active"
        ? observation.epoch
        : null;
    void cache
      .load(client, () => active, force ? { force: true } : undefined)
      .then((result) => applyResult(result, startEpoch));
  };
  const refresh = (force = false) => {
    retry.reset();
    load(force);
  };
  const applyPush = (snap?: Parameters<typeof cache.applySnapshot>[0]) => {
    if (!active) return;
    if (snap?.cwd) return;
    if (snap && Array.isArray(snap.entries)) {
      if (observation.kind === "subscribing") {
        observation = { kind: "active", epoch: observation.epoch };
      }
      const pushEpoch = observation.kind === "active" ? observation.epoch : null;
      retry.reset();
      applyResult(cache.applySnapshot(snap), pushEpoch);
      return;
    }
    refresh(true);
  };
  const establish = () => {
    if (!active) return;
    if (observation.kind === "subscribing") {
      observation = { kind: "active", epoch: observation.epoch };
    } else {
      observation = { kind: "active", epoch: ++obsSeq };
      liveSnapshots.delete(client.harnesses);
    }
  };
  const fail = () => {
    if (!active) return;
    observation = { kind: "failed" };
    liveSnapshots.delete(client.harnesses);
  };
  const restore = () => {
    if (!active) return;
    liveSnapshots.delete(client.harnesses);
    if (observation.kind === "active") {
      observation = { kind: "active", epoch: ++obsSeq };
    }
    refresh(true);
  };
  const unsubscribe = client.harnesses.subscribe(applyPush, {
    onRestored: restore,
    onFailed: fail,
    onEstablished: establish,
  });
  refresh();
  const close = () => {
    active = false;
    observation = { kind: "failed" };
    liveSnapshots.delete(client.harnesses);
    retry.reset();
    unsubscribe();
  };
  const isLive = () => observation.kind === "active" && liveSnapshots.has(client.harnesses);
  return { catalog, loaded, loading, ready, refresh, close, retry, isLive };
}

export function createCatalogLease(client: CatalogClient) {
  let live: ReturnType<typeof createHostCatalog> | null = null;
  let consumers = 0;
  return () => {
    consumers++;
    if (!live) live = createHostCatalog(client, false);
    else if (live.retry.waiting()) live.refresh();
    onCleanup(() => {
      if (--consumers) return;
      live?.close();
      live = null;
    });
    return live;
  };
}

export interface HostCatalog {
  catalog: Accessor<readonly HarnessCatalogEntry[]>;
  loaded: Accessor<boolean>;
  loading: Accessor<readonly string[]>;
  ready: Accessor<readonly HarnessCatalogEntry[]>;
  refresh: () => void;
  isLive?: () => boolean;
}

export function createPrimaryCatalog(getClient: Accessor<CatalogClient | null>): HostCatalog {
  const current = createMemo(() => {
    const client = getClient();
    if (!client) return null;
    const sync = createHostCatalog(client, true);
    onCleanup(sync.close);
    return sync;
  });
  const catalog = createMemo<HarnessCatalogEntry[]>(
    (previous = primaryHarnessCatalog.getCached()) => current()?.catalog() ?? previous,
  );
  return {
    catalog,
    loaded: () => current()?.loaded() ?? false,
    loading: () => current()?.loading() ?? EMPTY_LOADING,
    ready: () => current()?.ready() ?? [],
    refresh: () => current()?.refresh(),
    isLive: () => current()?.isLive() ?? false,
  };
}
