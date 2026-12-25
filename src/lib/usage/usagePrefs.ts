import {
  registeredAlternateAccounts,
  registeredParentHarnessByAccountId,
} from "../harnesses/accountRegistry";
import { getAccountHarnessSpec } from "../harnesses/harnessAccounts";
import { ANTIGRAVITY_HARNESS_ID, CLAUDE_HARNESS_ID } from "./apiKeyFallback";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import {
  formatHarnessLabel,
  resolveHarnessBrand,
  resolveParentHarness,
  type HarnessBrand,
} from "../harnesses/models";
import {
  filterVisibleUsageDetails,
  filterVisibleUsageWindows,
  formatUsageBalance,
  formatUsageBalanceShort,
  formatUsageWindowLabel,
  resolveWindowPace,
  resolveWindowRemainingPct,
} from "./usageFormat";
import {
  countUsageReportsBySource,
  matchAccountUsageReport,
  resolveUsageSectionIdentity,
  type UsageAccountRef,
} from "./usageIdentity";
import {
  filterVisibleUsageReports,
  getEffectiveAvailableReport,
  isUnresolvedUsageReport,
  sortUsageReports,
  type UsageReportAvailable,
  type UsageReportBalance,
  type UsageReportDetail,
  type UsageReportEntry,
  type UsageReportWindow,
} from "./usageReconcile";

export interface UsagePinIntent {
  key: string;
  defaults: readonly string[];
  pinned: boolean;
  unhideKey?: string | null;
}

export interface UsageReorderIntent {
  reportId: string;
  anchorId: string;
  placement: "before" | "after";
  fallbackIndex: number;
  reports: readonly UsageReportEntry[];
}

export function setUsageHidden(state: SidebarState, key: string, hidden: boolean): SidebarState {
  const clean = key.trim();
  if (!clean) return state;
  const current = state.usageHidden ?? [];
  const exists = current.includes(clean);
  if (hidden && !exists) return { ...state, usageHidden: [...current, clean] };
  if (!hidden && exists) {
    return { ...state, usageHidden: current.filter((item) => item !== clean) };
  }
  return state;
}

type UsagePrefsSidebar = {
  state: () => SidebarState;
  setUsagePinned: (input: UsagePinIntent) => void;
  reorderUsage: (input: UsageReorderIntent) => void;
  setUsageHidden: (key: string, hidden: boolean) => void;
};

interface UsageMetaRow {
  id: string;
  kind: "balance" | "detail";
  label: string;
  value: string;
  pinKey: string | null;
  hideKey: string | null;
}

interface UsageApiKeyContext {
  accounts?: readonly UsageAccountRef[] | undefined;
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
}

interface UsageApiKeyOptions extends UsageApiKeyContext {
  hasAntigravityKey?: boolean;
  hasClaudeKey?: boolean;
}

interface SidebarApiKeyEntry {
  harness: "antigravity" | "claude";
  reportId: string;
  brand: HarnessBrand;
  label: string;
}

interface SidebarApiKeyOptions extends UsageApiKeyContext {
  antigravity: boolean;
  claude: boolean;
  unpinned?: ReadonlySet<string>;
}

interface ApiKeyTarget {
  harness: "antigravity" | "claude";
  sourceId: string;
  label: string;
  brand: HarnessBrand;
  hasLocalReports: boolean;
  reportIds: string[];
}

interface SidebarUsageValue {
  valueText: string;
  detailLabel: string;
}

interface SidebarUsageSource {
  id: string;
  sourceId: string;
  label: string;
  brand: HarnessBrand;
  icon: string | null;
  hasError: boolean;
  values: SidebarUsageValue[];
}

interface UsagePrefs extends UsageApiKeyContext {
  pins?: readonly string[] | undefined;
  order?: readonly string[] | undefined;
  hidden?: readonly string[] | undefined;
  nowMs?: number | undefined;
}

interface ResolvedApiKeyContext {
  accounts: readonly UsageAccountRef[];
  parentHarnessByAccountId: ReadonlyMap<string, string>;
}

