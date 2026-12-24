import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { registeredParentHarnessByAccountId } from "../harnesses/accountRegistry";
import { formatHarnessLabel, resolveParentHarness } from "../harnesses/models";

type UsageListReportsResult = Awaited<ReturnType<DaemonClient["listUsageReports"]>>;

export type UsageReportEntry = UsageListReportsResult["reports"][number] & {
  hostId?: string | null;
  hostLabel?: string | null;
  rawReportId?: string;
};
export type UsageReportAvailable = Extract<UsageReportEntry["report"], { status: "available" }>;
type UsageReportUnavailable = Extract<UsageReportEntry["report"], { status: "unavailable" }>;
export type UsageReportWindow = UsageReportAvailable["windows"][number];
export type UsageReportBalance = NonNullable<UsageReportAvailable["balances"]>[number];
export type UsageReportDetail = NonNullable<UsageReportAvailable["details"]>[number];
export type UsageProblem = UsageReportUnavailable["problem"];
export type UsageUnresolved = NonNullable<UsageReportEntry["unresolved"]>;

export function isUnresolvedUsageReport(
  entry: Pick<UsageReportEntry, "unresolved">,
): entry is UsageReportEntry & { unresolved: UsageUnresolved } {
  return entry.unresolved !== undefined;
}

interface PeerUsageSource {
  serverId: string;
  hostLabel: string;
  reports: readonly UsageReportEntry[];
}

interface MultiHostUsageMergeOptions {
  parentHarnessByAccountId?: ReadonlyMap<string, string>;
}

const SOURCE_ORDER: Record<string, number> = {
  antigravity: 0,
  claude: 1,
  codex: 2,
  copilot: 3,
  opencode: 4,
};

function sourceRank(sourceId: string): number {
  const key = sourceId.trim().toLowerCase();
  if (key in SOURCE_ORDER) return SOURCE_ORDER[key];
  const prefix = key.split("-")[0] ?? "";
  return prefix in SOURCE_ORDER ? SOURCE_ORDER[prefix] : 99;
}

export function filterVisibleUsageReports(
  reports: readonly UsageReportEntry[],
): UsageReportEntry[] {
  return reports.filter(
    (entry) =>
      !entry.unresolved && (entry.defaultEnabled !== false || entry.report.status === "available"),
  );
}

export function getEffectiveAvailableReport(entry: UsageReportEntry): UsageReportAvailable | null {
  if (entry.report.status === "available") return entry.report;
  if (entry.report.status === "error" && entry.lastSuccessful?.report) {
    return entry.lastSuccessful.report;
  }
  return null;
}

export function getReportSuccessTimestamp(entry: UsageReportEntry): string | null {
  if (entry.report.status === "available") {
    return entry.successfulAt ?? entry.fetchedAt ?? null;
  }
  if (entry.report.status === "error") {
    return entry.lastSuccessful?.fetchedAt ?? null;
  }
  return null;
}

function preserveDefaultEnabled(
  next: UsageReportEntry,
  existing: UsageReportEntry,
): UsageReportEntry {
  if (
    next.defaultEnabled === undefined &&
    existing.defaultEnabled !== undefined &&
    !existing.unresolved
  ) {
    return { ...next, defaultEnabled: existing.defaultEnabled };
  }
  return next;
}

function applyAuthoritativeDefaultEnabled(
  winner: UsageReportEntry,
  authoritative: UsageReportEntry,
): UsageReportEntry {
  if (authoritative.defaultEnabled === false) {
    return winner.defaultEnabled === false ? winner : { ...winner, defaultEnabled: false };
  }
  if (winner.defaultEnabled === undefined) return winner;
  const { defaultEnabled: _, ...rest } = winner;
  return rest;
}

export function sortUsageReports(reports: readonly UsageReportEntry[]): UsageReportEntry[] {
  return [...reports].slice().sort((a, b) => {
    const aUnresolved = a.unresolved ? 1 : 0;
    const bUnresolved = b.unresolved ? 1 : 0;
    if (aUnresolved !== bUnresolved) return aUnresolved - bUnresolved;
    const aAvail = getEffectiveAvailableReport(a) ? 0 : 1;
    const bAvail = getEffectiveAvailableReport(b) ? 0 : 1;
    if (aAvail !== bAvail) return aAvail - bAvail;
    const rankDiff = sourceRank(a.sourceId) - sourceRank(b.sourceId);
    if (rankDiff !== 0) return rankDiff;
    const aAlternate = a.sourceId.trim().toLowerCase() in SOURCE_ORDER ? 0 : 1;
    const bAlternate = b.sourceId.trim().toLowerCase() in SOURCE_ORDER ? 0 : 1;
    if (aAlternate !== bAlternate) return aAlternate - bAlternate;
    const labelDiff = formatHarnessLabel(a.sourceId, a.sourceLabel).localeCompare(
      formatHarnessLabel(b.sourceId, b.sourceLabel),
    );
    if (labelDiff !== 0) return labelDiff;
    return a.id.localeCompare(b.id);
  });
}

