import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { observeHosts } from "../daemon/observeHosts";
import { createInterval } from "../platform/clock";
import {
  applyPushedUsageReport,
  mergeMultiHostUsageReports,
  mergeUsageReport,
  pickNewerUsageReport,
  reconcileTargetedUsageRefresh,
  reconcileUsageReportList,
  sortUsageReports,
  type UsageReportEntry,
} from "./usageReconcile";
import { loadUsageCache, saveUsageCache, type PeerUsage } from "./usageCache";

interface UsagePeerClient {
  serverId: string;
  hostLabel: string;
  client: RenDaemonClient;
}

interface UsageHost {
  key: string | null;
  client: RenDaemonClient;
  hostLabel: string;
}

interface HostRefresh extends UsageHost {
  current: () => boolean;
  pending?: Map<string, UsageReportEntry>;
}

interface UsageStoreOptions {
  getClient: () => RenDaemonClient | null;
  clientEpoch: () => number;
  connState: () => DaemonConnState;
  getPeers?: () => readonly UsagePeerClient[];
  isPeerExpected?: (serverId: string) => boolean;
}

const SOFT_REFRESH_STALE_MS = 60_000;
const CLOCK_TICK_MS = 30_000;

export function createUsageStore(options: UsageStoreOptions) {
  const cached = loadUsageCache();
  const [primaryReports, setPrimaryReports] = createSignal<UsageReportEntry[]>(
    sortUsageReports(cached.primary),
  );
  const peers = options.getPeers ?? (() => []);

  const [peerUsageById, setPeerUsageById] = createSignal<ReadonlyMap<string, PeerUsage>>(
    (previous = cached.peers) => {
      const active = new Set(peers().map((peer) => peer.serverId));
      const retained = new Map(previous);
      for (const id of previous.keys()) {
        if (!active.has(id) && !options.isPeerExpected?.(id)) retained.delete(id);
      }
      return retained.size === previous.size ? previous : retained;
    },
  );
  const [listed, setListed] = createSignal(cached.primary.length > 0);
  const loaded = () =>
    listed() || [...peerUsageById().values()].some((peer) => peer.reports.length > 0);
  const [refreshingAll, setRefreshingAll] = createSignal(false);
  const [refreshingIds, setRefreshingIds] = createSignal<Set<string>>(new Set());
  const [error, setError] = createSignal<string | null>(null);
  const [nowMs, setNowMs] = createSignal(Date.now());
  const [clockActive, setClockActive] = createSignal(false);

  const reports = createMemo<UsageReportEntry[]>(() => {
    const primary = primaryReports();
    const live = peers();
    const byId = peerUsageById();
    const away = [...byId.entries()].flatMap(([serverId, entry]) =>
      live.some((peer) => peer.serverId === serverId) ? [] : [{ serverId, ...entry }],
    );
    const peerSources = [
      ...live.map((peer) => ({
        serverId: peer.serverId,
        hostLabel: peer.hostLabel,
        reports: byId.get(peer.serverId)?.reports ?? [],
      })),
      ...away,
    ].filter((peer) => peer.reports.length > 0);
    if (peerSources.length === 0) return primary;
    return mergeMultiHostUsageReports(primary, peerSources);
  });

  const active = new Map<string | null, HostRefresh>();
  const fetchedAt = new Map<string | null, number>();

  const updateList = (
    { key, hostLabel }: HostRefresh,
    update: (prev: UsageReportEntry[]) => UsageReportEntry[],
  ) => {
    setNowMs(Date.now());
    if (key === null) {
      setPrimaryReports(update);
      return;
    }
    const label =
      untrack(() => peers().find((peer) => peer.serverId === key)?.hostLabel) ?? hostLabel;
    setPeerUsageById((prev) =>
      new Map(prev).set(key, {
        hostLabel: label,
        reports: update(prev.get(key)?.reports ?? []),
      }),
    );
  };

  const buffer = (pending: Map<string, UsageReportEntry>, report: UsageReportEntry) =>
    pending.set(report.id, pickNewerUsageReport(report, pending.get(report.id)));

  const stream = (host: HostRefresh, report: UsageReportEntry) => {
    const resolved = pickNewerUsageReport(report, host.pending?.get(report.id));
    host.pending?.delete(report.id);
    updateList(host, (prev) => mergeUsageReport(prev, resolved));
  };

  const fetchHost = async (host: HostRefresh, forceRefresh: boolean) => {
    if (!host.current()) return;
    const primary = host.key === null;
    const last = fetchedAt.get(host.key);
    if (
      !primary &&
      !forceRefresh &&
      (host.pending || (last !== undefined && Date.now() - last < SOFT_REFRESH_STALE_MS))
    )
      return;

    const pending = new Map<string, UsageReportEntry>();
    host.pending = pending;
    const current = () => host.current() && host.pending === pending;
    const initial = primary && !untrack(listed) ? new Set<string>() : null;
    if (primary) {
      setRefreshingAll(true);
      setError(null);
    }
    try {
      const res = await host.client.listUsageReports({ forceRefresh }, (report) => {
        if (!current()) return;
        if (initial) {
          initial.add(report.id);
          buffer(pending, report);
        } else stream(host, report);
      });
      if (!current()) return;
      fetchedAt.set(host.key, Date.now());
      updateList(host, (prev) => reconcileUsageReportList(prev, res.reports, pending));
      if (primary) setListed(true);
    } catch (err) {
      if (!current() || !primary) return;
      if (initial?.size) {
        const partial = [...initial].flatMap((id) => pending.get(id) ?? []);
        updateList(host, (prev) => partial.reduce(mergeUsageReport, prev));
      }
      if (options.connState() !== "reconnecting") {
        setError(errorText(err, { fallback: t("usage.store.loadFailed") }));
      }
    } finally {
      if (current()) {
        delete host.pending;
        if (primary) setRefreshingAll(false);
      }
    }
  };

  const fetchAll = async (forceRefresh: boolean) => {
    const primary = active.get(null);
    if (!primary || options.connState() !== "connected") return;
    for (const host of active.values()) {
      if (host !== primary) void fetchHost(host, forceRefresh);
    }
    await fetchHost(primary, forceRefresh);
  };

  const refreshReport = async (reportId: string) => {
    if (options.connState() !== "connected" || refreshingIds().has(reportId)) return;
    const entry =
      reports().find((item) => item.id === reportId) ??
      primaryReports().find((item) => item.id === reportId);
    if (!entry) return;
    const host = active.get(entry.hostId ?? null);
    if (!host) return;
    const targetId = entry.rawReportId ?? reportId;
    setRefreshingIds((prev) => new Set(prev).add(reportId));
    setError(null);
    try {
      const res = await host.client.listUsageReports(
        { forceRefresh: true, reportIds: [targetId] },
        (report) => {
          if (host.current()) stream(host, report);
        },
      );
      if (!host.current()) return;
      const replaceSourceId = entry.unresolved ? entry.sourceId : undefined;
      updateList(host, (prev) =>
        reconcileTargetedUsageRefresh(prev, targetId, res.reports, replaceSourceId),
      );
    } catch (err) {
      if (host.current()) setError(errorText(err, { fallback: t("usage.store.refreshFailed") }));
    } finally {
      setRefreshingIds((prev) => {
        const next = new Set(prev);
        next.delete(reportId);
        return next;
      });
    }
  };

  const ensureFresh = () => {
    setNowMs(Date.now());
    if (refreshingAll()) return;
    if (!listed() || Date.now() - (fetchedAt.get(null) ?? 0) > SOFT_REFRESH_STALE_MS) {
      void fetchAll(false);
    }
  };

  const dispose = observeHosts(
    (): UsageHost[] => {
      const client = options.getClient();
      return [
        ...(client ? [{ key: null, client, hostLabel: "" }] : []),
        ...peers().map((peer) => ({
          key: peer.serverId,
          client: peer.client,
          hostLabel: untrack(() => peer.hostLabel),
        })),
      ];
    },
    (entry, current, setup) => {
      const host: HostRefresh = { ...entry, current };
      const { key, client } = host;
      active.set(key, host);
      const restore = () => void fetchHost(host, false);
      const release = client.subscribeUsageReportChanges(
        (report) => {
          if (!current()) return;
          const known =
            key === null ? untrack(primaryReports) : untrack(peerUsageById).get(key)?.reports;
          if (host.pending && !known?.some((entry) => entry.id === report.id)) {
            buffer(host.pending, report);
            return;
          }
          updateList(host, (prev) => applyPushedUsageReport(prev, report));
        },
        key === null ? undefined : restore,
      );
      if (key === null) {
        setup(() =>
          createEffect(
            () => [options.clientEpoch(), options.connState()] as const,
            ([, state]) => {
              if (state === "connected") void untrack(() => fetchAll(false));
            },
          ),
        );
      } else restore();
      return () => {
        active.delete(key);
        if (key === null) setRefreshingAll(false);
        release();
      };
    },
  );

  createEffect(peerUsageById, (peers, previous = cached.peers) => {
    const gone = [...previous.keys()].filter((id) => !peers.has(id));
    if (!gone.length) return;
    for (const id of gone) fetchedAt.delete(id);
    if (!untrack(listed)) saveUsageCache({ primary: [], peers });
  });

  createEffect(
    () => (listed() ? { primary: primaryReports(), peers: peerUsageById() } : null),
    (cache) => {
      if (cache) saveUsageCache(cache);
    },
  );

  createInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS, {
    when: clockActive,
    immediate: true,
  });

  return {
    reports,
    primaryReports,
    loaded,
    refreshingAll,
    refreshingIds,
    error,
    nowMs,
    setClockActive,
    syncClock: () => setNowMs(Date.now()),
    ensureFresh,
    refreshAll: () => fetchAll(true),
    refreshReport,
    dispose,
  };
}
