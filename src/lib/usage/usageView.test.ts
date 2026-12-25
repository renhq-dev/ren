import { describe, expect, it } from "vitest";
import { buildParentHarnessByAccountId } from "../harnesses/accountRegistry";
import type { UsageReportEntry } from "./usageReconcile";
import {
  formatUsageAccessibleLabel,
  resolveUnresolvedUsageIdentity,
  resolveUsageApiKeyKind,
  resolveUsageCardHeaderTooltip,
  resolveUsageDragGhost,
} from "./usageView";

const entry = (overrides: Partial<UsageReportEntry> = {}): UsageReportEntry =>
  ({
    id: "claude:1",
    sourceId: "claude",
    sourceLabel: "Claude",
    account: {},
    fetchedAt: "2026-12-18T11:00:00Z",
    successfulAt: "2026-12-18T11:00:00Z",
    report: { status: "available", windows: [] },
    ...overrides,
  }) as unknown as UsageReportEntry;

describe("usageView helpers", () => {
  it("formats accessible labels by omitting empty parts", () => {
    expect(formatUsageAccessibleLabel("Claude Code", null, null)).toBe("Claude Code");
    expect(formatUsageAccessibleLabel("Claude Code", "Work", "GPU Box")).toBe(
      "Claude Code Work GPU Box",
    );
  });

  it("resolves unresolved identities for default, alternate, and remote entries", () => {
    const parents = buildParentHarnessByAccountId([
      {
        id: "claude-work",
        parentHarnessId: "claude",
      },
    ]);

    const alternate = resolveUnresolvedUsageIdentity(
      entry({
        id: "claude-work:__unresolved__",
        sourceId: "claude",
        providerId: "claude-work",
        account: { label: "sam@work.test" },
        unresolved: {
          tier: "attention",
          reason: "no_login",
          title: "No login",
          detail: "Sign in",
        },
      }),
      parents,
    );
    expect(alternate.harnessId).toBe("claude");
    expect(alternate.harnessLabel).toBe("Claude Code");
    expect(alternate.accountBadge).toBe("sam@work.test");
    expect(alternate.accessibleLabel).toBe("Claude Code sam@work.test");

    const remote = resolveUnresolvedUsageIdentity(
      entry({
        id: "claude:__unresolved__@srv_gpu",
        sourceId: "claude",
        providerId: "claude-team",
        hostId: "srv_gpu",
        hostLabel: "GPU Box",
        account: { label: "Team" },
        unresolved: {
          tier: "attention",
          reason: "keychain_error",
          title: "Keychain error",
          detail: "Locked",
          harnessId: "claude",
        },
      }),
      parents,
    );
    expect(remote.hostLabel).toBe("GPU Box");
    expect(remote.accountBadge).toBe("Team");
    expect(remote.accessibleLabel).toBe("Claude Code Team GPU Box");
  });

  it("resolves API key harness kind for local Antigravity and default Claude reports only", () => {
    const agLocal = entry({ id: "antigravity:1", sourceId: "antigravity" });
    const agRemote = entry({ id: "antigravity:1@gpu", sourceId: "antigravity", hostId: "gpu" });
    const claudeDefault = entry({ id: "claude:default", sourceId: "claude" });
    const claudeWork = entry({ id: "claude:work", sourceId: "claude" });

    expect(
      resolveUsageApiKeyKind(agLocal, {
        hasAntigravityKey: true,
        hasClaudeKey: true,
        personalClaudeReportId: "claude:default",
      }),
    ).toBe("antigravity");
    expect(
      resolveUsageApiKeyKind(agRemote, {
        hasAntigravityKey: true,
        hasClaudeKey: true,
        personalClaudeReportId: "claude:default",
      }),
    ).toBeNull();
    expect(
      resolveUsageApiKeyKind(claudeDefault, {
        hasAntigravityKey: false,
        hasClaudeKey: true,
        personalClaudeReportId: "claude:default",
      }),
    ).toBe("claude");
    expect(
      resolveUsageApiKeyKind(claudeWork, {
        hasAntigravityKey: false,
        hasClaudeKey: true,
        personalClaudeReportId: "claude:default",
      }),
    ).toBeNull();
  });

  it("computes card header tooltips across edit, single-window, and multi-window modes", () => {
    expect(
      resolveUsageCardHeaderTooltip({
        editing: true,
        hasSingleWindow: true,
        planLabel: "Max",
        staleAge: "2h ago",
      }),
    ).toEqual({ tooltip: undefined, detail: undefined });

    expect(
      resolveUsageCardHeaderTooltip({
        editing: false,
        hasSingleWindow: true,
        planLabel: "Max",
        staleAge: "2h ago",
      }),
    ).toEqual({ tooltip: "Max", detail: "Updated 2h ago" });

    expect(
      resolveUsageCardHeaderTooltip({
        editing: false,
        hasSingleWindow: true,
        planLabel: undefined,
        staleAge: "2h ago",
      }),
    ).toEqual({ tooltip: "Updated 2h ago", detail: undefined });

    expect(
      resolveUsageCardHeaderTooltip({
        editing: false,
        hasSingleWindow: false,
        planLabel: "Max",
        staleAge: "2h ago",
      }),
    ).toEqual({ tooltip: "Updated 2h ago", detail: undefined });

    expect(
      resolveUsageCardHeaderTooltip({
        editing: false,
        hasSingleWindow: false,
        planLabel: undefined,
        staleAge: "2h ago",
      }),
    ).toEqual({ tooltip: undefined, detail: undefined });
  });

  it("builds a drag ghost model only when a drag is active for a visible report", () => {
    const parents = buildParentHarnessByAccountId([]);
    const rep = entry({ id: "claude:1", hostLabel: "GPU Box" });
    const counts = new Map([["claude", 1]]);

    expect(resolveUsageDragGhost(null, [rep], counts, [], parents)).toBeNull();

    const ghost = resolveUsageDragGhost(
      {
        id: "claude:1",
        rect: { width: 240, height: 40 },
      },
      [rep],
      counts,
      [],
      parents,
    );
    expect(ghost?.sourceLabel).toBe("Claude Code");
    expect(ghost?.hostLabel).toBe("GPU Box");
    expect(ghost?.accessibleLabel).toBe("Claude Code GPU Box");
  });
});
