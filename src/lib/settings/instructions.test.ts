import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyInstructions, type InstructionsFile } from "@ren/protocol/ren/instructions";
import { modelFamily } from "@ren/protocol/ren/model-family";
import {
  addableModels,
  draftInstructionsChip,
  harnessInstructionsSummary,
  harnessRows,
  instructionsChipLabel,
  instructionsLayers,
  instructionsLayerStates,
  instructionsRowBrand,
  modelRows,
  previewInstructions,
} from "./instructions";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../harnesses/accountRegistry";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { makeModel } from "../../test/builders";

const catalog: HarnessCatalogEntry[] = [
  {
    harnessId: "claude",
    label: "Claude Code",
    models: [makeModel("claude-opus-5-5", "Opus 5.5"), makeModel("claude-fable-5-2", "Fable 5.2")],
    permissions: [],
  },
  {
    harnessId: "claude-work",
    label: "Claude Code (work)",
    parentHarnessId: "claude",
    models: [makeModel("claude-opus-5-5", "Opus 5.5")],
    permissions: [],
  },
  {
    harnessId: "antigravity",
    label: "Antigravity",
    models: [
      makeModel("claude-opus-5-5", "Claude Opus 5.5"),
      makeModel("orchestrator", "Orchestrator"),
    ],
    permissions: [],
  },
  {
    harnessId: "codex",
    label: "Codex",
    models: [makeModel("gpt-6.3-astra", "GPT-6.3 Astra")],
    permissions: [],
  },
];
const file = (o: Partial<InstructionsFile> = {}): InstructionsFile => ({
  ...emptyInstructions(),
  ...o,
});
const at = (m: number) => `2026-12-19T10:${String(m).padStart(2, "0")}:00.000Z`;

beforeEach(() =>
  setRegisteredAlternateAccounts([{ id: "claude-work", parentHarnessId: "claude", label: "work" }]),
);
afterEach(() => resetRegisteredAlternateAccounts());

describe("instructions contract", () => {
  it("groups harnesses/families/exact models, deduplicates extended accounts, and summarizes pointer rows", () => {
    expect(previewInstructions("\n  \n  Be terse.\nUse tables.")).toBe("Be terse.");
    expect(previewInstructions("   \n")).toBeNull();
    const rows = harnessRows(
      file({
        harnesses: {
          claude: { text: "Claude", updatedAt: at(1) },
          gemini: { text: "Gone", updatedAt: at(1) },
        },
      }),
      catalog,
    );
    expect(rows.active.map((r) => r.key)).toEqual(["antigravity", "claude", "codex"]);
    expect(rows.missing.map((r) => r.key)).toEqual(["gemini"]);

    const models = modelRows(
      file({
        families: { opus: { text: "Opus", updatedAt: at(1) } },
        models: {
          orchestrator: { text: "", updatedAt: at(1) },
          "claude-opus-5-5": { text: "Stray", updatedAt: at(1) },
        },
      }),
      catalog,
    );
    expect(models.map((r) => [r.scope, r.key, r.harnesses])).toEqual([
      ["family", "opus", ["antigravity", "claude"]],
      ["model", "orchestrator", ["antigravity"]],
    ]);
    expect(
      addableModels(file({ families: { opus: { text: "x", updatedAt: at(1) } } }), catalog).map(
        (r) => `${r.scope}:${r.key}`,
      ),
    ).toEqual(["family:fable", "family:gpt-6", "model:orchestrator"]);

    const stored = file({
      harnesses: { claude: { text: "C", updatedAt: at(1) } },
      families: { opus: { text: "O", updatedAt: at(1) } },
    });
    expect(harnessInstructionsSummary(stored, catalog, "claude-work")).toEqual({
      names: ["Claude Code", "Opus", "Fable"],
      count: 2,
    });
    expect(
      instructionsChipLabel(instructionsLayers(stored, "claude-work", "claude-opus-5-5", catalog)),
    ).toBe("Instructions: Claude Code, Opus");
    expect(
      draftInstructionsChip(stored, "antigravity", "claude-opus-5-5", catalog)?.target,
    ).toEqual({ scope: "family", key: "opus", label: "Opus" });
  });

  it("tracks live vs after-reload layer states and resolves family/model brands", () => {
    const stored = file({
      harnesses: {
        claude: { text: "C", updatedAt: at(1) },
        antigravity: { text: "A", updatedAt: at(1) },
      },
      families: { opus: { text: "O", updatedAt: at(1) }, fable: { text: "F", updatedAt: at(1) } },
    });
    const states = (
      source: typeof stored,
      current: { harnessId: string; model: string },
      applied: { provider: string; at: string } | null,
    ) => instructionsLayerStates(source, current, applied, catalog).map((l) => l.state);
    const opus = { harnessId: "claude", model: "claude-opus-5-5" };
    const edited = file({ ...stored, harnesses: { claude: { text: "New", updatedAt: at(9) } } });
    expect(
      states(stored, { ...opus, harnessId: "claude-work" }, { provider: "claude-work", at: at(5) }),
    ).toEqual(["live", "live"]);
    expect(states(edited, opus, { provider: "claude", at: at(5) })).toEqual([
      "after-reload",
      "live",
    ]);
    expect(states(stored, opus, { provider: "antigravity", at: at(5) })).toEqual([
      "after-reload",
      "after-reload",
    ]);
    expect(states(stored, opus, null)).toEqual(["after-reload", "after-reload"]);

    expect(
      instructionsRowBrand({
        scope: "family",
        key: modelFamily("gpt-6.3-astra")!.key,
        harnesses: [],
      }),
    ).toBe("openai");
    expect(
      instructionsRowBrand({ scope: "model", key: "orchestrator", harnesses: ["antigravity"] }),
    ).toBe("gemini");
    expect(instructionsRowBrand({ scope: "model", key: "orchestrator", harnesses: [] })).toBe(
      "generic",
    );
  });
});
