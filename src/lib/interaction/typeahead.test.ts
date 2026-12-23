import { describe, expect, it } from "vitest";
import {
  appendTypeahead,
  createTypeahead,
  isTypeaheadKey,
  matchTypeahead,
  TYPEAHEAD_RESET_MS,
} from "./typeahead";

const labels = ["Harness default", "Opus", "Sonnet", "Haiku", "GPT-5", "Gemini Flash"];
const enabled = [true, true, false, true, true, true];

describe("matchTypeahead", () => {
  it("finds the next label that starts with the typed text", () => {
    expect(matchTypeahead(labels, "g", 0, enabled)).toBe(4);
    expect(matchTypeahead(labels, "gem", 0, enabled)).toBe(5);
    expect(matchTypeahead(labels, "GPT", 5, enabled)).toBe(4);
  });

  it("cycles through matches when the same letter repeats, skipping disabled ones", () => {
    expect(matchTypeahead(labels, "h", 0, enabled)).toBe(3);
    expect(matchTypeahead(labels, "hh", 3, enabled)).toBe(0);
    expect(matchTypeahead(labels, "s", 0, enabled)).toBe(0);
    expect(matchTypeahead(labels, "s", 0)).toBe(2);
  });

  it("keeps the active index when nothing matches", () => {
    expect(matchTypeahead(labels, "zz", 3, enabled)).toBe(3);
    expect(matchTypeahead([], "a", -1)).toBe(-1);
  });

  it("starts from the top when nothing is active", () => {
    expect(matchTypeahead(labels, "h", -1, enabled)).toBe(0);
    expect(matchTypeahead(labels, "o", -1)).toBe(1);
  });

  it("ignores the whitespace around a row's text and its case", () => {
    expect(matchTypeahead(["Copy", "  Rename F2"], "re", -1)).toBe(1);
    expect(matchTypeahead(["Copy", "ÉCLAIR"], "éc", -1)).toBe(1);
  });
});

describe("appendTypeahead", () => {
  it("starts a new search after a pause", () => {
    const first = appendTypeahead({ buffer: "", at: 0 }, "g", 1000);
    expect(appendTypeahead(first, "e", 1000 + TYPEAHEAD_RESET_MS).buffer).toBe("ge");
    expect(appendTypeahead(first, "o", 1001 + TYPEAHEAD_RESET_MS).buffer).toBe("o");
  });
});

describe("isTypeaheadKey", () => {
  it("treats only printable keys without modifiers as typing", () => {
    const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
      key: k,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      ...mods,
    });
    expect(isTypeaheadKey(key("a"))).toBe(true);
    expect(isTypeaheadKey(key(" "))).toBe(true);
    expect(isTypeaheadKey(key("ArrowDown"))).toBe(false);
    expect(isTypeaheadKey(key("a", { metaKey: true }))).toBe(false);
  });
});

describe("createTypeahead", () => {
  it("accumulates keys and reports typing until the pause runs out", () => {
    let now = 1000;
    const typeahead = createTypeahead(() => now);
    expect(typeahead.typing()).toBe(false);
    expect(typeahead.type("g")).toBe("g");
    now += 100;
    expect(typeahead.type("e")).toBe("ge");
    expect(typeahead.typing()).toBe(true);
    now += TYPEAHEAD_RESET_MS + 1;
    expect(typeahead.typing()).toBe(false);
    expect(typeahead.type("o")).toBe("o");
  });

  it("forgets the buffer on reset", () => {
    const typeahead = createTypeahead(() => 5000);
    typeahead.type("a");
    typeahead.reset();
    expect(typeahead.typing()).toBe(false);
    expect(typeahead.type("b")).toBe("b");
  });
});
