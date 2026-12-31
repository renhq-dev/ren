import { describe, expect, it } from "vitest";
import { ProjectDefaultSchema } from "./plugin-rpc-schemas.js";
import { DEFAULT_SIDEBAR_STATE, normalizeSidebarState } from "./sidebar.js";

const STORED_WITHOUT_USAGE = {
  version: 1,
  rev: 12,
  folders: [{ id: "f1", name: "Work" }],
  agentFolders: { t1: "f1" },
  pinnedIds: ["t1"],
  unreadIds: [],
  sortMode: "recent",
  recentDestinations: [],
  lastProvider: "claude",
  providerPrefs: {},
};

it("rejects harness defaults on the wire and drops only those defaults on load", () => {
  const legacy = { kind: "harness", provider: "claude" };
  const profile = { kind: "profile", profileId: "fast" };
  expect(ProjectDefaultSchema.safeParse(legacy).success).toBe(false);
  expect(ProjectDefaultSchema.parse(profile)).toEqual(profile);
  expect(
    normalizeSidebarState({
      ...STORED_WITHOUT_USAGE,
      projectDefaults: { a: legacy, b: profile },
    }),
  ).toEqual({ ...STORED_WITHOUT_USAGE, projectDefaults: { b: profile } });
});

it("accepts a reset for an existing preference at the limit and drops further providers", () => {
  const providerPrefs = Object.fromEntries(
    Array.from({ length: 16 }, (_, i) => [`p${i}`, { modelId: "old" }]),
  );
  const state = normalizeSidebarState({
    providerPrefs: {
      ...providerPrefs,
      " p0 ": { thinkingOptionId: null, modeId: null, modelId: " " },
      extra: { modelId: "new" },
    },
  });
  expect(state.providerPrefs).toEqual({
    ...providerPrefs,
    p0: { thinkingOptionId: null, modeId: null },
  });
});

describe("sidebar state usage preferences", () => {
  it("leaves usage fields absent when stored state has none", () => {
    const state = normalizeSidebarState(STORED_WITHOUT_USAGE);
    expect(state).toEqual(STORED_WITHOUT_USAGE);
    expect("usagePins" in state).toBe(false);
    expect("usageOrder" in state).toBe(false);
    expect("usageHidden" in state).toBe(false);
    expect(JSON.parse(JSON.stringify(state))).toEqual(STORED_WITHOUT_USAGE);
    expect("usagePins" in DEFAULT_SIDEBAR_STATE).toBe(false);
    expect("usageOrder" in normalizeSidebarState(null)).toBe(false);
    expect("usageHidden" in normalizeSidebarState(null)).toBe(false);
  });

  it("keeps an explicit empty pin list distinct from no customization", () => {
    const state = normalizeSidebarState({
      ...STORED_WITHOUT_USAGE,
      usagePins: [],
      usageOrder: [],
      usageHidden: [],
    });
    expect(state.usagePins).toEqual([]);
    expect(state.usageOrder).toEqual([]);
    expect(state.usageHidden).toEqual([]);
    const roundTripped = normalizeSidebarState(JSON.parse(JSON.stringify(state)));
    expect(roundTripped.usagePins).toEqual([]);
    expect(roundTripped.usageOrder).toEqual([]);
    expect(roundTripped.usageHidden).toEqual([]);
  });

  it("drops malformed usage fields instead of inventing a customization", () => {
    const state = normalizeSidebarState({
      ...STORED_WITHOUT_USAGE,
      usagePins: "claude:1/window/weekly",
      usageOrder: { 0: "codex:1" },
      usageHidden: "codex:1",
    });
    expect("usagePins" in state).toBe(false);
    expect("usageOrder" in state).toBe(false);
    expect("usageHidden" in state).toBe(false);
  });

  it("trims, dedupes, and caps pin, order, and hidden keys while keeping their order", () => {
    const state = normalizeSidebarState({
      ...STORED_WITHOUT_USAGE,
      usagePins: [
        " codex:1/balance/credits ",
        "claude:1/window/weekly",
        4,
        "",
        null,
        "claude:1/window/weekly",
      ],
      usageOrder: ["codex:1", "claude:1", "codex:1", "  "],
      usageHidden: [" codex:1 ", "claude:1/window/weekly", "", null, 7, "codex:1"],
    });
    expect(state.usagePins).toEqual(["codex:1/balance/credits", "claude:1/window/weekly"]);
    expect(state.usageOrder).toEqual(["codex:1", "claude:1"]);
    expect(state.usageHidden).toEqual(["codex:1", "claude:1/window/weekly"]);

    const many = Array.from({ length: 80 }, (_, i) => `report:${i}`);
    const capped = normalizeSidebarState({
      ...STORED_WITHOUT_USAGE,
      usageOrder: many,
      usagePins: many,
      usageHidden: many,
    });
    expect(capped.usageOrder).toHaveLength(64);
    expect(capped.usageOrder?.[0]).toBe("report:0");
    expect(capped.usageHidden).toHaveLength(64);
    expect(capped.usageHidden?.[0]).toBe("report:0");
    expect(capped.usageHidden?.[63]).toBe("report:63");
    expect(capped.usagePins?.[0]).toBe("report:16");
    expect(capped.usagePins?.[63]).toBe("report:79");
  });

  it("omits usageUnpinned when empty and caps it keeping the latest unpins", () => {
    expect("usageUnpinned" in DEFAULT_SIDEBAR_STATE).toBe(false);
    expect("usageUnpinned" in normalizeSidebarState(STORED_WITHOUT_USAGE)).toBe(false);
    expect(
      "usageUnpinned" in normalizeSidebarState({ ...STORED_WITHOUT_USAGE, usageUnpinned: [] }),
    ).toBe(false);
    expect(
      "usageUnpinned" in
        normalizeSidebarState({ ...STORED_WITHOUT_USAGE, usageUnpinned: "antigravity:1/api-key" }),
    ).toBe(false);

    const many = Array.from({ length: 80 }, (_, i) => `report:${i}/api-key`);
    const capped = normalizeSidebarState({ ...STORED_WITHOUT_USAGE, usageUnpinned: many });
    expect(capped.usageUnpinned).toHaveLength(64);
    expect(capped.usageUnpinned?.[0]).toBe("report:16/api-key");
    expect(capped.usageUnpinned?.[63]).toBe("report:79/api-key");
  });
});

describe("new thread defaults", () => {
  it("keeps only safe project IDs and explicit main checkouts", () => {
    const state = normalizeSidebarState({
      defaultProjectId: " repo ",
      projectLocationDefaults: {
        " repo ": "main",
        constructor: "main",
        toString: "main",
        " hasOwnProperty ": "main",
        " ": "main",
        builtin: "worktree",
        other: "existing",
      },
    });
    expect(state).toEqual({
      ...DEFAULT_SIDEBAR_STATE,
      defaultProjectId: "repo",
      projectLocationDefaults: { repo: "main" },
    });
    expect(
      normalizeSidebarState({
        defaultProjectId: " __proto__ ",
        projectLocationDefaults: { repo: "worktree" },
      }),
    ).toEqual(DEFAULT_SIDEBAR_STATE);
  });

  it("bounds checkout defaults and project IDs", () => {
    const state = normalizeSidebarState({
      defaultProjectId: "x".repeat(150),
      projectLocationDefaults: Object.fromEntries(
        Array.from({ length: 300 }, (_, i) => ["p" + i, "main"]),
      ),
    });
    expect(state.defaultProjectId).toHaveLength(128);
    expect(Object.keys(state.projectLocationDefaults ?? {})).toHaveLength(256);
  });
});
