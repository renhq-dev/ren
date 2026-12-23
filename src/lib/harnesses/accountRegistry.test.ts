import { createMemo, createRoot } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import {
  catalogDisabledBaseHarnesses,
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
import { profileDraft, selectDraftHarness } from "../settings/profileEditor";
import { newScheduleDraft, pickScheduleHarness } from "../settings/schedules";
import {
  formatHarnessSwitchAriaLabel,
  resolveModelLabel,
  resolveSwitchHarnessLabel,
} from "../timeline/turns";

const CLAUDE_DEFAULT: HarnessCatalogEntry = {
  provider: "claude",
  label: "Claude Code",
  defaultModeId: "default",
  models: [
    {
      id: "claude-opus-5-5",
      label: "Opus 5.5",
      isDefault: true,
      thinkingOptions: [
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
      defaultThinkingOptionId: "medium",
    },
  ],
  modes: [
    { id: "default", label: "Always Ask", permissionTier: "safe" },
    { id: "plan", label: "Plan", permissionTier: "planning" },
  ],
};
const CLAUDE_WORK: HarnessCatalogEntry = {
  ...CLAUDE_DEFAULT,
  provider: "claude-work",
  label: "Claude Code (Work)",
  parentProvider: "claude",
  accountLabel: "Work",
};
const CODEX_DEFAULT: HarnessCatalogEntry = {
  provider: "codex",
  label: "Codex",
  defaultModeId: "auto",
  models: [{ id: "gpt-5.4", label: "GPT-5.4", isDefault: true, thinkingOptions: [] }],
  modes: [{ id: "auto", label: "Auto", permissionTier: "moderate" }],
};

afterEach(() => resetRegisteredAlternateAccounts());

describe("accountRegistry", () => {
  it("tracks extended accounts, disabled base providers, and inherited brands/tags reactively", () => {
    createRoot((dispose) => {
      const parent = createMemo(() => resolveParentHarness("claude-work"));
      const tag = createMemo(() => resolveAccountTag("claude"));
      expect([parent(), tag(), registeredParentHarnessByAccountId().size]).toEqual([null, null, 0]);

      setRegisteredAlternateAccounts([
        { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
        { id: "codex-work", parentHarnessId: "codex", label: "Work", enabled: true },
      ]);
      expect([
        parent(),
        resolveHarnessBrand("claude-work"),
        resolveModelBrand(null, "codex-work"),
        tag(),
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
      expect([parent(), tag()]).toEqual([null, null]);
      dispose();
    });

    expect(
      parseDisabledBaseHarnesses({
        claude: { enabled: false },
        codex: { enabled: true },
        "claude-work": { extends: "claude", label: "Work", enabled: false },
      }),
    ).toEqual(["claude"]);
    const alt = [{ id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true }];
    setRegisteredAlternateAccounts(alt, { disabledBaseHarnesses: ["claude"] });
    expect([resolveAccountTag("claude-work"), resolveAccountTag("claude")]).toEqual(["Work", null]);
    expect([...catalogDisabledBaseHarnesses([CLAUDE_WORK], alt)]).toEqual(["claude"]);
    expect(
      resolveAccountTag("claude", alt, catalogDisabledBaseHarnesses([CLAUDE_WORK], alt)),
    ).toBeNull();
  });

  it("groups parent accounts, preserves options across same-parent switches, and labels switch dividers", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
    ]);
    const groups = groupCatalogByParent([CLAUDE_DEFAULT, CLAUDE_WORK, CODEX_DEFAULT]);
    expect(
      resolveGroupedHarnessSelection(groups, "claude-work").accounts.map((a) => a.label),
    ).toEqual(["Default", "Work"]);
    expect([
      pickParentGroupHarnessId(groups, "claude", "claude-work"),
      pickParentGroupHarnessId(groups, "codex", "claude-work"),
    ]).toEqual(["claude-work", "codex"]);

    const draft = profileDraft({
      id: "p1",
      name: "Work Opus",
      provider: "claude",
      model: "claude-opus-5-5",
      thinkingOptionId: "high",
      modeId: "plan",
      options: { fast_mode: true },
    });
    expect(selectDraftHarness(draft, "claude-work", CLAUDE_WORK)).toMatchObject({
      provider: "claude-work",
      model: "claude-opus-5-5",
      thinkingOptionId: "high",
      permissionId: "plan",
      options: { fast_mode: true },
    });
    expect(selectDraftHarness(draft, "codex", CODEX_DEFAULT)).toMatchObject({
      provider: "codex",
      model: "gpt-5.4",
      thinkingOptionId: "",
      permissionId: "auto",
      options: {},
    });

    const sDraft = {
      ...newScheduleDraft({
        cwd: "/repo",
        timeZone: "UTC",
        profiles: [],
        catalog: [CLAUDE_DEFAULT, CLAUDE_WORK, CODEX_DEFAULT],
      }),
      provider: "claude",
      model: "claude-opus-5-5",
      thinkingOptionId: "high",
      permissionId: "plan",
    };
    expect(
      pickScheduleHarness(sDraft, "claude-work", [CLAUDE_DEFAULT, CLAUDE_WORK, CODEX_DEFAULT]),
    ).toMatchObject({
      provider: "claude-work",
      model: "claude-opus-5-5",
      thinkingOptionId: "high",
      permissionId: "plan",
    });

    expect(
      resolveModelLabel([CLAUDE_DEFAULT, CLAUDE_WORK], "claude-work", "claude-opus-5-5", {
        omitAccount: true,
      }),
    ).toBe("Opus 5.5");
    expect(
      formatHarnessSwitchAriaLabel(
        "Opus 5.5",
        resolveAccountTag("claude"),
        "Opus 5.5",
        resolveAccountTag("claude-work"),
      ),
    ).toBe("Opus 5.5 (Default) to Opus 5.5 (Work)");
    expect(
      formatHarnessSwitchAriaLabel(
        "Claude Opus 5.5",
        null,
        "Opus 5.5",
        resolveAccountTag("claude-work"),
        { from: "Antigravity", to: resolveSwitchHarnessLabel([CLAUDE_DEFAULT], "claude-work") },
      ),
    ).toBe("Antigravity, Claude Opus 5.5 to Claude Code (Work), Opus 5.5");
  });
});
