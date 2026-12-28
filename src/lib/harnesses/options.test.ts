import { mergeOptionValues } from "../daemon/profileRecords";
import { describe, expect, it } from "vitest";
import {
  activeChoiceLabel,
  closesOptionsMenu,
  countActiveOptions,
  isOptionNonDefault,
  optionsAreLive,
  optionsToolbarMode,
  parseHarnessOptions,
  reconcileOptionValues,
  resolveOptionValue,
  toolbarOptions,
} from "./options";
import { must } from "../../test/assert";

const fast = { type: "toggle" as const, key: "fast_mode", label: "Fast" };
const preset = { type: "toggle" as const, key: "web", label: "Web", defaultValue: true };
const tier = {
  type: "select" as const,
  key: "service_tier",
  label: "Speed",
  defaultValue: "default",
  choices: [
    { value: "flex", label: "Flex" },
    { value: "default", label: "Normal" },
    { value: "priority", label: "Fast" },
  ],
};
const unset = { ...tier, key: "unset", defaultValue: undefined };

describe("parseHarnessOptions", () => {
  it("keeps the fields each control needs", () => {
    const raw = [
      { ...fast, icon: "zap", description: "Lower latency", tooltip: "Toggle fast mode", other: 1 },
      { ...tier, desktopTrigger: "icon" },
    ];
    expect(parseHarnessOptions(raw)).toEqual([
      { ...fast, icon: "zap", description: "Lower latency", tooltip: "Toggle fast mode" },
      tier,
    ]);
  });

  it("skips malformed and duplicate entries and repairs what it can", () => {
    const raw = [
      null,
      "fast",
      { type: "toggle", label: "No key" },
      { type: "slider", key: "x", label: "X" },
      { type: "select", key: "no_choices", label: "None", choices: [] },
      { type: "select", key: "bad_choices", label: "Bad" },
      { type: "toggle", key: "a", defaultValue: "yes" },
      { type: "toggle", key: "a", label: "Again" },
      { type: "select", key: "b", label: "B", choices: [null, { label: "x" }, { value: "v" }] },
    ];
    expect(parseHarnessOptions(raw)).toEqual([
      { type: "toggle", key: "a", label: "a" },
      { type: "select", key: "b", label: "B", choices: [{ value: "v", label: "v" }] },
    ]);
    expect(parseHarnessOptions(undefined)).toEqual([]);
  });
});

describe("resolveOptionValue", () => {
  it("reads the chosen option, then the host default, then the control default", () => {
    expect(resolveOptionValue(fast, { fast_mode: false }, { fast_mode: true })).toBe(false);
    expect(resolveOptionValue(fast, null, { fast_mode: true })).toBe(true);
    expect(resolveOptionValue(fast, null)).toBe(false);
    expect(resolveOptionValue(preset, {})).toBe(true);
    expect(resolveOptionValue(tier, { service_tier: "flex" })).toBe("flex");
    expect(resolveOptionValue(tier, {})).toBe("default");
    expect(resolveOptionValue(unset, {})).toBe("flex");
  });

  it("ignores values the control cannot show", () => {
    expect(resolveOptionValue(fast, { fast_mode: "on" })).toBe(false);
    expect(resolveOptionValue(tier, { service_tier: "gone" })).toBe("default");
  });
});

describe("active options", () => {
  it("counts only options that differ from their own default", () => {
    const controls = [fast, preset, tier, unset];
    expect(countActiveOptions(controls, {})).toBe(0);
    expect(countActiveOptions(controls, { fast_mode: false, web: true, unset: "flex" })).toBe(0);
    expect(
      countActiveOptions(controls, { fast_mode: true, web: false, service_tier: "priority" }),
    ).toBe(3);
    expect(isOptionNonDefault(fast, null, { fast_mode: true })).toBe(true);
    expect(isOptionNonDefault(fast, { fast_mode: false }, { fast_mode: true })).toBe(false);
  });
});

