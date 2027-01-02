import { describe, expect, it, vi } from "vitest";
import {
  filterSelectOptions,
  initialSelectActive,
  moveSelectActive,
  orderSelectOptions,
  selectPrintableKey,
  selectSectionKey,
  selectSections,
  type SelectOption,
} from "./select";
import { must } from "../../test/assert";

const options: SelectOption[] = [
  { value: "", label: "Harness default" },
  { value: "opus", label: "Opus", group: "claude" },
  { value: "sonnet", label: "Sonnet", group: "claude", disabled: true },
  { value: "haiku", label: "Haiku", group: "claude" },
  { value: "gpt", label: "GPT-5", group: "codex", keywords: "openai" },
  { value: "gemini", label: "Gemini Flash", group: "gemini" },
];

const groups = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "gemini", label: "Antigravity" },
];

describe("filterSelectOptions", () => {
  it("keeps every option for a blank query", () => {
    expect(filterSelectOptions(options, "  ")).toBe(options);
  });

  it("matches every word against the label, value, keywords, and group", () => {
    expect(filterSelectOptions(options, "openai").map((o) => o.value)).toEqual(["gpt"]);
    expect(filterSelectOptions(options, "claude ha", groups).map((o) => o.value)).toEqual([
      "haiku",
    ]);
    expect(filterSelectOptions(options, "FLASH").map((o) => o.value)).toEqual(["gemini"]);
  });

  it("reuses WeakMap normalized indexes across repeated filterSelectOptions queries", () => {
    const corpus: SelectOption[] = Array.from({ length: 30 }, (_, i) => ({
      value: `val-${i}`,
      label: `Option ${i}`,
      group: i % 2 === 0 ? "claude" : "codex",
      keywords: `kw-${i}`,
    }));
    expect(filterSelectOptions(corpus, "kw-5", groups)).toHaveLength(1);
    const spy = vi.spyOn(String.prototype, "normalize");
    try {
      expect(filterSelectOptions(corpus, "claude kw-20", groups).map((o) => o.value)).toEqual([
        "val-20",
      ]);
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("orderSelectOptions and selectSections", () => {
  it("lists ungrouped options first, then each group in order under its heading", () => {
    const mixed = [
      must(options[4]),
      must(options[1]),
      must(options[0]),
      must(options[5]),
      must(options[3]),
    ];
    const ordered = orderSelectOptions(mixed, groups);
    expect(ordered.map((o) => o.value)).toEqual(["", "opus", "haiku", "gpt", "gemini"]);
    expect(
      selectSections(ordered, groups).map((section) => [
        section.group?.label ?? null,
        section.items.map((item) => `${item.index}:${item.option.label}`),
      ]),
    ).toEqual([
      [null, ["0:Harness default"]],
      ["Claude Code", ["1:Opus", "2:Haiku"]],
      ["Codex", ["3:GPT-5"]],
      ["Antigravity", ["4:Gemini Flash"]],
    ]);
  });

  it("keeps the given order when there are no groups", () => {
    expect(orderSelectOptions(options)).toBe(options);
    expect(selectSections(options)).toEqual([
      { group: null, items: options.map((option, index) => ({ option, index })) },
    ]);
  });
});

describe("moveSelectActive", () => {
  it("skips disabled options and stops at either end", () => {
    expect(moveSelectActive(options, 1, "next")).toBe(3);
    expect(moveSelectActive(options, 3, "previous")).toBe(1);
    expect(moveSelectActive(options, 5, "next")).toBe(5);
    expect(moveSelectActive(options, 0, "previous")).toBe(0);
  });

  it("jumps to the first and last enabled options", () => {
    const edges = [{ ...must(options[0]), disabled: true }, ...options.slice(1)];
    expect(moveSelectActive(edges, 3, "first")).toBe(1);
    expect(moveSelectActive(edges, 1, "last")).toBe(5);
  });

  it("starts from an end when nothing is active", () => {
    expect(moveSelectActive(options, -1, "next")).toBe(0);
    expect(moveSelectActive(options, -1, "previous")).toBe(5);
  });

  it("pages by ten and clamps to the list", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ value: `${i}`, label: `${i}` }));
    expect(moveSelectActive(many, 2, "pageDown")).toBe(12);
    expect(moveSelectActive(many, 20, "pageDown")).toBe(24);
    expect(moveSelectActive(many, 12, "pageUp")).toBe(2);
    expect(moveSelectActive(many, 4, "pageUp")).toBe(0);
  });

  it("has nothing to move to when every option is disabled", () => {
    expect(moveSelectActive([{ value: "a", label: "A", disabled: true }], -1, "next")).toBe(-1);
  });
});

describe("initialSelectActive", () => {
  it("starts on the chosen option, or the first enabled one", () => {
    expect(initialSelectActive(options, "haiku")).toBe(3);
    expect(initialSelectActive(options, "sonnet")).toBe(0);
    expect(initialSelectActive(options, "missing")).toBe(0);
  });
});

describe("selectPrintableKey", () => {
  const closed = { open: false, searchable: true, fromSearch: false, query: "", typing: false };
  const open = { ...closed, open: true };

  it("sends keys typed on a closed searchable select to its search", () => {
    expect(selectPrintableKey(closed, "R")).toBe("search");
    expect(selectPrintableKey({ ...closed, searchable: false }, "R")).toBe("typeahead");
    expect(selectPrintableKey(closed, " ")).toBeNull();
  });

  it("keeps sending keys to the search until it has focus, then leaves them to the field", () => {
    expect(selectPrintableKey({ ...open, query: "R" }, "o")).toBe("search");
    expect(selectPrintableKey({ ...open, query: "New" }, " ")).toBe("search");
    expect(selectPrintableKey({ ...open, fromSearch: true, query: "R" }, "o")).toBeNull();
  });

  it("picks with Space only when nothing is being typed", () => {
    expect(selectPrintableKey(open, " ")).toBe("choose");
    expect(selectPrintableKey({ ...open, searchable: false }, " ")).toBe("choose");
    expect(selectPrintableKey({ ...open, searchable: false, typing: true }, " ")).toBe("typeahead");
  });
});

describe("selectSectionKey", () => {
  it("gives each section of an ordered list a distinct key that survives filtering", () => {
    const ordered = orderSelectOptions(options, groups);
    const keys = selectSections(ordered, groups).map(selectSectionKey);
    expect(new Set(keys).size).toBe(keys.length);
    const filtered = filterSelectOptions(ordered, options.at(-1)!.label, groups);
    const kept = selectSections(filtered, groups).map(selectSectionKey);
    expect(kept.every((key) => keys.includes(key))).toBe(true);
  });
});