interface ApiKeyHarnessDescriptor {
  harness: "antigravity" | "claude";
  sourceId: string;
  label: string;
  brand: HarnessBrand;
  hasLocalReports: (
    local: readonly UsageReportEntry[],
    parentHarnessByAccountId: ReadonlyMap<string, string>,
  ) => boolean;
  matchReports: (
    local: readonly UsageReportEntry[],
    ctx: ResolvedApiKeyContext,
  ) => UsageReportEntry[];
}

const EXTRA_USAGE_LABEL = "extra usage";
const EXTRA_USAGE_KEY_ID = "extra_usage_monthly";
const EXTRA_USAGE_DETAIL_IDS = new Set(["extra_usage", "extra_usage_monthly"]);

function resolveApiKeyContext(ctx?: UsageApiKeyContext): ResolvedApiKeyContext {
  return {
    accounts: ctx?.accounts ?? registeredAlternateAccounts(),
    parentHarnessByAccountId: ctx?.parentHarnessByAccountId ?? registeredParentHarnessByAccountId(),
  };
}

export function isAntigravitySource(source: Pick<UsageReportEntry, "sourceId">): boolean {
  return source.sourceId.trim().toLowerCase() === ANTIGRAVITY_HARNESS_ID;
}

function isSourceFamilyReport(
  entry: UsageReportEntry,
  source: string,
  parentHarnessByAccountId: ReadonlyMap<string, string>,
): boolean {
  const src = entry.sourceId.trim().toLowerCase();
  return (
    src === source ||
    resolveParentHarness(src, parentHarnessByAccountId) === source ||
    src.startsWith(`${source}-`)
  );
}

function matchDefaultClaudeReport(
  reports: readonly UsageReportEntry[],
  ctx: ResolvedApiKeyContext,
): UsageReportEntry | null {
  const account = { id: CLAUDE_HARNESS_ID, parentHarnessId: CLAUDE_HARNESS_ID };
  return matchAccountUsageReport(reports, account, ctx.accounts, ctx.parentHarnessByAccountId);
}

const API_KEY_DESCRIPTORS: readonly ApiKeyHarnessDescriptor[] = [
  {
    harness: "antigravity",
    sourceId: ANTIGRAVITY_HARNESS_ID,
    label: "Antigravity",
    brand: "antigravity",
    hasLocalReports: (local) => local.some((entry) => isAntigravitySource(entry)),
    matchReports: (local) => local.filter((entry) => isAntigravitySource(entry)),
  },
  {
    harness: "claude",
    sourceId: CLAUDE_HARNESS_ID,
    label: "Claude",
    brand: resolveHarnessBrand(CLAUDE_HARNESS_ID),
    hasLocalReports: (local, parentHarnessByAccountId) =>
      local.some((entry) =>
        isSourceFamilyReport(entry, CLAUDE_HARNESS_ID, parentHarnessByAccountId),
      ),
    matchReports: (local, ctx) => {
      const matched = matchDefaultClaudeReport(local, ctx);
      return matched ? [matched] : [];
    },
  },
];

function resolveApiKeyTargets(
  reports: readonly UsageReportEntry[],
  activeKeys: { antigravity?: boolean; claude?: boolean },
  ctx?: UsageApiKeyContext,
): ApiKeyTarget[] {
  const local = reports.filter((entry) => !entry.hostId && !entry.unresolved);
  const resolvedCtx = resolveApiKeyContext(ctx);
  const targets: ApiKeyTarget[] = [];
  for (const descriptor of API_KEY_DESCRIPTORS) {
    if (!activeKeys[descriptor.harness]) continue;
    targets.push({
      harness: descriptor.harness,
      sourceId: descriptor.sourceId,
      label: descriptor.label,
      brand: descriptor.brand,
      hasLocalReports: descriptor.hasLocalReports(local, resolvedCtx.parentHarnessByAccountId),
      reportIds: descriptor.matchReports(local, resolvedCtx).map((entry) => entry.id),
    });
  }
  return targets;
}

