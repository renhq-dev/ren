import {
  registeredAlternateAccounts,
  registeredParentHarnessByAccountId,
  resolveAccountTag,
} from "../harnesses/accountRegistry";
import {
  formatAccountLabel,
  formatHarnessLabel,
  resolveHarnessBrand,
  resolveParentHarness,
  type HarnessBrand,
} from "../harnesses/models";
import { t } from "../i18n/runtime";
import type { UsageReportEntry } from "./usageReconcile";

export interface UsageAccountRef {
  id: string;
  parentHarnessId: string;
  label: string;
  enabled?: boolean;
}

interface UsageSectionIdentity {
  harnessLabel: string;
  accountBadge: string | null;
  accountTooltip: string | null;
  brand: HarnessBrand;
}

const normalizeId = (id: string | null | undefined) => (id ?? "").trim().toLowerCase();

export function countUsageReportsBySource(
  reports: readonly UsageReportEntry[],
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of reports) {
    const clean = normalizeId(entry.sourceId);
    const key = resolveParentHarness(clean, parentHarnessByAccountId) ?? clean;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function hasSiblingAccounts(
  parent: string,
  accounts: readonly UsageAccountRef[],
  parentHarnessByAccountId: ReadonlyMap<string, string> | undefined,
): boolean {
  return (
    accounts.some((account) => normalizeId(account.parentHarnessId) === parent) ||
    [...(parentHarnessByAccountId?.values() ?? [])].some((value) => normalizeId(value) === parent)
  );
}

export function matchAccountUsageReport(
  reports: readonly UsageReportEntry[],
  account: Pick<UsageAccountRef, "id" | "parentHarnessId">,
  accounts: readonly UsageAccountRef[] = [],
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
): UsageReportEntry | null {
  const id = normalizeId(account.id);
  const parent = normalizeId(account.parentHarnessId);
  const local = reports.filter((entry) => {
    const source = normalizeId(entry.sourceId);
    return (
      !entry.hostId &&
      (source === parent || resolveParentHarness(source, parentHarnessByAccountId) === parent)
    );
  });
  const tagged = local.filter((entry) => normalizeId(entry.providerId) === id);
  if (tagged.length > 0) return tagged.length === 1 ? (tagged[0] ?? null) : null;
  if (id === parent && hasSiblingAccounts(parent, accounts, parentHarnessByAccountId)) return null;
  const untagged = local.filter((entry) => !entry.providerId && normalizeId(entry.sourceId) === id);
  return untagged.length === 1 ? (untagged[0] ?? null) : null;
}

export function resolveUsageSectionIdentity(
  entry: UsageReportEntry,
  sourceCounts: ReadonlyMap<string, number>,
  accounts: readonly UsageAccountRef[] = registeredAlternateAccounts(),
  parentHarnessByAccountId: ReadonlyMap<string, string> = registeredParentHarnessByAccountId(),
): UsageSectionIdentity {
  const source = normalizeId(entry.sourceId);
  const sourceParent = resolveParentHarness(source, parentHarnessByAccountId);
  const parent = sourceParent ?? source;
  const harnessId = entry.hostId ? "" : normalizeId(entry.providerId);
  const owner = harnessId || source;
  const accountLabel = entry.account.label?.trim() || null;

  const resolveBadge = (): string | null => {
    if (owner !== parent && resolveParentHarness(owner, parentHarnessByAccountId) === parent) {
      const label = accounts.find((account) => normalizeId(account.id) === owner)?.label ?? null;
      return formatAccountLabel(owner, label, parent, parentHarnessByAccountId);
    }
    const tag = harnessId === parent ? resolveAccountTag(parent, accounts) : null;
    if (tag) return tag;
    return (sourceCounts.get(parent) ?? 1) > 1 ? accountLabel || t("usage.account.default") : null;
  };

  const accountBadge = resolveBadge();
  return {
    harnessLabel: sourceParent
      ? formatHarnessLabel(sourceParent)
      : formatHarnessLabel(source, entry.sourceLabel, parentHarnessByAccountId),
    accountBadge,
    accountTooltip:
      accountBadge && accountLabel?.toLowerCase() !== accountBadge.toLowerCase()
        ? accountLabel
        : null,
    brand: resolveHarnessBrand(source, parentHarnessByAccountId),
  };
}
