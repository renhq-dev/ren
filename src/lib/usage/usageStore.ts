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

interface PeerRefresh {
  peer: UsagePeerClient;
  current: () => boolean;
  pending?: Map<string, UsageReportEntry>;
}

interface UsageStoreOptions {
  getClient: () => RenDaemonClient | null;
  clientEpoch: () => number;
  connState: () => DaemonConnState;
  getPeers?: () => readonly UsagePeerClient[];
  peerEpoch?: () => number;
  isPeerExpected?: (serverId: string) => boolean;
}

const SOFT_REFRESH_STALE_MS = 60_000;
const CLOCK_TICK_MS = 30_000;

export function createUsageStore(options: UsageStoreOptions) {
  const cached = loadUsageCache();
  const [primaryReports, setPrimaryReports] = createSignal<UsageReportEntry[]>(
    sortUsageReports(cached.primary),
  );
  const [peerUsageById, setPeerUsageById] = createSignal<ReadonlyMap<string, PeerUsage>>(
    cached.peers,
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
    const live = options.getPeers?.() ?? [];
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

  let fullFetchSeq = 0;
  let fullFetchInFlight = false;
  let lastFetchedAt = 0;
  let unsubChanges: (() => void) | null = null;
  const peerRefreshes = new Map<string, PeerRefresh>();
  const peerFetchedAt = new Map<string, number>();
  let disposed = false;
  const bufferedPushes = new Map<string, UsageReportEntry>();

  const stopChanges = () => {
    if (unsubChanges) {
      unsubChanges();
      unsubChanges = null;
    }
  };

  const setPeerList = (
    { serverId, hostLabel }: UsagePeerClient,
    update: (prev: UsageReportEntry[]) => UsageReportEntry[],
  ) => {
    const currentLabel =
      untrack(() => options.getPeers?.().find((peer) => peer.serverId === serverId)?.hostLabel) ??
      hostLabel;
    setPeerUsageById((prev) => {
      const next = new Map(prev);
      next.set(serverId, {
        hostLabel: currentLabel,
        reports: update(prev.get(serverId)?.reports ?? []),
      });
      return next;
    });
  };

  const applyPeerReport = (peer: UsagePeerClient, report: UsageReportEntry) => {
    setPeerList(peer, (prev) => mergeUsageReport(prev, report));
    setNowMs(Date.now());
  };

  const bufferReport = (buffer: Map<string, UsageReportEntry>, report: UsageReportEntry) =>
    buffer.set(report.id, pickNewerUsageReport(report, buffer.get(report.id)));

  const fetchPeerReports = async (refresh: PeerRefresh, forceRefresh: boolean) => {
    if (!refresh.current()) return;
    const { peer } = refresh;
    const { serverId, client } = peer;
    const fetchedAt = peerFetchedAt.get(serverId);
    if (
      !forceRefresh &&
      (refresh.pending ||
        (fetchedAt !== undefined && Date.now() - fetchedAt < SOFT_REFRESH_STALE_MS))
    )
      return;
    const pending = new Map<string, UsageReportEntry>();
    refresh.pending = pending;
    const current = () => refresh.current() && refresh.pending === pending;
    try {
      const res = await client.listUsageReports({ forceRefresh }, (report) => {
        if (!current()) return;
        const resolved = pickNewerUsageReport(report, pending.get(report.id));
        pending.delete(report.id);
        applyPeerReport(peer, resolved);
      });
      if (!current()) return;
      const now = Date.now();
      peerFetchedAt.set(serverId, now);
      setPeerList(peer, (prev) => reconcileUsageReportList(prev, res.reports, pending));
      setNowMs(now);
    } catch {
      return;
    } finally {
      if (refresh.pending === pending) delete refresh.pending;
    }
  };

  const applyStreamedReport = (report: UsageReportEntry) => {
    if (disposed) return;
    const resolved = pickNewerUsageReport(report, bufferedPushes.get(report.id));
    bufferedPushes.delete(report.id);
    setPrimaryReports((prev) => mergeUsageReport(prev, resolved));
    setNowMs(Date.now());
  };

  const fetchAll = async (forceRefresh: boolean) => {
    const client = options.getClient();
    if (!client || options.connState() !== "connected") return;
    const seq = ++fullFetchSeq;
    fullFetchInFlight = true;
    bufferedPushes.clear();
    setRefreshingAll(true);
    setError(null);
    const initial = !untrack(listed);
    const streamedIds = new Set<string>();
    for (const refresh of peerRefreshes.values()) void fetchPeerReports(refresh, forceRefresh);
    try {
      const res = await client.listUsageReports({ forceRefresh }, (report) => {
        if (disposed || seq !== fullFetchSeq) return;
        if (!initial) {
          applyStreamedReport(report);
          return;
        }
        streamedIds.add(report.id);
        bufferReport(bufferedPushes, report);
      });
      if (disposed || seq !== fullFetchSeq) return;
      lastFetchedAt = Date.now();
      const pending = new Map(bufferedPushes);
      bufferedPushes.clear();
      setPrimaryReports((prev) => reconcileUsageReportList(prev, res.reports, pending));
      setListed(true);
      setNowMs(lastFetchedAt);
    } catch (err) {
      if (disposed || seq !== fullFetchSeq) return;
      const partial = [...streamedIds].flatMap((id) => bufferedPushes.get(id) ?? []);
      bufferedPushes.clear();
      if (partial.length > 0) setPrimaryReports((prev) => partial.reduce(mergeUsageReport, prev));
      if (options.connState() !== "reconnecting") {
        setError(errorText(err, { fallback: t("usage.store.loadFailed") }));
      }
    } finally {
      if (!disposed && seq === fullFetchSeq) {
        fullFetchInFlight = false;
        bufferedPushes.clear();
        setRefreshingAll(false);
      }
    }
  };

  const refreshReport = async (reportId: string) => {
    if (options.connState() !== "connected") return;
    const entry =
      reports().find((item) => item.id === reportId) ??
      primaryReports().find((item) => item.id === reportId);
    if (!entry) return;
    const refresh = entry.hostId ? peerRefreshes.get(entry.hostId) : undefined;
    const peer = refresh?.peer;
    if (entry.hostId && !peer) return;
    const client = peer ? peer.client : options.getClient();
    const targetId = peer ? (entry.rawReportId ?? reportId) : reportId;
    if (!client) return;
    const current = refresh?.current ?? (() => !disposed);
    if (refreshingIds().has(reportId)) return;
    setRefreshingIds((prev) => {
      const next = new Set(prev);
      next.add(reportId);
      return next;
    });
    setError(null);
    try {
      const res = await client.listUsageReports(
        { forceRefresh: true, reportIds: [targetId] },
        (report) => {
          if (!current()) return;
          if (peer) {
            applyPeerReport(peer, report);
          } else {
            applyStreamedReport(report);
          }
        },
      );
      if (!current()) return;
      const replaceSourceId = entry.unresolved ? entry.sourceId : undefined;
      if (peer) {
        setPeerList(peer, (prev) =>
          reconcileTargetedUsageRefresh(prev, targetId, res.reports, replaceSourceId),
        );
      } else {
        setPrimaryReports((prev) =>
          reconcileTargetedUsageRefresh(prev, reportId, res.reports, replaceSourceId),
        );
      }
      setNowMs(Date.now());
    } catch (err) {
      if (!current()) return;
      setError(errorText(err, { fallback: t("usage.store.refreshFailed") }));
    } finally {
      if (!disposed) {
        setRefreshingIds((prev) => {
          if (!prev.has(reportId)) return prev;
          const next = new Set(prev);
          next.delete(reportId);
          return next;
        });
      }
    }
  };

  const ensureFresh = () => {
    setNowMs(Date.now());
    if (refreshingAll()) return;
    if (!listed() || Date.now() - lastFetchedAt > SOFT_REFRESH_STALE_MS) {
      void fetchAll(false);
    }
  };

  createEffect(
    () => [options.clientEpoch(), options.getClient()] as const,
    ([, client]) => {
      if (!client) return undefined;
      unsubChanges = client.subscribeUsageReportChanges((report) => {
        if (disposed) return;
        if (fullFetchInFlight && !untrack(primaryReports).some((entry) => entry.id === report.id)) {
          bufferReport(bufferedPushes, report);
          return;
        }
        setPrimaryReports((prev) => applyPushedUsageReport(prev, report));
        setNowMs(Date.now());
      });
      return stopChanges;
    },
  );

  createEffect(
    () => [options.clientEpoch(), options.connState()] as const,
    ([, state]) => {
      if (state === "connected") void untrack(() => fetchAll(false));
    },
  );

  const readSubscriptionPeers = () => {
    if (!options.peerEpoch) return options.getPeers?.() ?? [];
    options.peerEpoch();
    return untrack(() => options.getPeers?.() ?? []);
  };

  const stopPeerChanges = observeHosts(
    () =>
      readSubscriptionPeers().map((peer) => ({ key: peer.serverId, client: peer.client, peer })),
    ({ peer }, current) => {
      const refresh: PeerRefresh = { peer, current };
      peerRefreshes.set(peer.serverId, refresh);
      const release = peer.client.subscribeUsageReportChanges(
        (report) => {
          if (!current()) return;
          const reports = untrack(peerUsageById).get(peer.serverId)?.reports;
          if (refresh.pending && !reports?.some((entry) => entry.id === report.id)) {
            bufferReport(refresh.pending, report);
            return;
          }
          setPeerList(peer, (prev) => applyPushedUsageReport(prev, report));
          setNowMs(Date.now());
        },
        () => void fetchPeerReports(refresh, false),
      );
      void fetchPeerReports(refresh, false);
      return () => {
        peerRefreshes.delete(peer.serverId);
        release();
      };
    },
  );

  createEffect(
    () => {
      const activeIds = new Set(readSubscriptionPeers().map((peer) => peer.serverId));
      const isGone = (id: string) => !activeIds.has(id) && !options.isPeerExpected?.(id);
      const current = untrack(peerUsageById);
      return [...current.keys()].filter(isGone);
    },
    (gone) => {
      if (!gone.length) return;
      for (const id of gone) peerFetchedAt.delete(id);
      const peers = setPeerUsageById((current) => {
        const next = new Map(current);
        for (const id of gone) next.delete(id);
        return next;
      });
      if (!untrack(listed)) saveUsageCache({ primary: [], peers });
    },
  );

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

  const dispose = () => {
    disposed = true;
    fullFetchSeq++;
    fullFetchInFlight = false;
    bufferedPushes.clear();
    stopChanges();
    stopPeerChanges();
  };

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