export function findDefaultClaudeUsageReport(
  reports: readonly UsageReportEntry[],
  accounts?: readonly UsageAccountRef[],
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): UsageReportEntry | null {
  return matchDefaultClaudeReport(
    reports.filter((entry) => !entry.unresolved),
    resolveApiKeyContext({ accounts, parentHarnessByAccountId }),
  );
}

export interface SelectedUnresolvedUsage {
  attention: UsageReportEntry[];
  attentionAll: UsageReportEntry[];
  notReporting: UsageReportEntry[];
}

export function selectUnresolvedUsageReports(
  reports: readonly UsageReportEntry[],
  hidden?: readonly string[] | ReadonlySet<string>,
): SelectedUnresolvedUsage {
  const unresolved = sortUsageReports(reports.filter(isUnresolvedUsageReport));
  const attentionAll = unresolved.filter((entry) => entry.unresolved?.tier === "attention");
  const attention = attentionAll.filter((entry) => !isUsageKeyHidden(hidden, entry.id));
  return {
    attention,
    attentionAll,
    notReporting: unresolved,
  };
}

export function resolveUsageHarnessId(
  entry: Pick<UsageReportEntry, "providerId" | "sourceId" | "unresolved">,
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): string {
  const raw = (entry.providerId ?? "").trim();
  const explicit = entry.unresolved?.harnessId?.trim();
  if (explicit) {
    if (!raw || raw.toLowerCase() === explicit.toLowerCase()) return explicit;
    return getAccountHarnessSpec(explicit) ? explicit : raw;
  }
  if (raw) {
    const parent = resolveParentHarness(raw, parentHarnessByAccountId);
    return parent && getAccountHarnessSpec(parent) ? parent : raw;
  }
  const source = entry.sourceId.trim();
  const parent = resolveParentHarness(source, parentHarnessByAccountId);
  return parent ?? source;
}

export function usageWindowPinKey(reportId: string, windowId: string): string {
  return `${reportId}/window/${windowId}`;
}

export function usageBalancePinKey(reportId: string, balanceId: string): string {
  return `${reportId}/balance/${balanceId}`;
}

export function usageApiKeyKey(reportId: string): string {
  return `${reportId}/api-key`;
}

function isUsageApiKeyPin(key: string): boolean {
  return key.endsWith("/api-key") && key.length > "/api-key".length;
}

function normalizeUsageMetricLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, " ");
}

export function usageExtraUsageHideKey(reportId: string): string {
  return usageBalancePinKey(reportId, EXTRA_USAGE_KEY_ID);
}

function balanceHideKey(reportId: string, balance: UsageReportBalance): string {
  return normalizeUsageMetricLabel(balance.label) === EXTRA_USAGE_LABEL
    ? usageExtraUsageHideKey(reportId)
    : usageBalancePinKey(reportId, balance.id);
}

function isExtraUsageDetail(detail: UsageReportDetail): boolean {
  return (
    normalizeUsageMetricLabel(detail.label) === EXTRA_USAGE_LABEL ||
    EXTRA_USAGE_DETAIL_IDS.has(detail.id.trim().toLowerCase())
  );
}

export function resolveUsageMetaRows(
  reportId: string,
  available: Pick<UsageReportAvailable, "balances" | "details"> | null | undefined,
): UsageMetaRow[] {
  if (!available) return [];
  const balances = available.balances ?? [];
  const visibleDetails = filterVisibleUsageDetails(available.details ?? []);
  const balanceLabels = new Set(
    balances.map((balance) => normalizeUsageMetricLabel(balance.label)),
  );

  const rows: UsageMetaRow[] = balances.map((balance) => ({
    id: `balance:${balance.id}`,
    kind: "balance",
    label: balance.label,
    value: formatUsageBalance(balance),
    pinKey: usageBalancePinKey(reportId, balance.id),
    hideKey: balanceHideKey(reportId, balance),
  }));

  for (const detail of visibleDetails) {
    const normalized = normalizeUsageMetricLabel(detail.label);
    if (balanceLabels.has(normalized)) continue;
    rows.push({
      id: `detail:${detail.id}`,
      kind: "detail",
      label: detail.label,
      value: detail.value,
      pinKey: null,
      hideKey: isExtraUsageDetail(detail) ? usageExtraUsageHideKey(reportId) : null,
    });
  }

  return rows;
}

