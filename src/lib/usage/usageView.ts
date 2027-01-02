import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import type { buildParentHarnessByAccountId } from "../harnesses/accountRegistry";
import {
  formatAccountLabel,
  formatHarnessLabel,
  resolveHarnessBrand,
  resolveParentHarness,
  type HarnessBrand,
} from "../harnesses/models";
import { resolveUsageSectionIdentity, type UsageAccountRef } from "./usageIdentity";
import { isAntigravitySource, resolveUsageHarnessId } from "./usagePrefs";
import { asHostId, type HostId } from "../daemon/hostRef";
import type { UsageReportEntry } from "./usageReconcile";

export interface UnresolvedUsageIdentity {
  harnessId: string;
  harnessLabel: string;
  brand: HarnessBrand;
  accountBadge: string | null;
  hostLabel: string | null;
  accessibleLabel: string;
}

export interface UsageDragGhostModel {
  rect: { width: number; height: number };
  brand: HarnessBrand;
  sourceLabel: string;
  accountBadge: string | null;
  hostId: HostId | null;
  hostLabel: string | null;
  icon: UsageReportEntry["icon"];
  accessibleLabel: string;
}

export function formatUsageAccessibleLabel(
  harnessLabel: string,
  accountBadge: string | null,
  hostLabel: string | null,
): string {
  return [harnessLabel, accountBadge, hostLabel].filter(Boolean).join(" ");
}

export function resolveUnresolvedUsageIdentity(
  entry: UsageReportEntry,
  parentHarnessByAccountId: ReturnType<typeof buildParentHarnessByAccountId>,
): UnresolvedUsageIdentity {
  const harnessId = resolveUsageHarnessId(entry, parentHarnessByAccountId);
  const baseId = entry.unresolved?.harnessId?.trim() || harnessId;
  const harnessLabel = formatHarnessLabel(baseId, entry.sourceLabel, parentHarnessByAccountId);
  const brand = resolveHarnessBrand(baseId, parentHarnessByAccountId);
  const rawProvider = (entry.providerId ?? "").trim().toLowerCase();
  const baseHarness = baseId.trim().toLowerCase();
  const parent = entry.hostId
    ? rawProvider && rawProvider !== baseHarness
      ? baseHarness
      : null
    : (resolveParentHarness(rawProvider, parentHarnessByAccountId) ??
      (rawProvider && rawProvider !== baseHarness ? baseHarness : null));
  const accountBadge =
    parent && rawProvider !== parent
      ? formatAccountLabel(
          rawProvider,
          entry.account.label ?? null,
          parent,
          parentHarnessByAccountId,
        )
      : entry.account.label?.trim() || null;
  const hostLabel = entry.hostLabel?.trim() || null;
  const accessibleLabel = formatUsageAccessibleLabel(harnessLabel, accountBadge, hostLabel);
  return { harnessId, harnessLabel, brand, accountBadge, hostLabel, accessibleLabel };
}

export function resolveUsageApiKeyKind(
  entry: UsageReportEntry,
  options: {
    hasAntigravityKey: boolean;
    hasClaudeKey: boolean;
    personalClaudeReportId: string | null;
  },
): ApiKeyHarness | null {
  if (options.hasAntigravityKey && !entry.hostId && isAntigravitySource(entry)) {
    return "antigravity";
  }
  if (options.hasClaudeKey && entry.id === options.personalClaudeReportId) {
    return "claude";
  }
  return null;
}

export function resolveUsageDragGhost(
  activeDrag: { id: string; rect: { width: number; height: number } } | null,
  visibleReports: readonly UsageReportEntry[],
  sourceCounts: ReadonlyMap<string, number>,
  alternateAccounts: readonly UsageAccountRef[],
  parentHarnessByAccountId: ReturnType<typeof buildParentHarnessByAccountId>,
): UsageDragGhostModel | null {
  if (!activeDrag) return null;
  const entry = visibleReports.find((item) => item.id === activeDrag.id);
  if (!entry) return null;
  const sectionIdentity = resolveUsageSectionIdentity(
    entry,
    sourceCounts,
    alternateAccounts,
    parentHarnessByAccountId,
  );
  const hostLabel = entry.hostLabel?.trim() || null;
  return {
    rect: activeDrag.rect,
    brand: sectionIdentity.brand,
    sourceLabel: sectionIdentity.harnessLabel,
    accountBadge: sectionIdentity.accountBadge,
    hostId: entry.hostId ? asHostId(entry.hostId) : null,
    hostLabel,
    icon: entry.icon,
    accessibleLabel: formatUsageAccessibleLabel(
      sectionIdentity.harnessLabel,
      sectionIdentity.accountBadge,
      hostLabel,
    ),
  };
}
