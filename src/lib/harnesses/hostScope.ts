import { createCatalogRetry } from "../daemon/catalogRetry";
import { relativeHost, type HostId, type HostInfo } from "../daemon/hostRef";
import { createMemo, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import type { HostSummary } from "@ren/client";
import { registeredAlternateAccounts } from "./accountRegistry";
import { hostHarnessCatalog } from "./harnesses";
import type { AlternateAccount } from "../daemon/hostRouting";
import {
  describeHostStatus,
  formatOfflineHostNotice,
  isPeerConnecting,
  retryDeadline,
} from "../daemon/hostsAdmin";
import type { HarnessCatalogEntry } from "./models";
import { createInterval } from "../platform/clock";
import {
  createDelayedPending,
  PEER_RECONNECT_NOTICE_DELAY_MS,
  RECONNECT_NOTICE_DELAY_MS,
} from "../pending";
import type {
  DaemonStore,
  HostSettingsContext,
  RenDaemonClient,
  RoutedRenDaemonClient,
} from "../daemon/daemon";
import type { Profile } from "../daemon/profileRecords";

export type HostScopeDaemon = Pick<
  DaemonStore,
  "connState" | "epochForHost" | "getHostContext" | "hostPool"
>;

type RetryingPeer = Pick<HostSummary, "enabled" | "status" | "nextRetryAt">;

export type OfflineHostPresentation =
  | { kind: "connecting"; message: string }
  | { kind: "retrying"; message: string }
  | { kind: "offline"; message: string };

const isAwaitingRetry = (peer: RetryingPeer | null, nowMs: number) =>
  (retryDeadline(peer) ?? 0) > nowMs;

function describeOfflineHost(
  hostLabel: string,
  peer: RetryingPeer | null,
  nowMs: number,
  countdown = true,
): OfflineHostPresentation {
  const message = formatOfflineHostNotice(hostLabel, peer, nowMs, countdown);
  if (isPeerConnecting(peer)) return { kind: "connecting", message };
  return { kind: isAwaitingRetry(peer, nowMs) ? "retrying" : "offline", message };
}

export function createOfflineRetryClock(peer: Accessor<RetryingPeer | null>): Accessor<number> {
  const [nowMs, setNowMs] = createSignal(Date.now());
  const needsTick = createMemo(() => isAwaitingRetry(peer(), nowMs()));
  createInterval(() => setNowMs(Date.now()), 1000, { when: needsTick, immediate: true });
  return nowMs;
}

export function createHostStatus(host: Accessor<HostInfo | null>) {
  const now = createOfflineRetryClock(host);
  return createMemo(() => {
    const info = host();
    return info ? describeHostStatus(info, now()) : undefined;
  });
}

export function createOfflineHost(
  daemon: Pick<HostScopeDaemon, "hostPool" | "connState">,
  hostId: Accessor<HostId | null>,
) {
  const pool = daemon.hostPool;
  const unavailable = createMemo(() => {
    const id = relativeHost(hostId(), pool.primaryHost()?.serverId);
    if (!id || daemon.connState() !== "connected") return null;
    const { host, route } = pool.peerSnapshot(id);
    return route ? null : { id, host };
  });
  const offlineHostId = createMemo(() => unavailable()?.id ?? null);
  const offlinePeer = createMemo(() => unavailable()?.host ?? null);
  const offlineNowMs = createOfflineRetryClock(offlinePeer);
  const describeOffline = (countdown: boolean) => {
    const id = offlineHostId();
    if (!id) return null;
    return describeOfflineHost(pool.hostLabelFor(id), offlinePeer(), offlineNowMs(), countdown);
  };
  const presentation = createMemo(() => describeOffline(true));
  return { offlineHostId, offlinePeer, presentation, describeOffline };
}

type ScopeClient = RenDaemonClient | RoutedRenDaemonClient;

interface HostScopeOptions {
  daemon: HostScopeDaemon;
  hostId: Accessor<HostId | null>;
  primaryCatalog: Accessor<readonly HarnessCatalogEntry[]>;
  enabled?: Accessor<boolean>;
}

export interface HostScope<T extends ScopeClient = RenDaemonClient> {
  hostId: Accessor<HostId | null>;
  client: Accessor<T | null>;
  connected: Accessor<boolean>;
  epoch: Accessor<number>;
  context: Accessor<HostSettingsContext>;
  catalog: Accessor<readonly HarnessCatalogEntry[]>;
  remoteCatalog: Accessor<readonly HarnessCatalogEntry[]>;
  remoteCatalogLoaded: Accessor<boolean>;
  alternateAccounts: Accessor<AlternateAccount[]>;
  profiles: Accessor<Profile[]>;
  hostLabel: Accessor<string | null>;
  offlineNotice: Accessor<string | null>;
  offlinePlaceholder: Accessor<string | null>;
  offlineBusy: Accessor<boolean>;
  offlineConnecting: Accessor<boolean>;
}

function createRemoteCatalog(client: ScopeClient) {
  const cache = hostHarnessCatalog(client);
  const [entries, setEntries] = createSignal<readonly HarnessCatalogEntry[]>(cache.getCached());
  const [loaded, setLoaded] = createSignal(false);
  let consumers = 0;
  const isCurrent = () => consumers > 0;
  const retry = createCatalogRetry(() => load());
  const load = () => {
    if (!isCurrent()) return;
    void cache.load(client, isCurrent).then((result) => {
      if (!result || !isCurrent()) return;
      setEntries(result.entries);
      if (result.settled) {
        retry.reset();
        setLoaded(true);
      } else retry.schedule();
    });
  };
  const sync = () => {
    retry.reset();
    load();
  };
  const unsubscribe = client.providers.subscribe(sync, { onRestored: sync });
  const retain = () => {
    if (++consumers === 1 || retry.waiting()) sync();
    onCleanup(() => {
      if (--consumers === 0) {
        retry.reset();
        remoteCatalogs.delete(client.providers);
        unsubscribe();
      }
    });
  };
  return { entries, loaded, retain };
}

const remoteCatalogs = new WeakMap<
  RenDaemonClient["providers"],
  ReturnType<typeof createRemoteCatalog>
>();

function observeRemoteCatalog(client: ScopeClient) {
  let catalog = remoteCatalogs.get(client.providers);
  if (!catalog) {
    catalog = createRemoteCatalog(client);
    remoteCatalogs.set(client.providers, catalog);
  }
  catalog.retain();
  return catalog;
}

export function createHostScope<T extends ScopeClient>(
  options: HostScopeOptions & { client: Accessor<T | null> },
): HostScope<T>;
export function createHostScope(options: HostScopeOptions & { client?: never }): HostScope;
export function createHostScope(
  options: HostScopeOptions & { client?: Accessor<ScopeClient | null> },
): HostScope<ScopeClient> {
  const { daemon, hostId } = options;
  const pool = daemon.hostPool;
  const context = createMemo(() => daemon.getHostContext(hostId()));
  const contextClient = createMemo(() => context().client);
  const client = options.client ?? contextClient;
  const connected = createMemo(() => context().connected);
  const epoch = createMemo(() => daemon.epochForHost(hostId()));
  const alternateAccounts = createMemo(() => {
    const host = context();
    if (!host.isPrimary || host.alternateAccounts.length) return host.alternateAccounts;
    return registeredAlternateAccounts().map((account) => ({
      ...account,
      enabled: account.enabled !== false,
      configDir: null,
    }));
  });
  const profiles = createMemo(() => context().profiles.list());

  const remoteHost = createMemo(() => ((options.enabled?.() ?? true) ? hostId() : null));
  const remoteClient = createMemo(() => (remoteHost() ? client() : null));
  const remote = createMemo(() => {
    const reachable = remoteClient();
    return reachable ? untrack(() => observeRemoteCatalog(reachable)) : null;
  });
  const snapshot = createMemo<{
    id: HostId;
    entries: readonly HarnessCatalogEntry[];
    loaded: boolean;
  } | null>((prev) => {
    const id = remoteHost();
    if (!id) return null;
    const live = remote();
    const previous = prev?.id === id ? prev : null;
    if (!live) return previous;
    const entries = live.entries();
    const loaded = live.loaded();
    return { id, entries: loaded || entries.length ? entries : (previous?.entries ?? []), loaded };
  });
  const remoteCatalog = createMemo(() => snapshot()?.entries ?? []);
  const remoteCatalogLoaded = () => snapshot()?.loaded ?? false;
  const catalog = createMemo(() => (hostId() ? remoteCatalog() : options.primaryCatalog()));

  const hostLabel = createMemo(() => {
    const id = hostId();
    return id && pool.multiHostActive() ? pool.hostLabelFor(id) : null;
  });
  const { offlineHostId, offlinePeer, presentation, describeOffline } = createOfflineHost(
    daemon,
    hostId,
  );
  const reconnectHost = createMemo<HostId | null>((prev) => {
    const id = hostId();
    if (connected() || daemon.connState() === "reconnecting") return id;
    return id === prev && presentation()?.kind === "connecting" ? id : null;
  });
  const connectingHost = createMemo(() =>
    presentation()?.kind === "connecting" ? offlineHostId() : null,
  );
  const showConnecting = createMemo(() => {
    const id = connectingHost();
    if (!id) return null;
    const routing = createMemo(() => offlinePeer()?.status === "online");
    const showRoute = createDelayedPending(routing, PEER_RECONNECT_NOTICE_DELAY_MS);
    const showLink = createDelayedPending(() => !routing(), RECONNECT_NOTICE_DELAY_MS);
    return createMemo(
      (shown = false) => shown || (routing() ? showRoute() : reconnectHost() !== id || showLink()),
    );
  });
  const offline = createMemo(() => (showConnecting()?.() === false ? null : presentation()));
  const offlineNotice = createMemo(() => offline()?.message ?? null);
  const offlinePlaceholder = createMemo(() =>
    offline() ? (describeOffline(false)?.message ?? null) : null,
  );
  const offlineConnecting = createMemo(() => offline()?.kind === "connecting");
  const offlineBusy = createMemo(() => {
    const state = offline();
    return state !== null && state.kind !== "offline";
  });

  return {
    hostId,
    client,
    connected,
    epoch,
    context,
    catalog,
    remoteCatalog,
    remoteCatalogLoaded,
    alternateAccounts,
    profiles,
    hostLabel,
    offlineNotice,
    offlinePlaceholder,
    offlineBusy,
    offlineConnecting,
  };
}