export function isUsageKeyHidden(
  hidden: readonly string[] | ReadonlySet<string> | undefined,
  key: string,
): boolean {
  if (!hidden) return false;
  return "has" in hidden ? hidden.has(key) : hidden.includes(key);
}

function filterAvailableMetrics(
  reportId: string,
  available: UsageReportAvailable,
  hiddenSet: ReadonlySet<string>,
  hasApiKey: boolean,
): { available: UsageReportAvailable; empty: boolean } {
  const allVisibleWindows = filterVisibleUsageWindows(available.windows);
  const allBalances = available.balances ?? [];
  const allDetails = available.details ?? [];
  const allVisibleDetails = filterVisibleUsageDetails(allDetails);
  const balanceLabels = new Set(
    allBalances.map((balance) => normalizeUsageMetricLabel(balance.label)),
  );

  const activeWindows = available.windows.filter(
    (window) => !hiddenSet.has(usageWindowPinKey(reportId, window.id)),
  );
  const activeBalances = allBalances.filter(
    (balance) => !hiddenSet.has(balanceHideKey(reportId, balance)),
  );
  const hiddenBalanceLabels = new Set(
    allBalances
      .filter((balance) => hiddenSet.has(balanceHideKey(reportId, balance)))
      .map((balance) => normalizeUsageMetricLabel(balance.label)),
  );
  const activeDetails = allDetails.filter((detail) => {
    const normalized = normalizeUsageMetricLabel(detail.label);
    if (hiddenBalanceLabels.has(normalized)) return false;
    if (
      !balanceLabels.has(normalized) &&
      isExtraUsageDetail(detail) &&
      hiddenSet.has(usageExtraUsageHideKey(reportId))
    ) {
      return false;
    }
    return true;
  });

  const countStandaloneHideableDetails = (details: readonly UsageReportDetail[]) =>
    details.filter(
      (detail) =>
        !balanceLabels.has(normalizeUsageMetricLabel(detail.label)) && isExtraUsageDetail(detail),
    ).length;

  const apiKeyShown = hasApiKey && !hiddenSet.has(usageApiKeyKey(reportId));

  const totalMetrics =
    allVisibleWindows.length +
    allBalances.length +
    (hasApiKey ? 1 : 0) +
    countStandaloneHideableDetails(allVisibleDetails);

  const visibleActiveWindows = filterVisibleUsageWindows(activeWindows);
  const activeHideableDetails = countStandaloneHideableDetails(
    filterVisibleUsageDetails(activeDetails),
  );
  if (
    totalMetrics > 0 &&
    visibleActiveWindows.length === 0 &&
    activeBalances.length === 0 &&
    activeHideableDetails === 0 &&
    !apiKeyShown
  ) {
    return { available, empty: true };
  }

  const windowsChanged = activeWindows.length !== available.windows.length;
  const balancesChanged = activeBalances.length !== allBalances.length;
  const detailsChanged = activeDetails.length !== allDetails.length;
  if (!windowsChanged && !balancesChanged && !detailsChanged) {
    return { available, empty: false };
  }

  return {
    available: {
      ...available,
      windows: activeWindows,
      ...(available.balances ? { balances: activeBalances } : {}),
      ...(available.details ? { details: activeDetails } : {}),
    },
    empty: false,
  };
}

function resolveApiKeyReportIdSet(
  reports: readonly UsageReportEntry[],
  options: UsageApiKeyOptions,
): ReadonlySet<string> {
  const targets = resolveApiKeyTargets(
    reports,
    { antigravity: Boolean(options.hasAntigravityKey), claude: Boolean(options.hasClaudeKey) },
    options,
  );
  return new Set(targets.flatMap((target) => target.reportIds));
}

