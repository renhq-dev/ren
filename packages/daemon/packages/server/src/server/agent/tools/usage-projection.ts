import type { z } from "zod";
import type { Logger } from "pino";
import { CompactUsageReportSchema, type AgentProfile, type ProfileUsage } from "@ren/protocol/messages";
import type { TargetUsageReport } from "../../plugins/usage-sources/index.js";
import type { PluginService } from "../../plugins/index.js";
import type { ProviderSnapshotManager } from "../provider-snapshot-manager.js";

export type ResolveTargetUsageReports = (
  targets: { provider: string; model?: string }[],
) => Promise<TargetUsageReport[][]>;

export function targetUsageResolver(
  manager: ProviderSnapshotManager,
  resolve: PluginService["resolveTargetUsageReports"],
  logger: Logger,
): ResolveTargetUsageReports {
  return (targets) => {
    const scopes = targets.map((target) =>
      manager.resolveTargetUsageScope(target).catch((err) => {
        logger.warn({ err, provider: target.provider }, "Failed to resolve target usage scope");
        return null;
      }),
    );
    return resolve(scopes, { maxWaitMs: 1500 });
  };
}

export async function resolveProfileUsage(
  profiles: AgentProfile[],
  resolve: ResolveTargetUsageReports | undefined,
  logger: Logger,
): Promise<ProfileUsage | undefined> {
  if (!resolve || !profiles.length) return;
  try {
    const reports = await resolve(profiles.map(({ provider, model }) => ({ provider, model })));
    const usage: ProfileUsage["usage"] = {};
    const usageReportIds = reports.map((entries) =>
      entries.map((entry) => {
        usage[entry.id] = projectCompactUsageReport(entry);
        return entry.id;
      }),
    );
    if (Object.keys(usage).length) return { usage, usageReportIds };
  } catch (error) {
    logger.warn({ err: error }, "Failed to resolve profile usage");
  }
}

export function projectProfiles(profiles: AgentProfile[], matches?: ProfileUsage) {
  if (!matches) return { profiles };
  return {
    usage: matches.usage,
    profiles: profiles.map((profile, index) => {
      const usageReportIds = matches.usageReportIds[index];
      return usageReportIds?.length ? { ...profile, usageReportIds } : profile;
    }),
  };
}

export function projectCompactUsageReport(
  report: TargetUsageReport,
): z.infer<typeof CompactUsageReportSchema> {
  if (report.status === "pending") return compact(report);
  const { entry, stale } = report;
  const outcome = entry.report;
  const available = outcome.status === "available" ? outcome : entry.lastSuccessful?.report;
  const error = outcome.status === "error" ? outcome.error : undefined;
  const retryAt = outcome.status === "error" ? outcome.retryAt : undefined;
  const problem = outcome.status === "unavailable" ? outcome.problem : undefined;
  const balances = available?.balances?.length ? available.balances : undefined;
  const details = available?.details?.length ? available.details : undefined;
  return compact({
    sourceId: entry.sourceId,
    sourceLabel: entry.sourceLabel,
    account: entry.account.label,
    refresh: entry.refresh,
    status: outcome.status,
    error,
    retryAt,
    problem,
    fetchedAt: entry.fetchedAt,
    successfulAt: entry.successfulAt,
    stale: outcome.status === "available" ? stale : undefined,
    lastSuccessfulAt: entry.lastSuccessful?.fetchedAt,
    planLabel: available?.planLabel,
    observedAt: available?.observedAt,
    windows: available?.windows,
    balances,
    details,
  });
}

function compact(value: unknown): z.infer<typeof CompactUsageReportSchema> {
  return JSON.parse(JSON.stringify(CompactUsageReportSchema.parse(value)));
}
