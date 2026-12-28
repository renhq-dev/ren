import { readStoredJson, writeStoredJson } from "../platform/browserStorage";
import { isRecord } from "@ren/protocol/ren/records";
import { getEffectiveAvailableReport, type UsageReportEntry } from "./usageReconcile";

const USAGE_CACHE_KEY = "ren.usageReports.v1";

export interface PeerUsage {
  hostLabel: string;
  reports: UsageReportEntry[];
}

interface UsageCache {
  primary: UsageReportEntry[];
  peers: Map<string, PeerUsage>;
}

interface CachedShape {
  text: readonly string[];
  optionalText?: readonly string[];
  numbers?: readonly string[];
}

const ENTRY: CachedShape = {
  text: ["id", "sourceId", "sourceLabel", "fetchedAt"],
  optionalText: ["providerId", "icon", "successfulAt", "hostId", "hostLabel", "rawReportId"],
};
const WINDOW: CachedShape = {
  text: ["id", "label"],
  optionalText: ["shortLabel", "resetsAt", "runsOutAt"],
  numbers: ["usedPct", "remainingPct", "durationSeconds", "shortfallPct"],
};
const BALANCE: CachedShape = {
  text: ["id", "label", "unit"],
  optionalText: ["shortLabel", "resetsAt"],
  numbers: ["used", "remaining", "limit"],
};
const DETAIL: CachedShape = { text: ["id", "label", "value"] };

const fits = (
  value: unknown,
  { text, optionalText = [], numbers = [] }: CachedShape,
): value is Record<string, unknown> =>
  isRecord(value) &&
  text.every((key) => typeof value[key] === "string") &&
  optionalText.every((key) => value[key] == null || typeof value[key] === "string") &&
  numbers.every((key) => value[key] == null || typeof value[key] === "number");

const listFits = (value: unknown, shape: CachedShape) =>
  Array.isArray(value) && value.every((item) => fits(item, shape));

const isAvailableReport = (value: unknown) =>
  fits(value, { text: ["status"], optionalText: ["planLabel", "observedAt"] }) &&
  value.status === "available" &&
  listFits(value.windows, WINDOW) &&
  listFits(value.balances ?? [], BALANCE) &&
  listFits(value.details ?? [], DETAIL);

function isCachedEntry(value: unknown): value is UsageReportEntry {
  if (!fits(value, ENTRY) || !fits(value.account, { text: [], optionalText: ["label"] }))
    return false;
  const { report, refreshDeferred, lastSuccessful } = value;
  if (refreshDeferred !== undefined && !fits(refreshDeferred, { text: ["reason", "retryAt"] }))
    return false;
  if (isAvailableReport(report)) return true;
  return (
    fits(report, { text: ["error"], optionalText: ["retryAt"] }) &&
    report.status === "error" &&
    fits(lastSuccessful, { text: ["fetchedAt"] }) &&
    isAvailableReport(lastSuccessful.report)
  );
}

const readEntries = (value: unknown) => (Array.isArray(value) ? value.filter(isCachedEntry) : []);

const keepable = (reports: readonly UsageReportEntry[]) =>
  reports.filter((entry) => getEffectiveAvailableReport(entry) !== null);

export function loadUsageCache(): UsageCache {
  const stored = readStoredJson(USAGE_CACHE_KEY);
  const peers = new Map<string, PeerUsage>();
  if (!isRecord(stored)) return { primary: [], peers };
  for (const [serverId, peer] of Object.entries(isRecord(stored.peers) ? stored.peers : {})) {
    if (!isRecord(peer) || typeof peer.hostLabel !== "string") continue;
    const reports = readEntries(peer.reports);
    if (reports.length > 0) peers.set(serverId, { hostLabel: peer.hostLabel, reports });
  }
  return { primary: readEntries(stored.primary), peers };
}

export function saveUsageCache(cache: {
  primary: readonly UsageReportEntry[];
  peers: ReadonlyMap<string, PeerUsage>;
}): void {
  const peers = [...cache.peers]
    .map(
      ([serverId, peer]) =>
        [serverId, { hostLabel: peer.hostLabel, reports: keepable(peer.reports) }] as const,
    )
    .filter(([, peer]) => peer.reports.length > 0);
  writeStoredJson(USAGE_CACHE_KEY, {
    primary: keepable(cache.primary),
    peers: Object.fromEntries(peers),
  });
}
