import { describe, expect, it } from "vitest";
import type { HarnessCatalogEntry } from "./models";
import {
  deleteProfile,
  generateProfileId,
  mergeEditedProfile,
  moveProfileById,
  moveProfileToIndex,
  normalizeProfiles,
  serializeProfile,
  upsertProfile,
  type Profile,
} from "../daemon/profileRecords";
import {
  formatProfileBundleSummary,
  formatProfileDetail,
  formatProfileTarget,
  matchProfile,
  resolveProfileApplication,
} from "./profiles";
import { must } from "../../test/assert";

const CATALOG: HarnessCatalogEntry[] = [
  {
    provider: "antigravity",
    label: "Antigravity",
    defaultModeId: "full-access",
    models: [
      {
        id: "gemini-4-neon",
        label: "Gemini 4 Neon",
        isDefault: true,
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
        defaultThinkingOptionId: "high",
      },
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        thinkingOptions: [{ id: "high", label: "High" }],
        defaultThinkingOptionId: "high",
      },
    ],
    modes: [
      { id: "full-access", label: "Full access" },
      { id: "read-only", label: "Read-only" },
    ],
  },
  {
    provider: "claude",
    label: "Claude Code",
    defaultModeId: "bypassPermissions",
    models: [
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        isDefault: true,
        thinkingOptions: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ],
        defaultThinkingOptionId: "high",
      },
      {
        id: "claude-fable-5-2",
        label: "Claude Fable 5.2",
        thinkingOptions: [{ id: "high", label: "High" }],
        defaultThinkingOptionId: "high",
      },
    ],
    modes: [{ id: "bypassPermissions", label: "Bypass permissions" }],
  },
];

