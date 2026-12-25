import { describe, expect, it } from "vitest";
import {
  formatShortcut,
  formatShortcutLabel,
  isMac,
  messageSearchHint,
  SHORTCUT_BY_ID,
  SHORTCUT_GROUPS,
  shortcutDescriptorFor,
  shortcutKeysFor,
  shortcutLabelFor,
  shortcutRuns,
  type ShortcutId,
} from "./keyboardShortcuts";

const row = (action: string) =>
  SHORTCUT_GROUPS.flatMap((group) => group.rows).find((entry) => entry.action === action)!;

describe("isMac", () => {
  it("treats Apple keyboards as Mac, including iPad and iPhone", () => {
    expect(isMac("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)")).toBe(true);
    expect(isMac("iPad", "")).toBe(true);
    expect(isMac("", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe(true);
  });

  it("treats Windows, Linux, and Android as non-Mac", () => {
    expect(isMac("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(false);
    expect(isMac("Linux x86_64", "Mozilla/5.0 (X11; Linux x86_64)")).toBe(false);
    expect(isMac("Linux armv8l", "Mozilla/5.0 (Linux; Android 15)")).toBe(false);
  });
});

describe("formatShortcut", () => {
  it("orders modifiers the way each platform writes them", () => {
    expect(formatShortcut(row("Toggle right sidebar"), true)).toEqual([{ caps: ["⌥", "⌘", "B"] }]);
    expect(formatShortcut(row("Toggle right sidebar"), false)).toEqual([
      { caps: ["Ctrl", "Alt", "B"] },
    ]);
    expect(formatShortcut(row("Next finished or needs input"), true)).toEqual([
      { caps: ["⌥", "⇧", "U"] },
    ]);
    expect(formatShortcut(row("Archive current thread"), true)).toEqual([
      { caps: ["⇧", "⌘", "E"] },
    ]);
    expect(formatShortcut(row("Archive current thread"), false)).toEqual([
      { caps: ["Ctrl", "Shift", "E"] },
    ]);
  });

  it("offers ⌘N only on Mac, where Ctrl+N stays the browser's", () => {
    expect(formatShortcut(row("New thread"), true)).toEqual([
      { caps: ["⌘", "N"] },
      { joiner: "or" },
      { caps: ["⇧", "⌘", "O"] },
    ]);
    expect(formatShortcut(row("New thread"), false)).toEqual([{ caps: ["Ctrl", "Shift", "O"] }]);
  });

  it("steps through thread history with ⌘[ and ⌘] on Mac and the browser's Alt arrows elsewhere", () => {
    expect(formatShortcut(row("Back or forward"), true)).toEqual([
      { caps: ["⌘", "["] },
      { joiner: "/" },
      { caps: ["⌘", "]"] },
    ]);
    expect(formatShortcut(row("Back or forward"), false)).toEqual([
      { caps: ["Alt", "←"] },
      { joiner: "/" },
      { caps: ["Alt", "→"] },
    ]);
  });

  it("keeps the terminal on Control on both platforms and discloses terminal focus exit", () => {
    expect(formatShortcut(row("Toggle terminals"), true)).toEqual([{ caps: ["⌃", "`"] }]);
    expect(formatShortcut(row("Toggle terminals"), false)).toEqual([{ caps: ["Ctrl", "`"] }]);
    expect(formatShortcut(row("Leave terminal input"), true)).toEqual([
      { caps: ["⌃", "⇧", "Esc"] },
      { joiner: "or" },
      { caps: ["F6"] },
    ]);
    expect(formatShortcut(row("Leave terminal input"), false)).toEqual([
      { caps: ["Ctrl", "Shift", "Esc"] },
      { joiner: "or" },
      { caps: ["F6"] },
    ]);
  });

  it("names Enter by platform", () => {
    expect(formatShortcut(row("Send now"), true)).toEqual([{ caps: ["⌘", "↵"] }]);
    expect(formatShortcut(row("Send now"), false)).toEqual([{ caps: ["Ctrl", "Enter"] }]);
  });
});

describe("formatShortcutLabel", () => {
  it("formats a single compact label per platform", () => {
    expect(formatShortcutLabel(row("Quick switcher"), true)).toBe("⌘K");
    expect(formatShortcutLabel(row("Quick switcher"), false)).toBe("Ctrl+K");
    expect(formatShortcutLabel(row("Toggle terminals"), true)).toBe("⌃`");
    expect(formatShortcutLabel(row("Toggle terminals"), false)).toBe("Ctrl+`");
    expect(formatShortcutLabel(row("Open or close Settings"), true)).toBe("⌘,");
    expect(formatShortcutLabel(row("Open or close Settings"), false)).toBe("Ctrl+,");
    expect(formatShortcutLabel(row("Toggle left sidebar"), true)).toBe("⌘B");
    expect(formatShortcutLabel(row("Toggle left sidebar"), false)).toBe("Ctrl+B");
    expect(formatShortcutLabel(row("Archive current thread"), true)).toBe("⇧⌘E");
    expect(formatShortcutLabel(row("Archive current thread"), false)).toBe("Ctrl+Shift+E");
  });
});

describe("shortcutRuns", () => {
  it("keeps each slash pair together so a line never ends on a slash", () => {
    expect(shortcutRuns(formatShortcut(row("Move through suggestions"), false))).toEqual([
      [{ caps: ["↑"] }, { joiner: "/" }, { caps: ["↓"] }],
      [{ joiner: "or" }],
      [{ caps: ["Ctrl", "P"] }, { joiner: "/" }, { caps: ["Ctrl", "N"] }],
    ]);
    expect(shortcutRuns(formatShortcut(row("Scroll the timeline"), true))).toHaveLength(8);
  });
});

describe("SHORTCUT_GROUPS", () => {
  it("covers arrow keys in segmented choices", () => {
    expect(formatShortcut(row("Change a segmented choice"), true)).toEqual(
      ["←", "→", "↑", "↓"].map((key) => ({ caps: [key] })),
    );
  });

  it("gives every row keys and no separator dots", () => {
    for (const entry of SHORTCUT_GROUPS.flatMap((group) => group.rows)) {
      expect(entry.keys.some((part) => typeof part !== "string")).toBe(true);
      expect(`${entry.action} ${entry.subtitle ?? ""}`).not.toContain("·");
    }
    expect(shortcutKeysFor("newThread", true)).toEqual(["⌘", "N"]);
    expect(shortcutKeysFor("newThread", false)).toEqual(["Ctrl", "Shift", "O"]);
    expect(shortcutKeysFor("peekThread", true)).toEqual(["⌥", "Click"]);
    expect(shortcutKeysFor("peekThread", false)).toEqual(["Alt", "Click"]);
    expect(shortcutKeysFor("archiveThread", false)).toEqual(["Ctrl", "Shift", "E"]);
    for (const id of Object.keys(SHORTCUT_BY_ID) as ShortcutId[]) {
      expect(shortcutDescriptorFor(id).id).toBe(id);
      expect(shortcutKeysFor(id, true).length).toBeGreaterThan(0);
      expect(shortcutKeysFor(id, false).length).toBeGreaterThan(0);
      expect(shortcutLabelFor(id, true)).not.toBe("");
      expect(shortcutLabelFor(id, false)).not.toBe("");
    }
    expect(row("Browse Git changes and commits").subtitle).toContain("Esc steps back");
    expect(row("Browse Git changes and commits").subtitle).toContain(
      "Backspace steps back before Left in mobile trees",
    );
    expect(row("Open item menu").keys).toEqual([["shift", "F10"], "or", ["Menu"]]);
    expect(row("Move within a terminal rail row").keys).toEqual([["←"], "/", ["→"]]);
    expect(row("Resize left or right sidebar").subtitle).toContain("Home or End for min/max");
    expect(row("Step, pan, or zoom in the image viewer")).toBeDefined();
    expect(row("Peek a thread in the quick switcher")).toBeDefined();
    expect(row("Peek or open a thread link")).toBeDefined();
    expect(row("Previous or next thread").subtitle).toContain("outside text fields");
  });
});

describe("messageSearchHint", () => {
  it("names the real Find in thread keys for each platform", () => {
    expect(shortcutLabelFor("findInThread", true)).toBe("⌘F");
    expect(shortcutLabelFor("findInThread", false)).toBe("Ctrl+F");
    expect(messageSearchHint(true)).toContain("⌘F");
    expect(messageSearchHint(false)).toContain("Ctrl+F");
  });
});
