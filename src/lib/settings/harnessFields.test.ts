import { describe, expect, it } from "vitest";
import { groupCatalogByParent } from "../harnesses/harnessAccounts";
import {
  harnessTabSelection,
  permissionsFieldOptions,
  reasoningFieldOptions,
} from "./harnessFields";
import type { HarnessCatalogEntry } from "../harnesses/models";

const claude: HarnessCatalogEntry = {
  provider: "claude",
  label: "Claude",
  models: [
    {
      id: "opus",
      label: "Opus",
      isDefault: true,
      thinkingOptions: [{ id: "high", label: "high" }],
    },
    { id: "haiku", label: "Haiku", thinkingOptions: [] },
  ],
  modes: [{ id: "plan", label: "Plan" }],
};
const work: HarnessCatalogEntry = {
  ...claude,
  provider: "claude-work",
  parentProvider: "claude",
  accountLabel: "Work",
};
const codex: HarnessCatalogEntry = { provider: "codex", label: "Codex", models: [], modes: [] };

const draft = (patch: object = {}) => ({
  provider: "claude",
  model: "",
  thinkingOptionId: "",
  permissionId: "",
  ...patch,
});
const values = (options: readonly { value: string }[]) => options.map((option) => option.value);

describe("harness fields", () => {
  it("selects the parent tab and lists the accounts of the chosen harness", () => {
    const groups = groupCatalogByParent([claude, work, codex], new Map(), []);
    expect(harnessTabSelection(groups, "claude-work")).toEqual({
      activeParent: "claude",
      accounts: [
        { id: "claude", label: "Default" },
        { id: "claude-work", label: "Work" },
      ],
    });
    expect(harnessTabSelection(groups, "codex")).toMatchObject({
      activeParent: "codex",
      accounts: [{ id: "codex" }],
    });
  });

  it("selects no parent tab before a harness is chosen", () => {
    expect(
      harnessTabSelection(groupCatalogByParent([claude, codex], new Map(), []), "").activeParent,
    ).toBe("");
  });

  it("offers the default model's reasoning until a model is picked", () => {
    expect(reasoningFieldOptions(draft(), claude)).toEqual([
      { value: "", label: "Model default" },
      { value: "high", label: "High" },
    ]);
    expect(values(reasoningFieldOptions(draft({ model: "haiku" }), claude))).toEqual([""]);
    expect(values(reasoningFieldOptions(draft(), null))).toEqual([""]);
  });

  it("keeps a saved reasoning or permissions pick the harness no longer offers", () => {
    expect(
      reasoningFieldOptions(draft({ model: "haiku", thinkingOptionId: "max" }), claude).at(-1),
    ).toEqual({
      value: "max",
      label: "Max",
    });
    expect(permissionsFieldOptions(draft({ permissionId: "yolo" }), claude)).toEqual([
      { value: "", label: "Harness default" },
      { value: "plan", label: "Plan" },
      { value: "yolo", label: "yolo" },
    ]);
  });
});