describe("toolbar options", () => {
  it("puts one to three options on the toolbar and leaves more in the overflow menu", () => {
    expect(toolbarOptions([])).toBeNull();
    expect(toolbarOptions([fast])).toEqual([fast]);
    expect(toolbarOptions([fast, preset, tier])).toEqual([fast, preset, tier]);
    expect(toolbarOptions([fast, preset, tier, unset])).toBeNull();
  });

  it("moves toolbar options into the overflow menu at each option count's column width", () => {
    expect(optionsToolbarMode(1, 574)).toBe("overflow");
    expect(optionsToolbarMode(1, 574.5)).toBe("toolbar");
    expect(optionsToolbarMode(1, 575)).toBe("toolbar");
    expect(optionsToolbarMode(2, 614)).toBe("overflow");
    expect(optionsToolbarMode(2, 615)).toBe("toolbar");
    expect(optionsToolbarMode(3, 639)).toBe("overflow");
    expect(optionsToolbarMode(3, 640)).toBe("toolbar");
    expect(optionsToolbarMode(3, 600)).toBe("overflow");
    expect(optionsToolbarMode(1, 600)).toBe("toolbar");
    expect(optionsToolbarMode(3, 656)).toBe("toolbar");
    expect(optionsToolbarMode(3, 656, 176)).toBe("overflow");
    expect(optionsToolbarMode(1, 760, 176)).toBe("toolbar");
  });

  it("keeps more than three options in the overflow menu and shows nothing without options", () => {
    expect(optionsToolbarMode(4, 1200)).toBe("overflow");
    expect(optionsToolbarMode(4, null)).toBe("overflow");
    expect(optionsToolbarMode(0, 1200)).toBeNull();
    expect(optionsToolbarMode(0, null)).toBeNull();
  });

  it("shows toolbar options until the column is measured", () => {
    expect(optionsToolbarMode(2, null)).toBe("toolbar");
  });

  it("closes an open options menu only when its trigger is swapped out", () => {
    expect(closesOptionsMenu("option:fast_mode", "toolbar", "overflow")).toBe(true);
    expect(closesOptionsMenu("options", "overflow", "toolbar")).toBe(true);
    expect(closesOptionsMenu("options", "overflow", null)).toBe(true);
    expect(closesOptionsMenu("option:fast_mode", "toolbar", "toolbar")).toBe(false);
    expect(closesOptionsMenu("options", "overflow", "overflow")).toBe(false);
    expect(closesOptionsMenu("model", "toolbar", "overflow")).toBe(false);
    expect(closesOptionsMenu("permissions", "overflow", "toolbar")).toBe(false);
    expect(closesOptionsMenu(null, "toolbar", "overflow")).toBe(false);
  });

  it("names a select's choice only while it differs from the default", () => {
    expect(activeChoiceLabel(tier, null)).toBeNull();
    expect(activeChoiceLabel(tier, { service_tier: "default" })).toBeNull();
    expect(activeChoiceLabel(tier, { service_tier: "priority" })).toBe("Fast");
    expect(activeChoiceLabel(tier, null, { service_tier: "flex" })).toBe("Flex");
    expect(
      activeChoiceLabel(tier, { service_tier: "default" }, { service_tier: "flex" }),
    ).toBeNull();
  });
});

describe("option patches", () => {
  it("overrides a host default with an explicit off", () => {
    const options = mergeOptionValues(null, { [fast.key]: false });
    expect(options).toEqual({ fast_mode: false });
    expect(resolveOptionValue(fast, options, { fast_mode: true })).toBe(false);
  });

  it("merges by key, removes resets, and ends at null when nothing is left", () => {
    const base = { fast_mode: true, nested: { a: 1 } };
    expect(mergeOptionValues(base, { service_tier: "flex" })).toEqual({
      ...base,
      service_tier: "flex",
    });
    expect(mergeOptionValues(base, { nested: { b: 2 } })).toEqual({
      fast_mode: true,
      nested: { b: 2 },
    });
    expect(mergeOptionValues(base, { fast_mode: null })).toEqual({ nested: { a: 1 } });
    expect(mergeOptionValues({ fast_mode: true }, { fast_mode: null })).toBeNull();
    expect(base).toEqual({ fast_mode: true, nested: { a: 1 } });
  });
});

describe("a choice with an empty value", () => {
  it("survives parsing and reads as a normal default", () => {
    const [effort] = parseHarnessOptions([
      {
        type: "select",
        key: "agent",
        label: "Agent",
        defaultValue: "",
        choices: [
          { value: "", label: "Default" },
          { value: "custom", label: "Custom" },
          { value: "", label: " " },
        ],
      },
    ]);
    expect(effort).toMatchObject({
      defaultValue: "",
      choices: [
        { value: "", label: "Default" },
        { value: "custom", label: "Custom" },
      ],
    });
    expect(countActiveOptions([must(effort)], {})).toBe(0);
    const custom = mergeOptionValues(null, { agent: "custom" });
    expect(countActiveOptions([must(effort)], custom)).toBe(1);
    const back = mergeOptionValues(custom, { agent: "" });
    expect(back).toEqual({ agent: "" });
    expect(resolveOptionValue(must(effort), back, { agent: "custom" })).toBe("");
    expect(countActiveOptions([must(effort)], back)).toBe(0);
  });
});

describe("reconcileOptionValues", () => {
  it("keeps only options a control offers with a value it accepts", () => {
    const options = { fast_mode: false, web: "yes", service_tier: "flex", sandbox: { net: true } };
    expect(reconcileOptionValues(options, [fast, preset, tier])).toStrictEqual({
      fast_mode: false,
      service_tier: "flex",
    });
    expect(reconcileOptionValues({ service_tier: "gone" }, [tier])).toBeNull();
    expect(reconcileOptionValues({ fast_mode: true }, [])).toBeNull();
    expect(reconcileOptionValues(null, [fast])).toBeNull();
  });
});

describe("optionsAreLive", () => {
  it("counts a missing option as its default, but never guesses for unknown ones", () => {
    expect(optionsAreLive({}, { fast_mode: false, service_tier: "default" }, [fast, tier])).toBe(
      true,
    );
    expect(optionsAreLive({ fast_mode: true }, { fast_mode: false }, [fast])).toBe(false);
    expect(optionsAreLive({}, { service_tier: "gone" }, [tier])).toBe(false);
    expect(optionsAreLive({}, { other: false }, [fast])).toBe(false);
    expect(optionsAreLive(null, null, [])).toBe(true);
  });
});
