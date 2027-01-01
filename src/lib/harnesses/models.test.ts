import { flush } from "solid-js";
import { describe, expect, it } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "./accountRegistry";
import { primaryHarnessCatalog } from "./harnesses";
import {
  brandInitial,
  formatAccountLabel,
  formatHarnessLabel,
  formatTargetDisplayText,
  mergeLivePermissions,
  modelIconLabel,
  pickDefaultModel,
  resolveHarnessBrand,
  resolveHarnessModelBrand,
  resolveHarnessSwitchTarget,
  resolveModelBrand,
  resolveModelIconLabel,
  resolveModelReasoningOption,
  resolveParentHarness,
  resolveTargetDisplay,
  resolveReasoningGaugeAngle,
  shouldShowHarnessPrefix,
  splitLegacyModels,
  type HarnessCatalogEntry,
  type ReasoningOption,
} from "./models";
import type { RenDaemonClient } from "../daemon/daemon";
import { must } from "../../test/assert";

const CLAUDE_ENTRY: HarnessCatalogEntry = {
  harnessId: "claude",
  label: "Claude",
  defaultPermissionId: "default",
  models: [
    {
      id: "claude-opus-5",
      label: "Opus 5",
      legacy: true,
      reasoningOptions: [{ id: "high", label: "High" }],
      defaultReasoningId: "high",
    },
    {
      id: "claude-sonnet-5-5",
      label: "Sonnet 5.5",
      reasoningOptions: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
      ],
      defaultReasoningId: "medium",
    },
    {
      id: "claude-opus-5-5",
      label: "Opus 5.5",
      isDefault: true,
      reasoningOptions: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
      ],
      defaultReasoningId: "medium",
    },
  ],
  permissions: [
    { id: "default", label: "Always Ask", permissionTier: "safe" },
    { id: "acceptEdits", label: "Accept File Edits", permissionTier: "moderate" },
    { id: "bypassPermissions", label: "Bypass", permissionTier: "dangerous" },
  ],
};

describe("model/harness brand and target resolution", () => {
  it("resolves model brand by family before host prefix/harness, matches o1-o4 as whole segments, and maps harness ids", () => {
    expect(resolveModelBrand("claude-opus-5-5", "antigravity")).toBe("claude");
    expect(resolveModelBrand("deepseek/deepseek-r1", "openrouter")).toBe("deepseek");
    expect(resolveModelBrand("llama.cpp/GLM-4.7-Flash", "opencode")).toBe("zai");
    expect(resolveModelBrand("anthropic/custom-alias", null)).toBe("claude");
    expect(resolveModelBrand("openai/o3-mini", "opencode")).toBe("openai");
    expect(resolveModelBrand("helium")).toBe("gemini");
    expect(resolveModelBrand("foo1", null)).toBe("generic");
    expect(resolveModelBrand("o5-preview", null)).toBe("generic");
    expect(resolveModelBrand(null, "copilot")).toBe("generic");
    expect(resolveModelBrand(null, "grok")).toBe("grok");

    expect(resolveHarnessBrand("claude")).toBe("claude-code");
    expect(resolveHarnessBrand("codewhale")).toBe("deepseek");
    expect(resolveHarnessBrand(" Cursor ")).toBe("cursor");
    expect(resolveHarnessBrand("kilo")).toBe("generic");
    expect(formatHarnessLabel("omp")).toBe("Oh My Pi");
    expect(formatHarnessLabel("")).toBe("Harness");
    expect(brandInitial("  (pi)")).toBe("P");
    expect(brandInitial("  ")).toBe("?");
    expect(resolveModelIconLabel([], "opencode", "moonshot/kimi-k2")).toBe("kimi-k2");
    expect(modelIconLabel(null, "muse")).toBe("Muse Code");
  });

  it("prefixes harnesses only for cross-brand or ambiguous multi-harness models, and formats target display", () => {
    const entry = (
      harnessId: string,
      models: string[],
      parentHarnessId?: string,
    ): HarnessCatalogEntry => ({
      harnessId,
      label: harnessId,
      parentHarnessId: parentHarnessId ?? null,
      models: models.map((id) => ({ id, label: id, isDefault: false, reasoningOptions: [] })),
      permissions: [],
    });
    const catalog: HarnessCatalogEntry[] = [
      {
        harnessId: "claude",
        label: "Claude Code",
        models: [
          { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, reasoningOptions: [] },
        ],
        permissions: [],
      },
      {
        harnessId: "claude-alt",
        label: "Claude Code (Alternate)",
        parentHarnessId: "claude",
        models: [
          { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, reasoningOptions: [] },
        ],
        permissions: [],
      },
      {
        harnessId: "antigravity",
        label: "Antigravity",
        models: [
          { id: "claude-sonnet-5-5", label: "Sonnet 5.5", isDefault: false, reasoningOptions: [] },
        ],
        permissions: [],
      },
    ];
    const accounts = [
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ];
    expect(
      shouldShowHarnessPrefix("claude-opus-5-5", "claude-alt", undefined, [
        entry("claude", ["claude-opus-5-5"]),
        entry("claude-alt", ["claude-opus-5-5"], "claude"),
      ]),
    ).toBe(false);
    expect(
      shouldShowHarnessPrefix("gemini-4-neon", "antigravity", undefined, [
        entry("antigravity", ["gemini-4-neon"]),
        entry("gemini", ["gemini-4-neon"]),
      ]),
    ).toBe(true);

    const alt = resolveTargetDisplay({
      harnessId: "claude-alt",
      modelId: "claude-opus-5-5",
      catalog,
      alternateAccounts: accounts,
    });
    expect(formatTargetDisplayText(alt)).toBe("Opus 5.5 (Alternate)");
    expect(formatTargetDisplayText(alt, { harness: "always" })).toBe(
      "Claude Code / Opus 5.5 (Alternate)",
    );
    const cross = resolveTargetDisplay({
      harnessId: "antigravity",
      modelId: "claude-sonnet-5-5",
      catalog,
      alternateAccounts: accounts,
    });
    expect([cross.ambiguousHarness, formatTargetDisplayText(cross)]).toEqual([
      true,
      "Antigravity / Sonnet 5.5",
    ]);
  });

  it("inherits extended harness brands/labels from explicit map and global registry", () => {
    const map = new Map([
      ["claude-work", "claude"],
      ["codex-work", "codex"],
    ]);
    expect([
      resolveParentHarness("claude-work", map),
      resolveHarnessBrand("claude-work", map),
      resolveHarnessModelBrand("codex-work", map),
    ]).toEqual(["claude", "claude-code", "openai"]);
    expect([
      formatHarnessLabel("claude-work", "Work", map),
      formatAccountLabel("claude", null, "claude", map),
    ]).toEqual(["Claude Code (Work)", "Default"]);
    expect(shouldShowHarnessPrefix("claude-opus-4-7", "claude-work", map)).toBe(false);

    try {
      setRegisteredAlternateAccounts([
        { id: "claude-work", parentHarnessId: "claude", label: "Work" },
      ]);
      flush();
      expect(formatHarnessLabel("claude-work")).toBe("Claude Code (Work)");
    } finally {
      resetRegisteredAlternateAccounts();
    }
  });
});