function updatePushedUsageReport(
  existing: UsageReportEntry,
  incoming: UsageReportEntry,
): UsageReportEntry {
  if (Date.parse(incoming.fetchedAt) < Date.parse(existing.fetchedAt)) return existing;
  return preserveDefaultEnabled(incoming, existing);
}

function updateAuthoritativeUsageReport(
  existing: UsageReportEntry | undefined,
  incoming: UsageReportEntry,
): UsageReportEntry {
  if (!existing) return incoming;
  if (Date.parse(incoming.fetchedAt) < Date.parse(existing.fetchedAt)) {
    return applyAuthoritativeDefaultEnabled(existing, incoming);
  }
  return incoming;
}

function upsertAuthoritativeUsageReport(
  list: readonly UsageReportEntry[],
  report: UsageReportEntry,
): UsageReportEntry[] {
  return list.some((item) => item.id === report.id)
    ? list.map((item) =>
        item.id === report.id ? updateAuthoritativeUsageReport(item, report) : item,
      )
    : [...list, report];
}

export function mergeUsageReport(
  list: readonly UsageReportEntry[],
  report: UsageReportEntry,
): UsageReportEntry[] {
  return sortUsageReports(upsertAuthoritativeUsageReport(list, report));
}

export function applyPushedUsageReport(
  list: readonly UsageReportEntry[],
  report: UsageReportEntry,
): UsageReportEntry[] {
  return sortUsageReports(
    list.map((item) => (item.id === report.id ? updatePushedUsageReport(item, report) : item)),
  );
}

export function pickNewerUsageReport(
  incoming: UsageReportEntry,
  existing: UsageReportEntry | undefined,
): UsageReportEntry {
  if (!existing) return incoming;
  return preserveDefaultEnabled(updatePushedUsageReport(existing, incoming), incoming);
}

export function reconcileUsageReportList(
  current: readonly UsageReportEntry[],
  incoming: readonly UsageReportEntry[],
  bufferedPushes?: ReadonlyMap<string, UsageReportEntry>,
): UsageReportEntry[] {
  const currentById = new Map(current.map((entry) => [entry.id, entry]));
  return sortUsageReports(
    incoming.map((entry) => {
      const merged = updateAuthoritativeUsageReport(currentById.get(entry.id), entry);
      const pushed = bufferedPushes?.get(entry.id);
      return pushed ? updatePushedUsageReport(merged, pushed) : merged;
    }),
  );
}

export function reconcileTargetedUsageRefresh(
  current: readonly UsageReportEntry[],
  reportId: string,
  returned: readonly UsageReportEntry[],
  replaceSourceId?: string,
): UsageReportEntry[] {
  const returnedIds = new Set(returned.map((entry) => entry.id));
  const base = replaceSourceId
    ? current.filter((entry) => entry.sourceId !== replaceSourceId || returnedIds.has(entry.id))
    : returnedIds.has(reportId)
      ? current
      : current.filter((entry) => entry.id !== reportId);
  return sortUsageReports(returned.reduce(upsertAuthoritativeUsageReport, base));
}

function collectUsageDedupeKeys(
  entry: UsageReportEntry,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): string[] {
  const cleanSource = entry.sourceId.trim().toLowerCase();
  const harnessId = resolveParentHarness(cleanSource, parentHarnessByAccountId) ?? cleanSource;
  const keys = new Set<string>();
  const rawId = (entry.rawReportId ?? entry.id).trim().toLowerCase();
  const colonIdx = rawId.indexOf(":");
  const tail = colonIdx > 0 && colonIdx < rawId.length - 1 ? rawId.slice(colonIdx + 1) : "";
  if (tail) keys.add(`${harnessId}::tail:${tail}`);
  const acctLabel = (entry.account.label ?? "").trim().toLowerCase();
  if (acctLabel && acctLabel !== "default") keys.add(`${harnessId}::acct:${acctLabel}`);
  if (keys.size === 0) keys.add(`${harnessId}::bare`);
  return [...keys];
}

export function mergeMultiHostUsageReports(
  primary: readonly UsageReportEntry[],
  peers: readonly PeerUsageSource[],
  options: MultiHostUsageMergeOptions = {},
): UsageReportEntry[] {
  if (peers.length === 0) return sortUsageReports(primary);
  const parentHarnessByAccountId =
    options.parentHarnessByAccountId ?? registeredParentHarnessByAccountId();
  const seenKeys = new Set<string>();
  const merged: UsageReportEntry[] = [...primary];
  for (const entry of primary) {
    if (entry.unresolved) continue;
    for (const key of collectUsageDedupeKeys(entry, parentHarnessByAccountId)) {
      seenKeys.add(key);
    }
  }
  for (const peer of peers) {
    for (const entry of peer.reports) {
      if (!entry.unresolved) {
        const keys = collectUsageDedupeKeys(entry, parentHarnessByAccountId);
        if (keys.some((key) => seenKeys.has(key))) continue;
        for (const key of keys) seenKeys.add(key);
      }
      merged.push({
        ...entry,
        id: `${entry.id}@${peer.serverId}`,
        rawReportId: entry.rawReportId ?? entry.id,
        hostId: peer.serverId,
        hostLabel: peer.hostLabel,
      });
    }
  }
  return sortUsageReports(merged);
}
