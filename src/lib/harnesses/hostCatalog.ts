import { createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import { createCatalogRetry } from "../daemon/catalogRetry";
import type { RenDaemonClient } from "../daemon/daemon";
import { hostHarnessCatalog, primaryHarnessCatalog, type HarnessSnapshotInput } from "./harnesses";
import type { HarnessCatalogEntry } from "./models";

type CatalogClient = Pick<RenDaemonClient, "harnesses">;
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
  const retry = createCatalogRetry(() => load());
  const applyResult = (result: Awaited<ReturnType<typeof cache.load>>) => {
    if (!result || !active) return;
    const { entries, settled, loading: nextLoading } = result;
    setCatalog(entries);
    setLoading(nextLoading.length > 0 ? nextLoading : EMPTY_LOADING);
    if (!settled) {
      retry.schedule();
      return;
    }
    const rawSnapshot = cache.getRawSnapshot();
    if (rawSnapshot && !rawSnapshot.cwd) {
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
  const load = () => {
    if (!active) return;
    void cache.load(client, () => active).then(applyResult);
  };
  const refresh = () => {
    retry.reset();
    load();
  };
  const applyPush = (snap?: Parameters<typeof cache.applySnapshot>[0]) => {
    if (!active) return;
    if (snap?.cwd) return;
    if (snap && Array.isArray(snap.entries)) {
      retry.reset();
      applyResult(cache.applySnapshot(snap));
      return;
    }
    refresh();
  };
  const restore = () => {
    liveSnapshots.delete(client.harnesses);
    refresh();
  };
  const unsubscribe = client.harnesses.subscribe(applyPush, { onRestored: restore });
  refresh();
  const close = () => {
    active = false;
    liveSnapshots.delete(client.harnesses);
    retry.reset();
    unsubscribe();
  };
  return { catalog, loaded, loading, ready, refresh, close, retry };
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
  };
}
