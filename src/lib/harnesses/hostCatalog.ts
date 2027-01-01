import { createMemo, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import { createCatalogRetry } from "../daemon/catalogRetry";
import type { RenDaemonClient } from "../daemon/daemon";
import { hostHarnessCatalog, primaryHarnessCatalog } from "./harnesses";
import type { HarnessCatalogEntry } from "./models";

type CatalogClient = Pick<RenDaemonClient, "harnesses">;

function createHostCatalog(client: CatalogClient, primary: boolean) {
  const cache = primary ? primaryHarnessCatalog : hostHarnessCatalog(client);
  const [catalog, setCatalog] = createSignal(cache.getCached());
  const [loaded, setLoaded] = createSignal(false);
  const [ready, setReady] = createSignal<HarnessCatalogEntry[]>([]);
  let active = true;
  let waiting = false;
  const retry = createCatalogRetry(() => load());
  const load = () => {
    if (!active) return;
    void cache
      .load(client, () => active)
      .then((result) => {
        if (!result || !active) return;
        const { entries, settled, loading } = result;
        setCatalog(entries);
        if (!settled) {
          if (!primary) retry.schedule();
          return;
        }
        retry.reset();
        setLoaded(true);
        if (primary)
          setReady((known) =>
            entries.filter(
              ({ harnessId }) =>
                !loading.includes(harnessId) ||
                known.some((entry) => entry.harnessId === harnessId),
            ),
          );
      });
  };
  const refresh = () => {
    retry.reset();
    load();
  };
  const restore = () => {
    refresh();
    if (!primary || waiting || untrack(loaded)) return;
    waiting = true;
    void client.harnesses
      .waitForReady()
      .then(refresh)
      .catch(() => {})
      .finally(() => {
        waiting = false;
      });
  };
  const unsubscribe = client.harnesses.subscribe(refresh, { onRestored: restore });
  restore();
  const close = () => {
    active = false;
    retry.reset();
    unsubscribe();
  };
  return { catalog, loaded, ready, refresh, close, retry };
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
    ready: () => current()?.ready() ?? [],
    refresh: () => current()?.refresh(),
  };
}
