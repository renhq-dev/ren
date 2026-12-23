import { describe, expect, it } from "vitest";
import type { HarnessCatalogEntry } from "../harnesses/models";
import {
  blankProfileDraft,
  dropDraftOptions,
  isDraftDirty,
  profileOptionsTarget,
  profileDraft,
  profileHarnesses,
  profileUpsertInput,
  savedProfileId,
  selectDraftHarness,
  selectDraftModel,
  setDraftOption,
  withSelected,
} from "./profileEditor";
import type { Profile } from "../harnesses/profiles";

const claude: HarnessCatalogEntry = {
  provider: "claude",
  label: "Claude",
  defaultModeId: "default",
  models: [
    {
      id: "opus",
      label: "Opus",
      isDefault: true,
      thinkingOptions: [
        { id: "high", label: "High" },
        { id: "low", label: "Low" },
      ],
      defaultThinkingOptionId: "high",
    },
    { id: "haiku", label: "Haiku", thinkingOptions: [{ id: "low", label: "Low" }] },
  ],
  modes: [
    { id: "plan", label: "Plan" },
    { id: "default", label: "Default" },
  ],
};

const codex: HarnessCatalogEntry = {
  provider: "codex",
  label: "Codex",
  models: [{ id: "gpt", label: "GPT", thinkingOptions: [] }],
  modes: [{ id: "auto", label: "Auto" }],
};

const saved: Profile = {
  id: "opus-extra",
  name: "Opus Extra",
  provider: "claude",
  model: "opus",
  thinkingOptionId: "high",
  modeId: "plan",
  options: { fast_mode: true, retired: "x" },
  notes: "Big jobs",
};

describe("profile editor drafts", () => {
  it("starts a new profile on the first harness's defaults, with fresh options apart from the initial snapshot", () => {
    const draft = blankProfileDraft([claude, codex]);
    expect(draft).toMatchObject({
      name: "",
      provider: "claude",
      model: "opus",
      thinkingOptionId: "high",
      permissionId: "default",
      original: null,
    });
    expect(draft.options).not.toBe(draft.initial.options);
    expect(isDraftDirty(draft)).toBe(false);
    expect(blankProfileDraft([])).toMatchObject({
      provider: "antigravity",
      model: "",
      permissionId: "",
    });
  });

  it("opens a saved profile without sharing its options with the profile or the initial snapshot", () => {
    const draft = profileDraft(saved);
    expect(draft.original).toBe(saved);
    expect(draft.options).toEqual(saved.options);
    expect(draft.options).not.toBe(saved.options);
    expect(draft.options).not.toBe(draft.initial.options);
    expect(isDraftDirty(setDraftOption(draft, "fast_mode", false))).toBe(true);
    expect(saved.options).toEqual({ fast_mode: true, retired: "x" });
  });

  it("is dirty only on a real change, ignoring option order and cleared values", () => {
    const draft = profileDraft(saved);
    expect(isDraftDirty(null)).toBe(false);
    expect(isDraftDirty({ ...draft, options: { retired: "x", fast_mode: true, gone: null } })).toBe(
      false,
    );
    expect(isDraftDirty({ ...draft, name: "Opus" })).toBe(true);
    expect(isDraftDirty({ ...draft, systemPrompt: "Be brief" })).toBe(true);
  });

  it("keeps an explicit false for a toggle and deletes a select set back to Harness default", () => {
    const draft = profileDraft(saved);
    expect(setDraftOption(draft, "fast_mode", false).options).toEqual({
      fast_mode: false,
      retired: "x",
    });
    expect(setDraftOption(draft, "retired", "").options).toEqual({ fast_mode: true });
  });

  it("resets the model, reasoning, permissions, and options when the harness changes", () => {
    const draft = profileDraft(saved);
    expect(selectDraftHarness(draft, "claude", claude)).toBe(draft);
    expect(selectDraftHarness(draft, "codex", codex)).toMatchObject({
      provider: "codex",
      model: "gpt",
      thinkingOptionId: "",
      permissionId: "auto",
      options: {},
    });
  });

  it("keeps a reasoning pick the new model offers, and falls back to its default otherwise", () => {
    const draft = profileDraft(saved);
    expect(selectDraftModel(draft, "opus", claude)).toBe(draft);
    expect(
      selectDraftModel({ ...draft, thinkingOptionId: "low" }, "haiku", claude).thinkingOptionId,
    ).toBe("low");
    expect(selectDraftModel(draft, "haiku", claude)).toMatchObject({
      model: "haiku",
      thinkingOptionId: "low",
    });
    expect(
      selectDraftModel({ ...draft, thinkingOptionId: "" }, "haiku", claude).thinkingOptionId,
    ).toBe("");
    expect(selectDraftModel({ ...draft, model: "haiku" }, "", claude)).toMatchObject({
      model: "",
      thinkingOptionId: "high",
    });
  });

  it("drops only removed keys the draft holds, and returns the same draft when none apply", () => {
    const draft = profileDraft(saved);
    expect(dropDraftOptions(draft, ["other"])).toBe(draft);
    expect(dropDraftOptions(draft, ["retired", "other"]).options).toEqual({ fast_mode: true });
  });

  it("targets the harness default model when none is picked, and nothing without one", () => {
    const draft = blankProfileDraft([claude]);
    expect(profileOptionsTarget(draft, claude)).toBe("claude/opus");
    expect(profileOptionsTarget({ ...draft, model: "" }, claude)).toBe("claude/opus");
    expect(profileOptionsTarget({ ...draft, model: "" }, null)).toBeNull();
  });

  it("adds an unknown saved harness and keeps an unknown saved pick selectable", () => {
    expect(profileHarnesses([claude], "claude")).toEqual([claude]);
    expect(profileHarnesses([claude], "gemini").at(-1)).toMatchObject({
      provider: "gemini",
      models: [],
    });
    const modes = withSelected(claude.modes, "yolo", (id) => ({ id, label: id }));
    expect(modes.map((m) => m.id)).toEqual(["plan", "default", "yolo"]);
    expect(withSelected(claude.modes, "plan", (id) => ({ id, label: id }))).toBe(claude.modes);
    expect(withSelected(claude.modes, "", (id) => ({ id, label: id }))).toBe(claude.modes);
  });
});

describe("profile save input", () => {
  it("trims fields, omits blanks and cleared options, and keeps the original ID", () => {
    const draft = {
      ...profileDraft(saved),
      name: "  Opus Extra  ",
      notes: "   ",
      systemPrompt: " Be brief ",
      permissionId: "",
      options: { fast_mode: false, gone: null, unset: undefined },
    };
    expect(profileUpsertInput(draft)).toEqual({
      id: "opus-extra",
      name: "Opus Extra",
      provider: "claude",
      model: "opus",
      thinkingOptionId: "high",
      options: { fast_mode: false },
      systemPrompt: "Be brief",
    });
    expect(profileUpsertInput({ ...draft, name: "  " })).toBeNull();
  });

  it("returns focus to the original profile, or finds a new one by name and harness", () => {
    const draft = { ...blankProfileDraft([claude]), name: "Quick" };
    const input = profileUpsertInput(draft)!;
    expect(input).not.toHaveProperty("id");
    const list: Profile[] = [saved, { id: "quick", name: "Quick", provider: "claude" }];
    expect(savedProfileId(draft, input, list)).toBe("quick");
    expect(savedProfileId(draft, input, [saved])).toBeNull();
    const edited = profileDraft(saved);
    expect(savedProfileId(edited, profileUpsertInput(edited)!, [])).toBe("opus-extra");
  });
});
