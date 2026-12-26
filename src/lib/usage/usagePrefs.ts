import {
  registeredAlternateAccounts,
  registeredParentHarnessByAccountId,
} from "../harnesses/accountRegistry";
import { getAccountHarnessSpec } from "../harnesses/harnessAccounts";
import { resolveHarnessBrand, resolveParentHarness, type HarnessBrand } from "../harnesses/models";
import { ANTIGRAVITY_HARNESS_ID, CLAUDE_HARNESS_ID } from "./apiKeyFallback";
import {
  filterVisibleUsageDetails,
  filterVisibleUsageWindows,
  formatUsageBalance,
  resolveWindowRemainingPct,
} from "./usageFormat";
import { matchAccountUsageReport, type UsageAccountRef } from "./usageIdentity";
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

interface UsageMetaRow {
  id: string;
  kind: "balance" | "detail";
  label: string;
  value: string;
  pinKey: string | null;
  hideKey: string | null;
}

export interface UsageApiKeyContext {
  accounts?: readonly UsageAccountRef[] | undefined;
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
}

export interface UsageApiKeyOptions extends UsageApiKeyContext {
  hasAntigravityKey?: boolean;
  hasClaudeKey?: boolean;
}

export interface ApiKeyTarget {
  harness: "antigravity" | "claude";
  sourceId: string;
  label: string;
  brand: HarnessBrand;
  hasLocalReports: boolean;
  reportIds: string[];
}

export interface ResolvedApiKeyContext {
  accounts: readonly UsageAccountRef[];
  parentHarnessByAccountId: ReadonlyMap<string, string>;
}

export interface ApiKeyHarnessDescriptor {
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

export function resolveApiKeyContext(ctx?: UsageApiKeyContext): ResolvedApiKeyContext {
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

export const API_KEY_DESCRIPTORS: readonly ApiKeyHarnessDescriptor[] = [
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

export function resolveApiKeyTargets(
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

export function isUsageApiKeyPin(key: string): boolean {
  return key.endsWith("/api-key") && key.length > "/api-key".length;
}

function normalizeUsageMetricLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, " ");
}

export function usageExtraUsageHideKey(reportId: string): string {
  return usageBalancePinKey(reportId, EXTRA_USAGE_KEY_ID);
}

export function balanceHideKey(reportId: string, balance: UsageReportBalance): string {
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

export function resolveApiKeyReportIdSet(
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

export function filterHiddenUsageReports(
  visible: readonly UsageReportEntry[],
  hidden?: readonly string[],
  options: UsageApiKeyOptions & { keepIds?: ReadonlySet<string> | undefined } = {},
): UsageReportEntry[] {
  if (!hidden || hidden.length === 0) return [...visible];
  const hiddenSet = new Set(hidden);
  const keepIds = options.keepIds;
  const active: UsageReportEntry[] = [];
  const apiKeyIds = resolveApiKeyReportIdSet(visible, options);

  for (const entry of visible) {
    const keep = keepIds?.has(entry.id) ?? false;
    if (hiddenSet.has(entry.id) && !keep) continue;
    const hasApiKey = apiKeyIds.has(entry.id);

    if (entry.report.status === "available") {
      const filtered = filterAvailableMetrics(entry.id, entry.report, hiddenSet, hasApiKey);
      if (filtered.empty) {
        if (keep) {
          active.push({
            ...entry,
            report: { ...entry.report, windows: [], balances: [], details: [] },
          });
        }
        continue;
      }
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
      if (filtered.empty) {
        if (keep) {
          active.push({
            ...entry,
            lastSuccessful: {
              ...entry.lastSuccessful,
              report: {
                ...entry.lastSuccessful.report,
                windows: [],
                balances: [],
                details: [],
              },
            },
          });
        }
        continue;
      }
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

export function filterActiveUsageReports(
  reports: readonly UsageReportEntry[],
  hidden?: readonly string[],
  options: UsageApiKeyOptions = {},
): UsageReportEntry[] {
  return filterHiddenUsageReports(filterVisibleUsageReports(reports), hidden, options);
}

export interface ValidUsageWindow {
  window: UsageReportWindow;
  remainingPct: number;
}

export function collectValidWindows(available: UsageReportAvailable): ValidUsageWindow[] {
  const valid: ValidUsageWindow[] = [];
  for (const window of available.windows) {
    const remainingPct = resolveWindowRemainingPct(window);
    if (remainingPct !== null) valid.push({ window, remainingPct });
  }
  return valid;
}

export function pickDefaultWindows(valid: readonly ValidUsageWindow[]): ValidUsageWindow[] {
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
  return sorted.sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length));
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