describe("selection, permissions, gauge, and catalog refresh", () => {
  it("splits legacy keeping active, picks default, maps switch target, merges live permissions, and spreads gauge angles", () => {
    expect(
      splitLegacyModels(CLAUDE_ENTRY.models, "claude-opus-5").primary.map((m) => m.id),
    ).toContain("claude-opus-5");
    expect(pickDefaultModel(CLAUDE_ENTRY.models)?.id).toBe("claude-opus-5-5");
    expect(
      resolveHarnessSwitchTarget({
        entry: CLAUDE_ENTRY,
        modelId: "claude-opus-5-5",
        prevPermission: { id: "full-access", label: "Full", permissionTier: "dangerous" },
      }),
    ).toEqual({
      harnessId: "claude",
      modelId: "claude-opus-5-5",
      reasoningId: "medium",
      permissionId: "bypassPermissions",
    });
    expect(
      resolveHarnessSwitchTarget({
        entry: CLAUDE_ENTRY,
        modelId: "claude-opus-5-5",
        savedPref: { thinkingOptionId: "low", modeId: "acceptEdits" },
      }),
    ).toMatchObject({ reasoningId: "low", permissionId: "acceptEdits" });
    expect([
      resolveModelReasoningOption(must(CLAUDE_ENTRY.models[1]), "high"),
      resolveModelReasoningOption(null, "high"),
    ]).toEqual(["medium", null]);

    const merged = mergeLivePermissions(
      [
        { id: "plan", label: "Live plan" },
        { id: "own", label: "Own" },
      ],
      [{ id: "plan", label: "Plan", icon: "Shield", permissionTier: "planning" }],
    );
    expect(merged[0]).toMatchObject({
      label: "Live plan",
      icon: "Shield",
      permissionTier: "planning",
    });

    const opts = (...ids: string[]): ReasoningOption[] => ids.map((id) => ({ id, label: id }));
    expect(
      opts("low", "medium", "high").map((o) =>
        resolveReasoningGaugeAngle(o.id, opts("low", "medium", "high")),
      ),
    ).toEqual([-105, 0, 105]);
    expect(resolveReasoningGaugeAngle("unknown", opts("low", "high"))).toBe(45);
  });

  it("preserves isDefault and clears cached catalog when snapshot returns no enabled providers", async () => {
    let entries: unknown[] = [
      {
        provider: "claude",
        status: "ready",
        enabled: true,
        models: [{ id: "m1", label: "M1", isDefault: true, thinkingOptions: [] }],
        modes: [],
      },
    ];
    const client = {
      harnesses: {
        snapshot: async () => ({ entries }),
        listModels: async () => ({ models: [] }),
        listModes: async () => ({ modes: [] }),
      },
    } as unknown as RenDaemonClient;
    const mapped = (await primaryHarnessCatalog.load(client))?.entries[0];
    expect(must(mapped?.models[0]).isDefault).toBe(true);
    entries = [{ provider: "claude", status: "ready", enabled: false }];
    expect((await primaryHarnessCatalog.load(client))?.entries).toEqual([]);
  });
});