export function filterActiveUsageReports(
  reports: readonly UsageReportEntry[],
  hidden?: readonly string[],
  options: UsageApiKeyOptions = {},
): UsageReportEntry[] {
  const visible = filterVisibleUsageReports(reports);
  if (!hidden || hidden.length === 0) return visible;
  const hiddenSet = new Set(hidden);
  const active: UsageReportEntry[] = [];
  const apiKeyIds = resolveApiKeyReportIdSet(visible, options);

  for (const entry of visible) {
    if (hiddenSet.has(entry.id)) continue;
    const hasApiKey = apiKeyIds.has(entry.id);

    if (entry.report.status === "available") {
      const filtered = filterAvailableMetrics(entry.id, entry.report, hiddenSet, hasApiKey);
      if (filtered.empty) continue;
      active.push(
        filtered.available === entry.report ? entry : { ...entry, report: filtered.available },
      );
      continue;
    }

    if (entry.report.status === "error" && entry.lastSuccessful?.report) {
      const filtered = filterAvailableMetrics(
        entry.id,
        entry.lastSuccessful.report,
        hiddenSet,
        hasApiKey,
      );
      if (filtered.empty) continue;
      active.push(
        filtered.available === entry.lastSuccessful.report
          ? entry
          : {
              ...entry,
              lastSuccessful: { ...entry.lastSuccessful, report: filtered.available },
            },
      );
      continue;
    }

    active.push(entry);
  }

  return active;
}

interface ValidUsageWindow {
  window: UsageReportWindow;
  remainingPct: number;
}

function collectValidWindows(available: UsageReportAvailable): ValidUsageWindow[] {
  const valid: ValidUsageWindow[] = [];
  for (const window of available.windows) {
    const remainingPct = resolveWindowRemainingPct(window);
    if (remainingPct !== null) valid.push({ window, remainingPct });
  }
  return valid;
}

function pickDefaultWindows(valid: readonly ValidUsageWindow[]): ValidUsageWindow[] {
  const summary = valid.filter((item) => item.window.summary === true);
  return summary.length > 0 ? summary : valid.slice(0, 1);
}

export function orderUsageReports(
  reports: readonly UsageReportEntry[],
  order?: readonly string[],
): UsageReportEntry[] {
  const sorted = sortUsageReports(reports);
  if (!order || order.length === 0) return sorted;
  const rank = new Map(order.map((id, index) => [id, index]));
  return sorted
    .slice()
    .sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length));
}

export function defaultUsagePins(
  reports: readonly UsageReportEntry[],
  options: UsageApiKeyOptions = {},
): string[] {
  const pins: string[] = [];
  const visible = new Set(filterVisibleUsageReports(reports));
  const apiKeyIds = resolveApiKeyReportIdSet(reports, options);
  for (const entry of sortUsageReports(reports)) {
    const available = getEffectiveAvailableReport(entry);
    if (available && visible.has(entry)) {
      for (const { window } of pickDefaultWindows(collectValidWindows(available))) {
        pins.push(usageWindowPinKey(entry.id, window.id));
      }
    }
    if (apiKeyIds.has(entry.id)) pins.push(usageApiKeyKey(entry.id));
  }
  return pins;
}

function isLocalReportIdOf(reportId: string, source: string): boolean {
  const clean = reportId.trim().toLowerCase();
  return !clean.includes("@") && clean.split(":")[0] === source;
}

function isUnresolvedReportId(reportId: string): boolean {
  const marker = ":__unresolved__";
  const index = reportId.indexOf(marker);
  if (index <= 0) return false;
  const tail = reportId.slice(index + marker.length);
  return tail === "" || tail.startsWith(":");
}

