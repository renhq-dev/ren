import { describe, expect, it } from "vitest";
import {
  applyInstructionsChange,
  emptyInstructions,
  parseAppliedOpens,
  parseInstructionsFile,
  recordAppliedOpen,
  resolveLayers,
  type InstructionsFile,
} from "./instructions.js";
import { InstructionsChangeSchema } from "./plugin-rpc-schemas.js";

const NOW = "2026-12-19T10:00:00.000Z";
const entry = (text: string) => ({ text, updatedAt: NOW });
const opusFamily = (model: string) =>
  model.includes("opus") ? { key: "opus", label: "Opus" } : null;

describe("instructions storage", () => {
  it("round-trips a saved file and drops malformed entries", () => {
    let file = emptyInstructions();
    file = applyInstructionsChange(
      file,
      { scope: "harness", key: "claude", text: "Prefer small diffs." },
      NOW,
    );
    file = applyInstructionsChange(file, { scope: "family", key: "opus", text: "" }, NOW);
    file = applyInstructionsChange(
      file,
      { scope: "model", key: "kimi-k3", text: "Be brief." },
      NOW,
    );
    expect(parseInstructionsFile(JSON.parse(JSON.stringify(file)))).toEqual(file);
    expect(file.families).toEqual({ opus: entry("") });

    expect(
      parseInstructionsFile({
        harnesses: {
          claude: { text: 7 },
          codex: entry("ok"),
          "": entry("x"),
          ["__proto__"]: entry("x"),
        },
        families: [],
        models: { long: entry("x".repeat(4001)) },
      }),
    ).toEqual({ harnesses: { codex: entry("ok") }, families: {}, models: {} });
    expect(parseInstructionsFile("nope")).toEqual(emptyInstructions());
  });

  it("clears a harness row back to nothing, keeps an emptied model row, and removes rows on request", () => {
    let file = applyInstructionsChange(
      emptyInstructions(),
      { scope: "harness", key: "codex", text: "x" },
      NOW,
    );
    file = applyInstructionsChange(file, { scope: "harness", key: "codex", text: " " }, NOW);
    expect(file.harnesses).toEqual({});
    file = applyInstructionsChange(file, { scope: "family", key: "opus", text: "x" }, NOW);
    file = applyInstructionsChange(file, { scope: "family", key: "opus", text: "" }, NOW);
    expect(file.families).toEqual({ opus: entry("") });
    file = applyInstructionsChange(file, { scope: "family", key: "opus", remove: true }, NOW);
    expect(file.families).toEqual({});
  });

  it("accepts only well-formed changes", () => {
    expect(
      InstructionsChangeSchema.safeParse({ scope: "family", key: "opus", text: "x" }),
    ).toMatchObject({
      success: true,
      data: { scope: "family", key: "opus", text: "x" },
    });
    expect(
      InstructionsChangeSchema.safeParse({ scope: "model", key: "m", remove: true }),
    ).toMatchObject({
      success: true,
      data: { scope: "model", key: "m", remove: true },
    });
    expect(
      InstructionsChangeSchema.safeParse({ scope: "profile", key: "x", text: "x" }).success,
    ).toBe(false);
    expect(
      InstructionsChangeSchema.safeParse({ scope: "family", key: " ", text: "x" }).success,
    ).toBe(false);
    expect(InstructionsChangeSchema.safeParse({ scope: "family", key: "opus" }).success).toBe(
      false,
    );
    expect(
      InstructionsChangeSchema.safeParse({ scope: "family", key: "opus", text: "x".repeat(4001) })
        .success,
    ).toBe(false);
    expect(InstructionsChangeSchema.safeParse(null).success).toBe(false);
  });

  it("keeps the newest opens up to the cap", () => {
    let opens = parseAppliedOpens({
      bad: { provider: 1 },
      t0: { provider: "claude", model: null, at: "a" },
    });
    expect(opens).toEqual({ t0: { provider: "claude", at: "a" } });
    opens = recordAppliedOpen(opens, "t1", { provider: "codex", at: "b" }, 2);
    opens = recordAppliedOpen(opens, "t2", { provider: "codex", at: "c" }, 2);
    expect(Object.keys(opens).slice().sort()).toEqual(["t1", "t2"]);
    opens = recordAppliedOpen(opens, "t1", { provider: "claude", at: "d" }, 2);
    expect(opens.t1).toEqual({ provider: "claude", at: "d" });
  });
});

describe("resolveLayers", () => {
  const file: InstructionsFile = {
    harnesses: { claude: entry("Harness text."), codex: entry("  ") },
    families: { opus: entry("Opus text.") },
    models: {
      "claude-opus-5-5": entry("Exact text."),
      "kimi-k3": entry("Kimi text."),
      empty: entry(""),
    },
  };

  it("appends the harness, then the family, and skips the exact row when a family matches", () => {
    expect(resolveLayers(file, "claude", "claude-opus-5-5", opusFamily)).toEqual([
      { scope: "harness", key: "claude", text: "Harness text." },
      { scope: "family", key: "opus", text: "Opus text." },
    ]);
  });

  it("uses the exact model only for a model outside every family, so clearing a family never wakes an exact row", () => {
    expect(resolveLayers(file, "antigravity", "kimi-k3", opusFamily)).toEqual([
      { scope: "model", key: "kimi-k3", text: "Kimi text." },
    ]);
    expect(
      resolveLayers({ ...file, families: {} }, "claude", "claude-opus-5-5", opusFamily),
    ).toEqual([{ scope: "harness", key: "claude", text: "Harness text." }]);
  });

  it("skips empty layers and an unknown model", () => {
    expect(resolveLayers(file, "codex", "empty", opusFamily)).toEqual([]);
    expect(resolveLayers(file, "codex", null, opusFamily)).toEqual([]);
    expect(resolveLayers(file, "claude", "mystery-1", opusFamily)).toEqual([
      { scope: "harness", key: "claude", text: "Harness text." },
    ]);
  });
});
