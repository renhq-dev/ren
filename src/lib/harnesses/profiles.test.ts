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
    harnessId: "antigravity",
    label: "Antigravity",
    defaultPermissionId: "full-access",
    models: [
      {
        id: "gemini-4-neon",
        label: "Gemini 4 Neon",
        isDefault: true,
        reasoningOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
        defaultReasoningId: "high",
      },
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        reasoningOptions: [{ id: "high", label: "High" }],
        defaultReasoningId: "high",
      },
    ],
    permissions: [
      { id: "full-access", label: "Full access" },
      { id: "read-only", label: "Read-only" },
    ],
  },
  {
    harnessId: "claude",
    label: "Claude Code",
    defaultPermissionId: "bypassPermissions",
    models: [
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        isDefault: true,
        reasoningOptions: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ],
        defaultReasoningId: "high",
      },
      {
        id: "claude-fable-5-2",
        label: "Claude Fable 5.2",
        reasoningOptions: [{ id: "high", label: "High" }],
        defaultReasoningId: "high",
      },
    ],
    permissions: [{ id: "bypassPermissions", label: "Bypass permissions" }],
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
      { id: "fable", name: "Fable", harnessId: "claude", model: "claude-fable-5-2" },
      {
        id: "fable",
        name: "Fable",
        harnessId: "claude",
        options: { fast_mode: true },
        instructions: "Read-only.",
      },
    );
    expect([cleared.systemPrompt, cleared.options]).toEqual(["", {}]);
    expect(
      "systemPrompt" in serializeProfile({ id: "fresh", name: "Fresh", harnessId: "claude" }),
    ).toBe(false);

    const base: Profile = {
      id: "astra",
      name: "Astra",
      harnessId: "codex",
      model: "gpt-6.3-astra",
    };
    const remote: Profile = {
      ...base,
      instructions: "Added remotely",
      options: { sandbox_mode: "read-only" },
      icon: "cpu",
    };
    const renamed = mergeEditedProfile(
      remote,
      { name: "Astra Logic", harnessId: "codex", model: "gpt-6.3-astra" },
      base,
    );
    expect([renamed.name, renamed.instructions, renamed.options, renamed.icon]).toEqual([
      "Astra Logic",
      "Added remotely",
      { sandbox_mode: "read-only" },
      "cpu",
    ]);
    expect(
      serializeProfile(
        mergeEditedProfile(
          remote,
          { name: "Astra", harnessId: "codex", model: "gpt-6.3-astra" },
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
        { id: "a", name: "A", harnessId: "antigravity" },
        { id: "b", name: "B", harnessId: "claude" },
      ],
      { id: "c", name: "C", harnessId: "codex" },
    );
    list = upsertProfile(list, { id: "b", name: "B2", harnessId: "claude" });
    expect(moveProfileById(list, "c", -1).map((p) => p.id)).toEqual(["a", "c", "b"]);
    expect(moveProfileToIndex(list, "c", 0).map((p) => p.id)).toEqual(["c", "a", "b"]);
    expect(moveProfileToIndex(list, "a", 99).map((p) => p.id)).toEqual(["b", "c", "a"]);
    expect(moveProfileToIndex(list, "b", 1).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(moveProfileToIndex(list, "missing", 0).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(deleteProfile(list, "b").map((p) => p.id)).toEqual(["a", "c"]);
  });

  it("matches exact profiles including options/instructions/preferredId and avoids cross-harness collisions", () => {
    const profiles: Profile[] = [
      {
        id: "opus",
        name: "Opus",
        harnessId: "claude",
        model: "claude-opus-5-5",
        permissionId: "bypassPermissions",
        reasoningId: "high",
      },
      {
        id: "opus-fast",
        name: "Opus Fast",
        harnessId: "claude",
        model: "claude-opus-5-5",
        permissionId: "bypassPermissions",
        reasoningId: "high",
        options: { fast_mode: true },
      },
      {
        id: "opus-extra",
        name: "Opus Extra",
        harnessId: "antigravity",
        model: "claude-opus-5-5",
        permissionId: "full-access",
        reasoningId: "high",
      },
      {
        id: "fable",
        name: "Fable",
        harnessId: "claude",
        model: "claude-fable-5-2",
        permissionId: "bypassPermissions",
        reasoningId: "high",
        instructions: "Read-only.",
      },
      {
        id: "fable-plain",
        name: "Fable Plain",
        harnessId: "claude",
        model: "claude-fable-5-2",
        permissionId: "bypassPermissions",
        reasoningId: "high",
      },
    ];
    expect(
      matchProfile(profiles, {
        harnessId: "antigravity",
        modelId: "claude-opus-5-5",
        reasoningId: "high",
        permissionId: "full-access",
      })?.id,
    ).toBe("opus-extra");
    expect(
      matchProfile(profiles, {
        harnessId: "claude",
        modelId: "claude-opus-5-5",
        reasoningId: "high",
        permissionId: "bypassPermissions",
        options: { fast_mode: true },
      })?.id,
    ).toBe("opus-fast");
    expect(
      matchProfile(profiles, {
        harnessId: "claude",
        modelId: "claude-fable-5-2",
        reasoningId: "high",
        permissionId: "bypassPermissions",
        instructions: "Read-only.",
        checkInstructions: true,
      })?.id,
    ).toBe("fable");
    expect(
      matchProfile(profiles, {
        harnessId: "claude",
        modelId: "claude-fable-5-2",
        reasoningId: "high",
        permissionId: "bypassPermissions",
        instructions: null,
        checkInstructions: true,
      })?.id,
    ).toBe("fable-plain");
    expect(
      matchProfile(
        [
          { id: "a", name: "A", harnessId: "claude", model: "opus" },
          { id: "b", name: "B", harnessId: "claude", model: "opus" },
        ],
        {
          harnessId: "claude",
          modelId: "opus",
          reasoningId: null,
          permissionId: "ask",
          preferredId: "b",
        },
      )?.id,
    ).toBe("b");
  });

  it("resolves defaults and formats targets, bundle summaries, extended accounts, and reasoning fallbacks", () => {
    expect(
      resolveProfileApplication({ id: "q", name: "Q", harnessId: "antigravity" }, CATALOG),
    ).toEqual({
      harnessId: "antigravity",
      modelId: "gemini-4-neon",
      reasoningId: "high",
      permissionId: "full-access",
      options: null,
      instructions: null,
    });
    expect(
      formatProfileBundleSummary(
        {
          id: "x",
          name: "X",
          harnessId: "antigravity",
          model: "claude-opus-5-5",
          permissionId: "full-access",
          reasoningId: "high",
        },
        CATALOG,
      ),
    ).toBe("Antigravity / Claude Opus 5.5, High, Full access");
    expect(formatProfileTarget({ harnessId: "antigravity", model: "gemini-4-neon" }, CATALOG)).toBe(
      "Gemini 4 Neon",
    );
    expect(
      formatProfileTarget({ harnessId: "antigravity", model: "claude-opus-5-5" }, CATALOG),
    ).toBe("Antigravity / Claude Opus 5.5");
    expect(
      formatProfileTarget({ harnessId: "claude-work", model: "claude-opus-5-5" }, CATALOG, {
        omitAccount: true,
        parentHarnessByAccountId: new Map([["claude-work", "claude"]]),
      }),
    ).toBe("claude-opus-5-5");
    expect(
      formatProfileDetail(
        {
          id: "x",
          name: "X",
          harnessId: "antigravity",
          model: "claude-opus-5-5",
          permissionId: "full-access",
          reasoningId: "high",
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
          harnessId: "codex",
          model: "m",
          permissionId: "full-access",
          reasoningId: "xhigh",
        },
        [
          {
            harnessId: "codex",
            label: "Codex",
            models: [],
            permissions: [{ id: "full-access", label: "Full access" }],
          },
        ],
      ),
    ).toBe("Full access, Xhigh");
  });
});