function allowsUnreportedSourceApiKey(
  hidden: ReadonlySet<string>,
  unpinned: ReadonlySet<string> | undefined,
  source: string,
): boolean {
  const matches = (key: string, allowSection: boolean) => {
    const reportId = key.split("/")[0] ?? "";
    if (isUnresolvedReportId(reportId)) return false;
    if (key !== usageApiKeyKey(reportId) && (!allowSection || key !== reportId)) return false;
    return isLocalReportIdOf(reportId, source);
  };
  for (const key of hidden) if (matches(key, true)) return false;
  if (unpinned) {
    for (const key of unpinned) if (matches(key, false)) return false;
  }
  return true;
}

export function resolveEffectiveUsagePins(
  reports: readonly UsageReportEntry[],
  pins: readonly string[] | undefined,
  unpinned: readonly string[] | undefined,
  options: UsageApiKeyOptions = {},
): string[] {
  const unpinnedSet = new Set(unpinned ?? []);
  if (pins === undefined) {
    return defaultUsagePins(reports, options).filter((key) => !unpinnedSet.has(key));
  }
  const effective = new Set(pins);
  for (const id of resolveApiKeyReportIdSet(reports, options)) {
    const key = usageApiKeyKey(id);
    if (!unpinnedSet.has(key)) effective.add(key);
  }
  return [...effective];
}

export function selectSidebarApiKeyEntries(
  reports: readonly UsageReportEntry[],
  pinned: ReadonlySet<string>,
  hidden: ReadonlySet<string>,
  options: SidebarApiKeyOptions,
): SidebarApiKeyEntry[] {
  const resolvedCtx = resolveApiKeyContext(options);
  const result: SidebarApiKeyEntry[] = [];
  for (const target of resolveApiKeyTargets(reports, options, resolvedCtx)) {
    if (!target.hasLocalReports) {
      if (allowsUnreportedSourceApiKey(hidden, options.unpinned, target.sourceId)) {
        result.push({
          harness: target.harness,
          reportId: target.sourceId,
          brand: target.brand,
          label: target.label,
        });
      }
      continue;
    }
    for (const reportId of target.reportIds) {
      const pinKey = usageApiKeyKey(reportId);
      if (
        !hidden.has(reportId) &&
        !hidden.has(pinKey) &&
        pinned.has(pinKey) &&
        !options.unpinned?.has(pinKey)
      ) {
        result.push({
          harness: target.harness,
          reportId,
          brand: target.brand,
          label: target.label,
        });
      }
    }
  }
  return result;
}

export function formatSidebarApiKeyNote(entries: readonly SidebarApiKeyEntry[]): string | null {
  const labels = API_KEY_DESCRIPTORS.filter(({ harness }) =>
    entries.some((entry) => entry.harness === harness),
  ).map(({ label }) => label);
  return labels.length > 0 ? `${labels.join(", ")} on API key` : null;
}

export function setUsagePin(
  pins: readonly string[] | undefined,
  defaults: readonly string[],
  key: string,
  pinned: boolean,
): string[] {
  const current = (pins ?? defaults).filter((pin) => pin !== key);
  return pinned ? [...current, key] : current;
}

export function setUsageUnpinned(
  unpinned: readonly string[] | undefined,
  key: string,
  pinned: boolean,
): string[] | undefined {
  if (!isUsageApiKeyPin(key)) {
    return unpinned && unpinned.length > 0 ? [...unpinned] : undefined;
  }
  const current = (unpinned ?? []).filter((item) => item !== key);
  const next = pinned ? current : [...current, key];
  return next.length > 0 ? next : undefined;
}

export function reorderUsageSource(
  order: readonly string[] | undefined,
  reports: readonly UsageReportEntry[],
  reportId: string,
  toIndex: number,
): string[] {
  const ids = orderUsageReports(reports, order).map((entry) => entry.id);
  const from = ids.indexOf(reportId);
  if (from === -1 || ids.length < 2) return [...(order ?? [])];
  const target = Math.max(0, Math.min(ids.length - 1, Math.trunc(toIndex)));
  if (target === from) return [...(order ?? [])];
  const anchor = ids[target];
  if (anchor === undefined) return [...(order ?? [])];
  const next = [...new Set([...(order ?? []), ...ids])].filter((id) => id !== reportId);
  next.splice(next.indexOf(anchor) + (target > from ? 1 : 0), 0, reportId);
  return next;
}