describe("profiles", () => {
  it("normalizes options, keeps passthrough keys, emits clear sentinels, and 3-way merges edits", () => {
    const [p] = normalizeProfiles([
      {
        id: "opus-extra",
        name: "Opus Extra",
        provider: "antigravity",
        model: "claude-opus-5-5",
        options: { fast_mode: true, unset: undefined },
        customVendorKey: { kept: 1 },
      },
      { id: "opus-extra", name: "Dup", provider: "claude" },
      { id: "", name: "Bad", provider: "claude" },
    ]);
    expect([must(p).options, must(p).extra]).toEqual([
      { fast_mode: true },
      { customVendorKey: { kept: 1 } },
    ]);

    const cleared = serializeProfile(
      { id: "fable", name: "Fable", provider: "claude", model: "claude-fable-5-2" },
      {
        id: "fable",
        name: "Fable",
        provider: "claude",
        options: { fast_mode: true },
        systemPrompt: "Read-only.",
      },
    );
    expect([cleared.systemPrompt, cleared.options]).toEqual(["", {}]);
    expect(
      "systemPrompt" in serializeProfile({ id: "fresh", name: "Fresh", provider: "claude" }),
    ).toBe(false);

    const base: Profile = { id: "astra", name: "Astra", provider: "codex", model: "gpt-6.3-astra" };
    const remote: Profile = {
      ...base,
      systemPrompt: "Added remotely",
      options: { sandbox_mode: "read-only" },
      icon: "cpu",
    };
    const renamed = mergeEditedProfile(
      remote,
      { name: "Astra Logic", provider: "codex", model: "gpt-6.3-astra" },
      base,
    );
    expect([renamed.name, renamed.systemPrompt, renamed.options, renamed.icon]).toEqual([
      "Astra Logic",
      "Added remotely",
      { sandbox_mode: "read-only" },
      "cpu",
    ]);
    expect(
      serializeProfile(
        mergeEditedProfile(
          remote,
          { name: "Astra", provider: "codex", model: "gpt-6.3-astra" },
          remote,
        ),
        remote,
      ),
    ).toMatchObject({ systemPrompt: "", options: {} });
  });

  it("generates unique ids and supports upsert, moveById, and delete", () => {
    expect([
      generateProfileId("Opus Extra", ["opus-extra"]),
      generateProfileId("!!!", ["profile"]),
    ]).toEqual(["opus-extra-2", "profile-2"]);
    let list = upsertProfile(
      [
        { id: "a", name: "A", provider: "antigravity" },
        { id: "b", name: "B", provider: "claude" },
      ],
      { id: "c", name: "C", provider: "codex" },
    );
    list = upsertProfile(list, { id: "b", name: "B2", provider: "claude" });
    expect(moveProfileById(list, "c", -1).map((p) => p.id)).toEqual(["a", "c", "b"]);
    expect(moveProfileToIndex(list, "c", 0).map((p) => p.id)).toEqual(["c", "a", "b"]);
    expect(moveProfileToIndex(list, "a", 99).map((p) => p.id)).toEqual(["b", "c", "a"]);
    expect(moveProfileToIndex(list, "b", 1).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(moveProfileToIndex(list, "missing", 0).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(deleteProfile(list, "b").map((p) => p.id)).toEqual(["a", "c"]);
  });

  it("matches exact profiles including options/systemPrompt/preferredId and avoids cross-harness collisions", () => {
    const profiles: Profile[] = [
      {
        id: "opus",
        name: "Opus",
        provider: "claude",
        model: "claude-opus-5-5",
        modeId: "bypassPermissions",
        thinkingOptionId: "high",
      },
      {
        id: "opus-fast",
        name: "Opus Fast",
        provider: "claude",
        model: "claude-opus-5-5",
        modeId: "bypassPermissions",
        thinkingOptionId: "high",
        options: { fast_mode: true },
      },
      {
        id: "opus-extra",
        name: "Opus Extra",
        provider: "antigravity",
        model: "claude-opus-5-5",
        modeId: "full-access",
        thinkingOptionId: "high",
      },
      {
        id: "fable",
        name: "Fable",
        provider: "claude",
        model: "claude-fable-5-2",
        modeId: "bypassPermissions",
        thinkingOptionId: "high",
        systemPrompt: "Read-only.",
      },
      {
        id: "fable-plain",
        name: "Fable Plain",
        provider: "claude",
        model: "claude-fable-5-2",
        modeId: "bypassPermissions",
        thinkingOptionId: "high",
      },
    ];
    expect(
      matchProfile(profiles, {
        provider: "antigravity",
        modelId: "claude-opus-5-5",
        thinkingOptionId: "high",
        permissionId: "full-access",
      })?.id,
    ).toBe("opus-extra");
    expect(
      matchProfile(profiles, {
        provider: "claude",
        modelId: "claude-opus-5-5",
        thinkingOptionId: "high",
        permissionId: "bypassPermissions",
        options: { fast_mode: true },
      })?.id,
    ).toBe("opus-fast");
    expect(
      matchProfile(profiles, {
        provider: "claude",
        modelId: "claude-fable-5-2",
        thinkingOptionId: "high",
        permissionId: "bypassPermissions",
        systemPrompt: "Read-only.",
        checkSystemPrompt: true,
      })?.id,
    ).toBe("fable");
    expect(
      matchProfile(profiles, {
        provider: "claude",
        modelId: "claude-fable-5-2",
        thinkingOptionId: "high",
        permissionId: "bypassPermissions",
        systemPrompt: null,
        checkSystemPrompt: true,
      })?.id,
    ).toBe("fable-plain");
    expect(
      matchProfile(
        [
          { id: "a", name: "A", provider: "claude", model: "opus" },
          { id: "b", name: "B", provider: "claude", model: "opus" },
        ],
        {
          provider: "claude",
          modelId: "opus",
          thinkingOptionId: null,
          permissionId: "ask",
          preferredId: "b",
        },
      )?.id,
    ).toBe("b");
  });

  it("resolves defaults and formats targets, bundle summaries, extended accounts, and reasoning fallbacks", () => {
    expect(
      resolveProfileApplication({ id: "q", name: "Q", provider: "antigravity" }, CATALOG),
    ).toEqual({
      provider: "antigravity",
      modelId: "gemini-4-neon",
      thinkingOptionId: "high",
      permissionId: "full-access",
      options: null,
      systemPrompt: null,
    });
    expect(
      formatProfileBundleSummary(
        {
          id: "x",
          name: "X",
          provider: "antigravity",
          model: "claude-opus-5-5",
          modeId: "full-access",
          thinkingOptionId: "high",
        },
        CATALOG,
      ),
    ).toBe("Antigravity / Claude Opus 5.5, High, Full access");
    expect(formatProfileTarget({ provider: "antigravity", model: "gemini-4-neon" }, CATALOG)).toBe(
      "Gemini 4 Neon",
    );
    expect(
      formatProfileTarget({ provider: "antigravity", model: "claude-opus-5-5" }, CATALOG),
    ).toBe("Antigravity / Claude Opus 5.5");
    expect(
      formatProfileTarget({ provider: "claude-work", model: "claude-opus-5-5" }, CATALOG, {
        omitAccount: true,
        parentHarnessByAccountId: new Map([["claude-work", "claude"]]),
      }),
    ).toBe("claude-opus-5-5");
    expect(
      formatProfileDetail(
        {
          id: "x",
          name: "X",
          provider: "antigravity",
          model: "claude-opus-5-5",
          modeId: "full-access",
          thinkingOptionId: "high",
          notes: "Long",
        },
        CATALOG,
      ),
    ).toBe("Full access, Long");
    expect(
      formatProfileDetail(
        {
          id: "x",
          name: "X",
          provider: "codex",
          model: "m",
          modeId: "full-access",
          thinkingOptionId: "xhigh",
        },
        [
          {
            provider: "codex",
            label: "Codex",
            models: [],
            modes: [{ id: "full-access", label: "Full access" }],
          },
        ],
      ),
    ).toBe("Full access, Xhigh");
  });
});
