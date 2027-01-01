import { describe, expect, it } from "vitest";
import type { UsageReportEntry } from "../daemon/client";
import { buildParentHarnessByAccountId } from "../harnesses/accountRegistry";
import type { Harness } from "../harnesses/harnessesAdmin";
import { accountVerification, evaluateAccountAuthStatus } from "./accountAuth";

function harness(overrides: Partial<Harness> = {}): Harness {
  return {
    harnessId: "claude",
    label: "Claude",
    enabled: true,
    status: "ready",
    modelCount: 2,
    error: null,
    ...overrides,
  };
}

describe("evaluateAccountAuthStatus", () => {
  it("evaluates harness auth status, usage reports, problems, and refresh errors", () => {
    const account = { id: "claude-work", parentHarnessId: "claude" };
    const usage = (
      report: UsageReportEntry["report"],
      providerId = "claude-work",
    ): UsageReportEntry => ({
      id: `claude:${providerId}`,
      sourceId: "claude",
      providerId,
      sourceLabel: "Claude",
      account: { label: "sam@work.test" },
      fetchedAt: "2026-12-17T00:00:00.000Z",
      report,
    });
    const available = { status: "available" as const, windows: [] };
    const work = (over: Partial<Harness>) => [harness({ harnessId: "claude-work", ...over })];
    const status = (input: Partial<Parameters<typeof evaluateAccountAuthStatus>[0]>) =>
      evaluateAccountAuthStatus({
        account,
        parentHarnessByAccountId: buildParentHarnessByAccountId([account]),
        harnesses: [],
        usageReports: [],
        ...input,
      });

    expect(status({ harnesses: work({ authStatus: "ready" }) })).toEqual({ kind: "signed_in" });
    expect(
      status({
        harnesses: work({ status: "unavailable", authStatus: "not_signed_in" }),
        usageReports: [usage(available)],
      }),
    ).toEqual({ kind: "not_signed_in" });
    expect(
      status({
        harnesses: work({ status: "ready", modelCount: 4 }),
        usageReports: [usage(available, "claude")],
      }),
    ).toEqual({ kind: "not_signed_in" });
    expect(
      status({ harnesses: work({ status: "ready" }), usageReports: [usage(available)] }),
    ).toEqual({ kind: "signed_in" });
    expect(status({ harnesses: work({ status: "error", error: "Binary crashed" }) })).toEqual({
      kind: "error",
      message: "Binary crashed",
    });
    expect(
      status({
        harnesses: work({ authStatus: "ready" }),
        usageReports: [
          usage({
            status: "unavailable",
            problem: { kind: "expired", expiresAt: "2026-12-14T00:00:00.000Z" },
          }),
        ],
      }),
    ).toEqual({ kind: "error", message: "Sign-in expired. Sign in again to check usage." });
    expect(
      status({
        usageReports: [
          usage({ status: "unavailable", problem: { kind: "rejected", status: 403 } }),
        ],
      }),
    ).toEqual({ kind: "error", message: "Access rejected (403)" });
    expect(status({ refreshError: "Daemon unreachable" })).toEqual({
      kind: "error",
      message: "Daemon unreachable",
    });
  });
});

it("holds an in-progress sign-in and reconciles completed checks with live account changes", () => {
  const checking = { kind: "checking_sign_in" } as const;
  const accepted = { kind: "signed_in", highlight: true } as const;
  const denied = { kind: "error", message: "expired" } as const;
  expect(accountVerification(checking, accepted)).toEqual(checking);
  expect(accountVerification(denied, accepted)).toEqual({ kind: "signed_in", highlight: false });
  expect(accountVerification(accepted, denied)).toEqual(denied);
  expect(accountVerification(accepted, { kind: "not_signed_in" })).toEqual(accepted);
});