export function moveUsageSource(
  order: readonly string[] | undefined,
  reports: readonly UsageReportEntry[],
  reportId: string,
  delta: -1 | 1,
): string[] {
  const ids = orderUsageReports(reports, order).map((entry) => entry.id);
  const from = ids.indexOf(reportId);
  const target = from + delta;
  if (from === -1 || target < 0 || target >= ids.length) return [...(order ?? [])];
  return reorderUsageSource(order, reports, reportId, target);
}

export function selectSidebarUsageSources(
  reports: readonly UsageReportEntry[],
  prefs: UsagePrefs = {},
): SidebarUsageSource[] {
  const visible = orderUsageReports(filterVisibleUsageReports(reports), prefs.order);
  const pinned = prefs.pins ? new Set(prefs.pins) : null;
  const hidden = prefs.hidden && prefs.hidden.length > 0 ? new Set(prefs.hidden) : null;
  const sources: SidebarUsageSource[] = [];
  const counts = countUsageReportsBySource(
    visible,
    prefs.parentHarnessByAccountId ?? registeredParentHarnessByAccountId(),
  );

  for (const entry of visible) {
    if (hidden?.has(entry.id)) continue;
    const available = getEffectiveAvailableReport(entry);
    if (!available) continue;

    const validWindows = collectValidWindows(available);
    const selectedWindows = pinned
      ? validWindows.filter(({ window }) => pinned.has(usageWindowPinKey(entry.id, window.id)))
      : pickDefaultWindows(validWindows);
    const windows = hidden
      ? selectedWindows.filter(({ window }) => !hidden.has(usageWindowPinKey(entry.id, window.id)))
      : selectedWindows;
    const balances = pinned
      ? (available.balances ?? []).filter((balance) => {
          const pinKey = usageBalancePinKey(entry.id, balance.id);
          return pinned.has(pinKey) && !hidden?.has(balanceHideKey(entry.id, balance));
        })
      : [];

    const sourceLabel = formatHarnessLabel(
      entry.sourceId,
      entry.sourceLabel,
      prefs.parentHarnessByAccountId,
    );
    const accountBadge = resolveUsageSectionIdentity(
      entry,
      counts,
      prefs.accounts,
      prefs.parentHarnessByAccountId,
    ).accountBadge;
    const qualifier = [accountBadge, entry.hostLabel?.trim() || null].filter(Boolean).join(", ");
    const accountSourceLabel = qualifier ? `${sourceLabel} (${qualifier})` : sourceLabel;

    const values: SidebarUsageValue[] = windows.map(({ window, remainingPct }) => {
      const title = formatUsageWindowLabel(window.label);
      const pace = resolveWindowPace(window, prefs.nowMs ?? Number.NaN);
      const runOut = pace.runOutLabel;
      const status = runOut ? `, ${runOut.charAt(0).toLowerCase()}${runOut.slice(1)}` : "";
      return {
        valueText: `${remainingPct}%`,
        detailLabel: `${accountSourceLabel}, ${title} (${remainingPct}% remaining${status})`,
      };
    });
    for (const balance of balances) {
      values.push({
        valueText: formatUsageBalanceShort(balance) ?? "–",
        detailLabel: `${accountSourceLabel}, ${balance.label} (${formatUsageBalance(balance)})`,
      });
    }
    if (values.length === 0) continue;

    sources.push({
      id: entry.id,
      sourceId: entry.sourceId,
      label: sourceLabel,
      brand: resolveHarnessBrand(entry.sourceId, prefs.parentHarnessByAccountId),
      icon: entry.icon ?? null,
      hasError: entry.report.status === "error",
      values,
    });
  }

  return sources;
}

export function formatSidebarUsageTooltip(
  sources: readonly SidebarUsageSource[],
  note: string | null = null,
): string {
  const parts = sources.flatMap((source) => source.values.map((val) => val.detailLabel));
  if (note) parts.push(note);
  if (parts.length === 0) return "Usage";
  const suffix = sources.some((source) => source.hasError) ? ", refresh failed" : "";
  return `Usage: ${parts.join(", ")}${suffix}`;
}

