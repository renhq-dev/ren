import type { SidebarState } from "@ren/protocol/ren/sidebar";
import { registeredParentHarnessByAccountId } from "../harnesses/accountRegistry";
import { formatHarnessLabel, resolveHarnessBrand, type HarnessBrand } from "../harnesses/models";
import { i18n, t } from "../i18n/runtime";
import {
  formatUsageBalance,
  formatUsageBalanceShort,
  formatUsageWindowLabel,
  resolveWindowPace,
} from "./usageFormat";
import { countUsageReportsBySource, resolveUsageSectionIdentity } from "./usageIdentity";
import {
  API_KEY_DESCRIPTORS,
  balanceHideKey,
  collectValidWindows,
  defaultUsagePins,
  isUsageApiKeyPin,
  orderUsageReports,
  pickDefaultWindows,
  resolveApiKeyContext,
  resolveApiKeyReportIdSet,
  resolveApiKeyTargets,
  usageApiKeyKey,
  usageBalancePinKey,
  usageWindowPinKey,
  type UsageApiKeyContext,
  type UsageApiKeyOptions,
} from "./usagePrefs";
import {
  filterVisibleUsageReports,
  getEffectiveAvailableReport,
  type UsageReportEntry,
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
  displayedIds?: readonly string[] | undefined;
}

type UsagePrefsSidebar = {
  state: () => SidebarState;
  setUsagePinned: (input: UsagePinIntent) => void;
  reorderUsage: (input: UsageReorderIntent) => void;
  setUsageHidden: (key: string, hidden: boolean) => void;
};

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
  return labels.length > 0
    ? t("usage.sidebar.onApiKey", {
        labels: i18n().format.list(labels, { type: "unit", style: "short" }),
      })
    : null;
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
  displayedIds?: readonly string[],
): string[] {
  const ids =
    displayedIds && displayedIds.length > 0
      ? [...displayedIds]
      : orderUsageReports(reports, order).map((entry) => entry.id);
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
  displayedIds?: readonly string[],
): string[] {
  const ids =
    displayedIds && displayedIds.length > 0
      ? [...displayedIds]
      : orderUsageReports(reports, order).map((entry) => entry.id);
  const from = ids.indexOf(reportId);
  const target = from + delta;
  if (from === -1 || target < 0 || target >= ids.length) return [...(order ?? [])];
  return reorderUsageSource(order, reports, reportId, target, ids);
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
    const qualifierParts = [accountBadge, entry.hostLabel?.trim() || null].filter(
      (part): part is string => Boolean(part),
    );
    const qualifier =
      qualifierParts.length > 0
        ? i18n().format.list(qualifierParts, { type: "unit", style: "short" })
        : "";
    const accountSourceLabel = qualifier
      ? t("usage.sidebar.sourceWithQualifier", { source: sourceLabel, qualifier })
      : sourceLabel;

    const values: SidebarUsageValue[] = windows.map(({ window, remainingPct }) => {
      const title = formatUsageWindowLabel(window.label);
      const pace = resolveWindowPace(window, prefs.nowMs ?? Number.NaN);
      const runOut = pace.runOutLabel;
      const paceStatus = runOut ? `${runOut.charAt(0).toLowerCase()}${runOut.slice(1)}` : null;
      return {
        valueText: `${remainingPct}%`,
        detailLabel: paceStatus
          ? t("usage.sidebar.windowDetailWithStatus", {
              source: accountSourceLabel,
              window: title,
              percent: remainingPct,
              status: paceStatus,
            })
          : t("usage.sidebar.windowDetail", {
              source: accountSourceLabel,
              window: title,
              percent: remainingPct,
            }),
      };
    });
    for (const balance of balances) {
      values.push({
        valueText: formatUsageBalanceShort(balance) ?? "–",
        detailLabel: t("usage.sidebar.balanceDetail", {
          source: accountSourceLabel,
          label: balance.label,
          value: formatUsageBalance(balance),
        }),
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
  if (parts.length === 0) return t("usage.sidebar.tooltipEmpty");
  const details = i18n().format.list(parts, { type: "unit", style: "short" });
  return sources.some((source) => source.hasError)
    ? t("usage.sidebar.tooltipWithError", { details })
    : t("usage.sidebar.tooltip", { details });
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
  const ids =
    input.displayedIds && input.displayedIds.length > 0
      ? [...input.displayedIds]
      : orderUsageReports(input.reports, state.usageOrder).map((entry) => entry.id);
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
        ids,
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
  displayedIds?: readonly string[],
): void {
  const initialIds =
    displayedIds && displayedIds.length > 0
      ? [...displayedIds]
      : orderUsageReports(reports, sidebar.state().usageOrder).map((entry) => entry.id);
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
    displayedIds: initialIds,
  });
}

export function moveUsageReport(
  sidebar: UsagePrefsSidebar,
  reportId: string,
  delta: -1 | 1,
  reports: readonly UsageReportEntry[],
  displayedIds?: readonly string[],
): void {
  const initialIds =
    displayedIds && displayedIds.length > 0
      ? [...displayedIds]
      : orderUsageReports(reports, sidebar.state().usageOrder).map((entry) => entry.id);
  const from = initialIds.indexOf(reportId);
  const target = from + delta;
  if (from === -1 || target < 0 || target >= initialIds.length) return;
  reorderUsageReport(sidebar, reportId, target, reports, initialIds);
}

export function toggleUsageHidden(
  sidebar: UsagePrefsSidebar,
  key: string,
  nextHidden?: boolean,
): void {
  const clean = key.trim();
  if (!clean) return;
  const hidden = nextHidden ?? !(sidebar.state().usageHidden ?? []).includes(clean);
  sidebar.setUsageHidden(clean, hidden);
}
