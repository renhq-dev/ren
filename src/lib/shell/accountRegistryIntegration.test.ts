import { flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  resolveAccountTag,
  setRegisteredAlternateAccounts,
} from "../harnesses/accountRegistry";
import type { HarnessCatalogEntry } from "../harnesses/models";
import {
  formatHarnessSwitchAriaLabel,
  resolveModelLabel,
  resolveSwitchHarnessLabel,
} from "../timeline/turnCards";
import { profileDraft, selectDraftHarness } from "../settings/profileEditor";
import { newScheduleDraft, pickScheduleHarness } from "../settings/scheduleDraft";

const CLAUDE_DEFAULT: HarnessCatalogEntry = {
  provider: "claude",
  label: "Claude Code",
  defaultModeId: "default",
  models: [
    {
      id: "claude-opus-5-5",
      label: "Opus 5.5",
      isDefault: true,
      thinkingOptions: [{ id: "high", label: "High" }],
    },
  ],
  modes: [
    { id: "default", label: "Default" },
    { id: "plan", label: "Plan" },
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
  modes: [{ id: "auto", label: "Auto" }],
};

afterEach(() => {
  resetRegisteredAlternateAccounts();
  flush();
});

describe("accountRegistry integration across settings and timeline", () => {
  it("preserves options across same-parent switches and labels switch dividers", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-work", parentHarnessId: "claude", label: "Work", enabled: true },
    ]);
    flush();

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
