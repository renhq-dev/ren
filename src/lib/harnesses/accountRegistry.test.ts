import { flush, createMemo, createRoot, untrack } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import {
  catalogDisabledBaseHarnesses,
  hydrateAlternateAccounts,
  registeredParentHarnessByAccountId,
  resetRegisteredAlternateAccounts,
  resolveAccountTag,
  setRegisteredAlternateAccounts,
} from "./accountRegistry";

import {
  groupCatalogByParent,
  parseDisabledBaseHarnesses,
  pickParentGroupHarnessId,
  resolveGroupedHarnessSelection,
} from "./harnessAccounts";
import {
  formatBaseHarnessLabel,
  resolveHarnessBrand,
  resolveModelBrand,
  resolveModelIconLabel,
  resolveParentHarness,
  shouldShowHarnessPrefix,
  type HarnessCatalogEntry,
} from "./models";

const CLAUDE_DEFAULT: HarnessCatalogEntry = {
  harnessId: "claude",
  label: "Claude Code",
  defaultPermissionId: "default",
  models: [
    {
      id: "claude-opus-5-5",
      label: "Opus 5.5",
      isDefault: true,
      reasoningOptions: [
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
      defaultReasoningId: "medium",
    },
  ],
  permissions: [
    { id: "default", label: "Always Ask", permissionTier: "safe" },
    { id: "plan", label: "Plan", permissionTier: "planning" },
  ],
};
const CLAUDE_WORK: HarnessCatalogEntry = {
  ...CLAUDE_DEFAULT,
  harnessId: "claude-work",
  label: "Claude Code (Work)",
  parentHarnessId: "claude",
  accountLabel: "Work",
};
const CODEX_DEFAULT: HarnessCatalogEntry = {
  harnessId: "codex",
  label: "Codex",
  defaultPermissionId: "auto",
  models: [{ id: "gpt-5.4", label: "GPT-5.4", isDefault: true, reasoningOptions: [] }],
  permissions: [{ id: "auto", label: "Auto", permissionTier: "moderate" }],
};

afterEach(() => resetRegisteredAlternateAccounts());

describe("accountRegistry", () => {
  it("uses cached parent mappings until live config replaces them, including an empty list", () => {
    hydrateAlternateAccounts([CLAUDE_WORK, CODEX_DEFAULT]);
    flush();
    expect(resolveParentHarness("claude-work")).toBe("claude");
    expect(resolveModelBrand("private", "claude-work")).toBe("claude");
    expect(resolveAccountTag("claude-work")).toBe("Work");
    expect(resolveAccountTag("claude")).toBeNull();
    setRegisteredAlternateAccounts([]);
    flush();
    expect(resolveModelBrand("private", "claude-work")).toBe("generic");
    hydrateAlternateAccounts([CLAUDE_WORK]);
    resetRegisteredAlternateAccounts();
    flush();
    expect(resolveParentHarness("claude-work")).toBeNull();
  });

  it("tracks extended accounts, disabled base providers, and inherited brands/tags reactively", () => {
    const { dispose, parent, tag } = createRoot((dispose) => {
      const parent = createMemo(() => resolveParentHarness("claude-work"));
      const tag = createMemo(() => resolveAccountTag("claude"));
      return { dispose, parent, tag };
    });
    expect([untrack(parent), untrack(tag), registeredParentHarnessByAccountId().size]).toEqual([
      null,
      null,
      0,
    ]);

    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
      { id: "codex-work", parentHarnessId: "codex", label: "Work", enabled: true },
    ]);
    flush();
    expect([
      untrack(parent),
      resolveHarnessBrand("claude-work"),
      resolveModelBrand(null, "codex-work"),
      untrack(tag),
      resolveAccountTag(" CLAUDE-WORK "),
      formatBaseHarnessLabel("claude-work"),
      shouldShowHarnessPrefix("gpt-5.4", "codex-work"),
      resolveModelIconLabel([], "claude-work", null),
    ]).toEqual([
      "claude",
      "claude-code",
      "openai",
      "Default",
      "Work",
      "Claude Code",
      false,
      "Claude Code (Work)",
    ]);
    expect(resolveParentHarness("claude-work", new Map())).toBeNull();
    resetRegisteredAlternateAccounts();
    flush();
    expect([untrack(parent), untrack(tag)]).toEqual([null, null]);
    dispose();

    expect(
      parseDisabledBaseHarnesses({
        claude: { enabled: false },
        codex: { enabled: true },
        "claude-work": { extends: "claude", label: "Work", enabled: false },
      }),
    ).toEqual(["claude"]);
    const alt = [{ id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true }];
    setRegisteredAlternateAccounts(alt, { disabledBaseHarnesses: ["claude"] });
    flush();
    expect([resolveAccountTag("claude-work"), resolveAccountTag("claude")]).toEqual(["Work", null]);
    expect([...catalogDisabledBaseHarnesses([CLAUDE_WORK], alt)]).toEqual(["claude"]);
    expect(
      resolveAccountTag("claude", alt, catalogDisabledBaseHarnesses([CLAUDE_WORK], alt)),
    ).toBeNull();
  });

  it("groups parent accounts and picks active group selections", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
    ]);
    flush();
    const groups = groupCatalogByParent([CLAUDE_DEFAULT, CLAUDE_WORK, CODEX_DEFAULT]);
    expect(
      resolveGroupedHarnessSelection(groups, "claude-work").accounts.map((a) => a.label),
    ).toEqual(["Default", "Work"]);
    expect([
      pickParentGroupHarnessId(groups, "claude", "claude-work"),
      pickParentGroupHarnessId(groups, "codex", "claude-work"),
    ]).toEqual(["claude-work", "codex"]);
  });
});
