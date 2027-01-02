import type { AccountVerificationState } from "../harnesses/harnessAccounts";
import type { AccountAuthInput, AccountAuthOutcome } from "../harnesses/harnessAccountFlow";
import { t } from "../i18n/runtime";
import { formatUsageProblem } from "./usageDetailFormat";
import { matchAccountUsageReport } from "./usageIdentity";

export type { AccountAuthInput, AccountAuthOutcome };

export function evaluateAccountAuthStatus(input: AccountAuthInput): AccountAuthOutcome {
  const cleanId = input.account.id.trim().toLowerCase();
  const harness = input.harnesses.find((entry) => entry.harnessId.trim().toLowerCase() === cleanId);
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

export function accountVerification(
  explicit: AccountVerificationState | undefined,
  live: AccountAuthOutcome | null,
): AccountVerificationState | null {
  if (!live || explicit?.kind === "setting_up" || explicit?.kind === "checking_sign_in")
    return explicit ?? null;
  if (live.kind === "signed_in")
    return explicit?.kind === "signed_in" ? explicit : { ...live, highlight: false };
  if (live.kind === "error") return explicit && explicit.kind !== "signed_in" ? explicit : live;
  return explicit ?? { ...live, afterSignIn: false };
}
