import { describe, expect, it } from "vitest";
import {
  filterModelOptions,
  includeCurrentModel,
  matchesSpecialOption,
  mergeSavedModelsIntoCatalog,
  modelPickerCatalog,
} from "./modelPicker";
import type { HarnessCatalogEntry, ModelOption } from "./models";
import { must } from "../../test/assert";

const models: ModelOption[] = [
  { id: "claude-opus-5-5", label: "Opus 5.5", description: "Deep reasoning", thinkingOptions: [] },
  {
    id: "claude-sonnet-5-5",
    label: "Sonnet 5.5",
    description: "Balanced daily driver",
    thinkingOptions: [],
  },
  { id: "claude-haiku-4", label: "Haiku 4", legacy: true, thinkingOptions: [] },
];

const catalog: HarnessCatalogEntry[] = [
  { provider: "claude", label: "Claude Code", models, modes: [] },
];

describe("modelPicker helpers", () => {
  it("keeps a visible account under its original parent until the open picker releases it", () => {
    const entry = { ...must(catalog[0]), provider: "work", parentProvider: "claude" };
    const open = modelPickerCatalog([entry]);
    const live = modelPickerCatalog([{ ...entry, parentProvider: "codex" }]);
    expect(live.parentFor(" WORK ", open.groups)).toBe("claude");
    expect(live.parentFor("work")).toBe("codex");
    expect(live.showTabs("codex")).toBe(false);
    expect(live.showTabs("claude")).toBe(true);
  });

  it("filters models across label, id, and description with multi-term queries", () => {
    expect(filterModelOptions(models, "")).toEqual(models);
    expect(filterModelOptions(models, "daily sonnet").map((m) => m.id)).toEqual([
      "claude-sonnet-5-5",
    ]);
    expect(filterModelOptions(models, "haiku-4").map((m) => m.id)).toEqual(["claude-haiku-4"]);
    expect(filterModelOptions(models, "deep opus").map((m) => m.id)).toEqual(["claude-opus-5-5"]);
    expect(filterModelOptions(models, "nope")).toEqual([]);
  });

  it("matches special options on label and detail", () => {
    expect(matchesSpecialOption("Auto", "Fastest available", "")).toBe(true);
    expect(matchesSpecialOption("Auto", "Fastest available", "fastest")).toBe(true);
    expect(matchesSpecialOption("Harness default", undefined, "default")).toBe(true);
    expect(matchesSpecialOption("Harness default", undefined, "opus")).toBe(false);
  });

  it("merges missing saved models and providers without mutating the catalog", () => {
    const merged = mergeSavedModelsIntoCatalog(catalog, [
      { provider: "claude", model: "custom-model" },
      { provider: "claude", model: null },
      { provider: "legacy-harness", model: "old-1" },
      null,
    ]);
    expect(must(catalog[0]).models).toHaveLength(3);
    expect(merged.map((entry) => entry.provider)).toEqual(["claude", "legacy-harness"]);
    expect(must(merged[0]).models.map((m) => [m.id, m.label])).toEqual([
      ["claude-opus-5-5", "Opus 5.5"],
      ["claude-sonnet-5-5", "Sonnet 5.5"],
      ["claude-haiku-4", "Haiku 4"],
      ["custom-model", "custom-model"],
      ["", "Harness default"],
    ]);
    expect(must(merged[1]).models.map((m) => m.id)).toEqual(["old-1"]);
  });

  it("does not synthesize disabled providers back into the browsable catalog", () => {
    const merged = mergeSavedModelsIntoCatalog(
      catalog,
      [{ provider: "claude-alt", model: "claude-haiku-5-5" }],
      new Set(["claude-alt"]),
    );
    expect(merged.map((entry) => entry.provider)).toEqual(["claude"]);
  });

  it("keeps or synthesizes a current model in single-harness mode", () => {
    expect(includeCurrentModel(must(catalog[0]), "claude", "claude-opus-5-5")).toBe(catalog[0]);
    const appended = includeCurrentModel(must(catalog[0]), "claude", "custom-id");
    expect(appended.models.at(-1)?.id).toBe("custom-id");
    expect(must(catalog[0]).models).toHaveLength(3);
    const synthesized = includeCurrentModel(null, "codex", "gpt-6");
    expect(synthesized.provider).toBe("codex");
    expect(synthesized.models.map((m) => m.id)).toEqual(["gpt-6"]);
  });
});