function isUsageKeyPinned(state: SidebarState, key: string, defaults: readonly string[]): boolean {
  if (isUsageApiKeyPin(key) && state.usageUnpinned?.includes(key)) return false;
  if (state.usagePins === undefined) return defaults.includes(key);
  if (state.usagePins.includes(key)) return true;
  return isUsageApiKeyPin(key) && defaults.includes(key);
}

export function applyUsagePin(state: SidebarState, input: UsagePinIntent): SidebarState {
  const base = input.unhideKey ? setUsageHidden(state, input.unhideKey, false) : state;
  const usagePins = setUsagePin(base.usagePins, input.defaults, input.key, input.pinned);
  const usageUnpinned = setUsageUnpinned(base.usageUnpinned, input.key, input.pinned);
  if (usageUnpinned) return { ...base, usagePins, usageUnpinned };
  const { usageUnpinned: _, ...rest } = base;
  return { ...rest, usagePins };
}

export function applyUsageReorder(state: SidebarState, input: UsageReorderIntent): SidebarState {
  const ids = orderUsageReports(input.reports, state.usageOrder).map((entry) => entry.id);
  if (!ids.includes(input.reportId)) return state;
  const next = [...new Set([...(state.usageOrder ?? []), ...ids])].filter(
    (id) => id !== input.reportId,
  );
  const anchorIndex = next.indexOf(input.anchorId);
  if (anchorIndex === -1) {
    return {
      ...state,
      usageOrder: reorderUsageSource(
        state.usageOrder,
        input.reports,
        input.reportId,
        input.fallbackIndex,
      ),
    };
  }
  next.splice(anchorIndex + (input.placement === "after" ? 1 : 0), 0, input.reportId);
  return { ...state, usageOrder: next };
}

export function toggleUsagePin(
  sidebar: UsagePrefsSidebar,
  key: string,
  defaults: readonly string[],
  nextPinned?: boolean,
  hideKey?: string | null,
): void {
  const pinned = nextPinned ?? !isUsageKeyPinned(sidebar.state(), key, defaults);
  const cleanHideKey = pinned ? hideKey?.trim() || null : null;
  sidebar.setUsagePinned({ key, defaults, pinned, unhideKey: cleanHideKey });
}

export function reorderUsageReport(
  sidebar: UsagePrefsSidebar,
  reportId: string,
  toIndex: number,
  reports: readonly UsageReportEntry[],
): void {
  const initialIds = orderUsageReports(reports, sidebar.state().usageOrder).map(
    (entry) => entry.id,
  );
  const from = initialIds.indexOf(reportId);
  if (from === -1 || initialIds.length < 2) return;
  const target = Math.max(0, Math.min(initialIds.length - 1, Math.trunc(toIndex)));
  if (target === from) return;
  const anchorId = initialIds[target];
  if (anchorId === undefined) return;
  sidebar.reorderUsage({
    reportId,
    anchorId,
    placement: target > from ? "after" : "before",
    fallbackIndex: target,
    reports,
  });
}

export function moveUsageReport(
  sidebar: UsagePrefsSidebar,
  reportId: string,
  delta: -1 | 1,
  reports: readonly UsageReportEntry[],
): void {
  const initialIds = orderUsageReports(reports, sidebar.state().usageOrder).map(
    (entry) => entry.id,
  );
  const from = initialIds.indexOf(reportId);
  const target = from + delta;
  if (from === -1 || target < 0 || target >= initialIds.length) return;
  reorderUsageReport(sidebar, reportId, target, reports);
}

export function toggleUsageHidden(sidebar: UsagePrefsSidebar, key: string): void {
  const clean = key.trim();
  if (!clean) return;
  const hidden = !(sidebar.state().usageHidden ?? []).includes(clean);
  sidebar.setUsageHidden(clean, hidden);
}
