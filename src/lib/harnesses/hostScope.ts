import { createCatalogLease, type HostCatalog } from "./hostCatalog";
import { effectiveMultiHost, type HostId, type HostInfo } from "../daemon/hostRef";
import { createMemo, createSignal, untrack, type Accessor } from "solid-js";
import type { HostSummary } from "../daemon/domain";
import { registeredAlternateAccounts } from "./accountRegistry";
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

type OfflineHostPresentation =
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

function createOfflineHost(daemon: HostScopeDaemon, id: HostId | null) {
  const pool = daemon.hostPool;
  const unavailable = createMemo(() => {
    if (!id || daemon.connState() !== "connected") return null;
    const { host, route } = pool.peerSnapshot(id);
    return route ? null : { host };
  });
  const offlinePeer = createMemo(() => unavailable()?.host ?? null);
  const now = createOfflineRetryClock(offlinePeer);
  const describeOffline = (countdown: boolean) =>
    id && unavailable()
      ? describeOfflineHost(pool.hostLabelFor(id), offlinePeer(), now(), countdown)
      : null;
  const offlinePresentation = createMemo(() => describeOffline(true));
  return { offlinePeer, offlinePresentation, describeOffline };
}

type ScopeClient = RenDaemonClient | RoutedRenDaemonClient;

export interface HostScope<T extends ScopeClient = RenDaemonClient> {
  hostId: Accessor<HostId | null>;
  client: Accessor<T | null>;
  connected: Accessor<boolean>;
  epoch: Accessor<number>;
  context: Accessor<HostSettingsContext>;
  catalog: Accessor<readonly HarnessCatalogEntry[]>;
  catalogLoaded: Accessor<boolean>;
  catalogLoading: Accessor<readonly string[]>;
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

export function createHostState(daemon: HostScopeDaemon, id: HostId | null, primary: HostCatalog) {
  const pool = daemon.hostPool;
  const session = createMemo(() => daemon.getHostContext(id));
  const client = createMemo(() => session().client);
  const connected = createMemo(() => session().connected);
  const epoch = createMemo(() => daemon.epochForHost(id));
  const alternateAccounts = createMemo(() => {
    const host = session();
    if (!host.isPrimary || host.alternateAccounts.length) return host.alternateAccounts;
    return registeredAlternateAccounts().map((account) => ({
      ...account,
      enabled: account.enabled !== false,
      configDir: null,
    }));
  });
  const profiles = createMemo(() => session().profiles.list());

  const catalog = createMemo<(() => HostCatalog) | null>(() => {
    if (!id) return () => primary;
    const active = client();
    return active ? createCatalogLease(active) : null;
  });
  const retainCatalog = () => {
    const retain = catalog();
    return retain ? untrack(retain) : null;
  };
  const hostLabel = createMemo(() =>
    id && effectiveMultiHost(id, pool.multiHostActive()) ? pool.hostLabelFor(id) : null,
  );
  const pluginClient = createMemo(() => client()?.admin ?? null);
  return {
    id,
    session,
    client,
    connected,
    epoch,
    profiles,
    alternateAccounts,
    retainCatalog,
    hostLabel,
    pluginClient,
    ...createOfflineHost(daemon, id),
  };
}

export type HostState = ReturnType<typeof createHostState>;
export interface HostRegistry {
  get: (id: HostId | null) => HostState;
  harnessCatalog: HostCatalog;
  select: ReturnType<typeof createHostSelector>;
}

export function createHostSelector(daemon: HostScopeDaemon, get: HostRegistry["get"]) {
  type Selection = { hostId: Accessor<HostId | null>; enabled?: Accessor<boolean> };
  function select<T extends ScopeClient>(
    options: Selection & { client: Accessor<T | null> },
  ): HostScope<T>;
  function select(options: Selection & { client?: never }): HostScope;
  function select({
    hostId,
    client: routed,
    enabled,
  }: Selection & { client?: Accessor<ScopeClient | null> }): HostScope<ScopeClient> {
    const host = createMemo(() => get(hostId()));
    const context = () => host().session();
    const raw = createMemo(() => host().client());
    const client = routed ?? raw;
    const connected = createMemo(() => host().connected());
    const epoch = createMemo(() => host().epoch());
    const alternateAccounts = () => host().alternateAccounts();
    const profiles = () => host().profiles();
    const enabledHost = createMemo(() => {
      const current = host();
      return !current.id || (enabled?.() ?? true) ? current : null;
    });
    const catalogSync = createMemo(() => enabledHost()?.retainCatalog());
    const snapshot = createMemo<{
      id: HostId;
      entries: readonly HarnessCatalogEntry[];
      loaded: boolean;
      loading: readonly string[];
    } | null>((prev) => {
      const id = enabledHost()?.id;
      if (!id) return null;
      const live = catalogSync();
      const previous = prev?.id === id ? prev : null;
      if (!live) return previous;
      const entries = live.catalog();
      const loaded = live.loaded();
      return {
        id,
        entries: loaded || entries.length ? entries : (previous?.entries ?? []),
        loaded,
        loading: live.loading(),
      };
    });
    const remoteCatalog = createMemo(() => snapshot()?.entries ?? []);
    const remoteCatalogLoaded = () => snapshot()?.loaded ?? false;
    const catalog = createMemo(() =>
      host().id ? remoteCatalog() : (catalogSync()?.catalog() ?? []),
    );
    const catalogLoaded = () =>
      host().id ? remoteCatalogLoaded() : (catalogSync()?.loaded() ?? false);
    const catalogLoading = createMemo<readonly string[]>(() =>
      host().id ? (snapshot()?.loading ?? []) : (catalogSync()?.loading() ?? []),
    );
    const hostLabel = () => host().hostLabel();
    const presentation = () => host().offlinePresentation();
    const offlinePeer = () => host().offlinePeer();
    const reconnectHost = createMemo<HostId | null>((prev) => {
      const id = hostId();
      if (connected() || daemon.connState() === "reconnecting") return id;
      return id === prev && presentation()?.kind === "connecting" ? id : null;
    });
    const connectingHost = createMemo(() =>
      presentation()?.kind === "connecting" ? host().id : null,
    );
    const showConnecting = createMemo(() => {
      const id = connectingHost();
      if (!id) return null;
      const routing = createMemo(() => offlinePeer()?.status === "online");
      const showRoute = createDelayedPending(routing, PEER_RECONNECT_NOTICE_DELAY_MS);
      const showLink = createDelayedPending(() => !routing(), RECONNECT_NOTICE_DELAY_MS);
      return createMemo(
        (shown = false) =>
          shown || (routing() ? showRoute() : reconnectHost() !== id || showLink()),
      );
    });
    const offline = createMemo(() => (showConnecting()?.() === false ? null : presentation()));
    const offlineNotice = createMemo(() => offline()?.message ?? null);
    const offlinePlaceholder = createMemo(() =>
      offline() ? (host().describeOffline(false)?.message ?? null) : null,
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
      catalogLoaded,
      catalogLoading,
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
  return select;
}
