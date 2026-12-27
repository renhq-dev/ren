import { batch, createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import type { HostSummary } from "@ren/client";
import { hostHarnessCatalog } from "./harnesses";
import type { AlternateAccount } from "../daemon/hostRouting";
import { formatOfflineHostNotice, formatRetryCountdown } from "../daemon/hostsAdmin";
import type { HarnessCatalogEntry } from "./models";
import { createInterval } from "../platform/clock";
import type { createDaemonStore, HostSettingsContext, RenDaemonClient } from "../daemon/daemon";
import type { Profile } from "../daemon/profileRecords";

export type HostScopeDaemon = Pick<
  ReturnType<typeof createDaemonStore>,
  "connState" | "epochForHost" | "getHostContext" | "hostPool"
>;

type RetryingPeer = Pick<HostSummary, "enabled" | "status" | "nextRetryAt">;

export interface OfflineHostPresentation {
  message: string;
  busy: boolean;
  connecting: boolean;
}

const isAwaitingRetry = (peer: RetryingPeer | null, nowMs: number) =>
  peer !== null &&
  peer.enabled &&
  peer.status === "offline" &&
  formatRetryCountdown(peer.nextRetryAt, nowMs) !== null;

export function describeOfflineHost(
  hostLabel: string,
  peer: RetryingPeer | null,
  nowMs: number,
  countdown = true,
): OfflineHostPresentation {
  const connecting = Boolean(peer?.enabled && peer.status === "connecting");
  return {
    message: formatOfflineHostNotice(hostLabel, peer, nowMs, countdown),
    busy: connecting || isAwaitingRetry(peer, nowMs),
    connecting,
  };
}

export function createOfflineRetryClock(peer: Accessor<RetryingPeer | null>): Accessor<number> {
  const [nowMs, setNowMs] = createSignal(Date.now());
  const needsTick = createMemo(() => isAwaitingRetry(peer(), nowMs()));
  createInterval(() => setNowMs(Date.now()), 1000, { when: needsTick, immediate: true });
  return nowMs;
}

interface HostScopeOptions {
  daemon: HostScopeDaemon;
  hostId: Accessor<string | null>;
  primaryCatalog: Accessor<readonly HarnessCatalogEntry[]>;
  enabled?: Accessor<boolean>;
  client?: Accessor<RenDaemonClient | null>;
}

export interface HostScope {
  hostId: Accessor<string | null>;
  client: Accessor<RenDaemonClient | null>;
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

export function createHostScope(options: HostScopeOptions): HostScope {
  const { daemon, hostId } = options;
  const pool = daemon.hostPool;
  const context = createMemo(() => daemon.getHostContext(hostId()));
  const contextClient = createMemo(() => context().client);
  const client = options.client ?? contextClient;
  const connected = createMemo(() => context().connected);
  const epoch = createMemo(() => daemon.epochForHost(hostId()));
  const alternateAccounts = createMemo(() => context().alternateAccounts);
  const profiles = createMemo(() => context().profiles.list());

  const remoteClient = createMemo(() =>
    hostId() && (options.enabled?.() ?? true) ? client() : null,
  );
  const remote = createMemo(() => {
    const reachable = remoteClient();
    const [entries, setEntries] = createSignal<readonly HarnessCatalogEntry[]>(
      reachable ? hostHarnessCatalog(reachable).getCached() : [],
    );
    const [loaded, setLoaded] = createSignal(false);
    return { reachable, entries, setEntries, loaded, setLoaded };
  });
  const remoteCatalog = () => remote().entries();
  const remoteCatalogLoaded = () => remote().loaded();
  createEffect(() => {
    const { reachable, setEntries, setLoaded } = remote();
    if (!reachable) return;
    let cancelled = false;
    const isCurrent = () => !cancelled;
    const sync = () => {
      void hostHarnessCatalog(reachable)
        .load(reachable, isCurrent)
        .then((result) => {
          if (!result || !isCurrent()) return;
          batch(() => {
            setEntries(result.entries);
            if (result.settled) setLoaded(true);
          });
        });
    };
    const unsub = reachable.providers.subscribe(sync, { onRestored: sync });
    sync();
    onCleanup(() => {
      cancelled = true;
      unsub();
    });
  });
  const catalog = createMemo(() => (hostId() ? remoteCatalog() : options.primaryCatalog()));

  const hostLabel = createMemo(() => {
    const id = hostId();
    return id && pool.multiHost() ? pool.hostLabelFor(id) : null;
  });
  const offlineHostId = createMemo(() => {
    const id = hostId();
    return id && daemon.connState() === "connected" && pool.getChannel(id) === null ? id : null;
  });
  const offlinePeer = createMemo<HostSummary | null>(() => {
    const id = offlineHostId();
    return id ? (pool.hostById().get(id) ?? null) : null;
  });
  const offlineNowMs = createOfflineRetryClock(offlinePeer);
  const describeOffline = (countdown: boolean) => {
    const id = offlineHostId();
    if (!id) return null;
    return formatOfflineHostNotice(pool.hostLabelFor(id), offlinePeer(), offlineNowMs(), countdown);
  };
  const offlineNotice = createMemo(() => describeOffline(true));
  const offlinePlaceholder = createMemo(() => describeOffline(false));
  const offlineConnecting = createMemo(() => {
    const peer = offlinePeer();
    return Boolean(peer?.enabled && peer.status === "connecting");
  });
  const offlineBusy = createMemo(
    () => offlineConnecting() || isAwaitingRetry(offlinePeer(), offlineNowMs()),
  );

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
