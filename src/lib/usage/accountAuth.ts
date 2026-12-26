import type { AlternateAccount } from "../daemon/hostRouting";
import type { UsageReportEntry } from "../daemon/client";
import type { Harness } from "../harnesses/harnessesAdmin";
import { t } from "../i18n/runtime";
import { formatUsageProblem } from "./usageFormat";
import { matchAccountUsageReport } from "./usageIdentity";

export type AccountAuthOutcome =
  | { kind: "signed_in" }
  | { kind: "not_signed_in" }
  | { kind: "error"; message: string };

export interface AccountAuthInput {
  account: Pick<AlternateAccount, "id" | "parentHarnessId">;
  harnesses: readonly Harness[];
  usageReports: readonly UsageReportEntry[];
  parentHarnessByAccountId?: ReadonlyMap<string, string>;
  refreshError?: string | null;
}

export function evaluateAccountAuthStatus(input: AccountAuthInput): AccountAuthOutcome {
  const cleanId = input.account.id.trim().toLowerCase();
  const harness = input.harnesses.find((entry) => entry.provider.trim().toLowerCase() === cleanId);
  if (harness?.authStatus === "not_signed_in") return { kind: "not_signed_in" };
  if (harness && (harness.status === "error" || harness.error)) {
    return { kind: "error", message: harness.error ?? t("usage.auth.verifyFailed") };
  }

  const report = matchAccountUsageReport(
    input.usageReports,
    input.account,
    [],
    input.parentHarnessByAccountId,
  )?.report;
  const problem = report?.status === "unavailable" ? report.problem : null;
  if (problem?.kind === "expired" || problem?.kind === "rejected") {
    return { kind: "error", message: formatUsageProblem(problem) };
  }
  if (harness?.authStatus === "ready" || report?.status === "available")
    return { kind: "signed_in" };
  if (problem) return { kind: "error", message: formatUsageProblem(problem) };
  const failure = (report?.status === "error" && report.error.trim()) || input.refreshError?.trim();
  return failure ? { kind: "error", message: failure } : { kind: "not_signed_in" };
}
