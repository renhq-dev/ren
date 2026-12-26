import { describe, expect, it } from "vitest";
import { createTranslator } from "../i18n/messages.ts";
import { catalog as pseudoCatalog } from "../i18n/generated/catalogs/en-XA.ts";
import { setLocale } from "../i18n/runtime";
import {
  formatShortcut,
  formatShortcutLabel,
  getShortcutGroups,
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
import { formatMoveAnnouncement } from "./liveAnnouncement";
import { isTerminalFocusExitShortcut, resolveShortcut, type ShortcutAction } from "./shortcuts";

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
    expect(row("Step, pan, or zoom in the media viewer")).toBeDefined();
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

  it("localizes shortcut metadata, search hint, and move announcements with explicit and active translators", async () => {
    const pseudo = createTranslator({
      locale: "en-XA",
      formatLocale: "en",
      catalog: pseudoCatalog,
    });
    const pseudoGroups = getShortcutGroups(pseudo);
    expect(pseudoGroups[0]?.label).not.toBe("Global & layout");
    expect(shortcutDescriptorFor("quickSwitcher", pseudo).action).not.toBe("Quick switcher");
    expect(messageSearchHint(true, pseudo)).toContain("⌘F");
    expect(messageSearchHint(true, pseudo)).not.toBe(messageSearchHint(true));
    expect(formatMoveAnnouncement("Inbox", 1, 3, pseudo)).toContain("Inbox");
    expect(formatMoveAnnouncement("Inbox", 1, 3, pseudo)).not.toBe(
      "Inbox moved to position 2 of 3",
    );

    await setLocale("en-XA", "en");
    try {
      expect(SHORTCUT_GROUPS[0]?.label).toBe(pseudoGroups[0]?.label);
      expect(SHORTCUT_BY_ID.quickSwitcher.action).toBe(
        shortcutDescriptorFor("quickSwitcher", pseudo).action,
      );
      expect(shortcutKeysFor("quickSwitcher", true)).toEqual(["⌘", "K"]);
      expect(shortcutKeysFor("peekThread", true)).toEqual([
        "⌥",
        pseudo.t("interaction.shortcuts.key.click"),
      ]);
      expect(formatShortcut(SHORTCUT_BY_ID.newThread, true)).toEqual([
        { caps: ["⌘", "N"] },
        { joiner: pseudo.t("interaction.shortcuts.joiner.or") },
        { caps: ["⇧", "⌘", "O"] },
      ]);
    } finally {
      await setLocale("en", "en");
    }
  });
});

describe("SHORTCUT_GROUPS parity with resolveShortcut and isTerminalFocusExitShortcut", () => {
  type ShortcutInput = Parameters<typeof resolveShortcut>[0];

  const keyEvent = (overrides: Partial<ShortcutInput>): ShortcutInput => ({
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    ...overrides,
  });

  const ACTION_PARITY: Readonly<
    Record<
      ShortcutAction,
      {
        id?: ShortcutId;
        actionTitle?: string;
        macEvents: readonly ShortcutInput[];
        otherEvents: readonly ShortcutInput[];
      }
    >
  > = {
    quickSwitcher: {
      id: "quickSwitcher",
      macEvents: [keyEvent({ key: "k", code: "KeyK", metaKey: true })],
      otherEvents: [keyEvent({ key: "k", code: "KeyK", ctrlKey: true })],
    },
    newThread: {
      id: "newThread",
      macEvents: [
        keyEvent({ key: "n", code: "KeyN", metaKey: true }),
        keyEvent({ key: "O", code: "KeyO", metaKey: true, shiftKey: true }),
      ],
      otherEvents: [keyEvent({ key: "O", code: "KeyO", ctrlKey: true, shiftKey: true })],
    },
    archiveThread: {
      id: "archiveThread",
      macEvents: [keyEvent({ key: "E", code: "KeyE", metaKey: true, shiftKey: true })],
      otherEvents: [keyEvent({ key: "E", code: "KeyE", ctrlKey: true, shiftKey: true })],
    },
    toggleLeftSidebar: {
      id: "toggleLeftSidebar",
      macEvents: [keyEvent({ key: "b", code: "KeyB", metaKey: true })],
      otherEvents: [keyEvent({ key: "b", code: "KeyB", ctrlKey: true })],
    },
    toggleRightSidebar: {
      id: "toggleRightSidebar",
      macEvents: [keyEvent({ key: "∫", code: "KeyB", metaKey: true, altKey: true })],
      otherEvents: [keyEvent({ key: "b", code: "KeyB", ctrlKey: true, altKey: true })],
    },
    toggleSettings: {
      id: "toggleSettings",
      macEvents: [keyEvent({ key: ",", code: "Comma", metaKey: true })],
      otherEvents: [keyEvent({ key: ",", code: "Comma", ctrlKey: true })],
    },
    toggleTerminals: {
      id: "toggleTerminals",
      macEvents: [keyEvent({ key: "`", code: "Backquote", ctrlKey: true })],
      otherEvents: [keyEvent({ key: "`", code: "Backquote", ctrlKey: true })],
    },
    nextAttention: {
      id: "nextAttention",
      macEvents: [
        keyEvent({ key: "U", code: "KeyU", altKey: true, shiftKey: true }),
        keyEvent({ key: "¨", code: "KeyU", altKey: true, shiftKey: true }),
      ],
      otherEvents: [keyEvent({ key: "U", code: "KeyU", altKey: true, shiftKey: true })],
    },
    focusComposer: {
      id: "focusComposer",
      macEvents: [keyEvent({ key: "/", code: "Slash", metaKey: true })],
      otherEvents: [keyEvent({ key: "/", code: "Slash", ctrlKey: true })],
    },
    stopTurn: {
      id: "stopTurn",
      macEvents: [keyEvent({ key: ".", code: "Period", metaKey: true })],
      otherEvents: [keyEvent({ key: ".", code: "Period", ctrlKey: true })],
    },
    toggleDictation: {
      id: "toggleDictation",
      macEvents: [
        keyEvent({ key: " ", code: "Space", altKey: true }),
        keyEvent({ key: "\u00a0", code: "Space", altKey: true }),
      ],
      otherEvents: [keyEvent({ key: " ", code: "Space", altKey: true })],
    },
    findInThread: {
      id: "findInThread",
      macEvents: [keyEvent({ key: "f", code: "KeyF", metaKey: true })],
      otherEvents: [keyEvent({ key: "f", code: "KeyF", ctrlKey: true })],
    },
    escape: {
      actionTitle: "Close the drawer or an empty draft",
      macEvents: [keyEvent({ key: "Escape", code: "Escape" })],
      otherEvents: [keyEvent({ key: "Escape", code: "Escape" })],
    },
    previousThread: {
      actionTitle: "Previous or next thread",
      macEvents: [keyEvent({ key: "ArrowUp", code: "ArrowUp", altKey: true })],
      otherEvents: [keyEvent({ key: "ArrowUp", code: "ArrowUp", altKey: true })],
    },
    nextThread: {
      actionTitle: "Previous or next thread",
      macEvents: [keyEvent({ key: "ArrowDown", code: "ArrowDown", altKey: true })],
      otherEvents: [keyEvent({ key: "ArrowDown", code: "ArrowDown", altKey: true })],
    },
    previousSubagent: {
      actionTitle: "Previous or next subagent",
      macEvents: [keyEvent({ key: "ArrowUp", code: "ArrowUp", altKey: true, shiftKey: true })],
      otherEvents: [keyEvent({ key: "ArrowUp", code: "ArrowUp", altKey: true, shiftKey: true })],
    },
    nextSubagent: {
      actionTitle: "Previous or next subagent",
      macEvents: [keyEvent({ key: "ArrowDown", code: "ArrowDown", altKey: true, shiftKey: true })],
      otherEvents: [
        keyEvent({ key: "ArrowDown", code: "ArrowDown", altKey: true, shiftKey: true }),
      ],
    },
    historyBack: {
      actionTitle: "Back or forward",
      macEvents: [keyEvent({ key: "[", code: "BracketLeft", metaKey: true })],
      otherEvents: [keyEvent({ key: "ArrowLeft", code: "ArrowLeft", altKey: true })],
    },
    historyForward: {
      actionTitle: "Back or forward",
      macEvents: [keyEvent({ key: "]", code: "BracketRight", metaKey: true })],
      otherEvents: [keyEvent({ key: "ArrowRight", code: "ArrowRight", altKey: true })],
    },
  };

  it("documents every ShortcutAction emitted by resolveShortcut across both Mac and non-Mac chords and resolves every shortcutLabelFor non-empty", () => {
    const actions = Object.keys(ACTION_PARITY) as ShortcutAction[];
    for (const action of actions) {
      const spec = ACTION_PARITY[action];
      expect(spec.macEvents.length, `Mac events for ${action}`).toBeGreaterThan(0);
      expect(spec.otherEvents.length, `Non-Mac events for ${action}`).toBeGreaterThan(0);
      for (const sample of spec.macEvents) {
        expect(
          resolveShortcut(sample, {
            overlayOpen: false,
            otherModalOpen: false,
            mac: true,
          }),
          `Mac sample event for ${action}`,
        ).toBe(action);
      }
      for (const sample of spec.otherEvents) {
        expect(
          resolveShortcut(sample, {
            overlayOpen: false,
            otherModalOpen: false,
            mac: false,
          }),
          `Non-Mac sample event for ${action}`,
        ).toBe(action);
      }
      const entry = spec.id ? SHORTCUT_BY_ID[spec.id] : row(spec.actionTitle!);
      const macLabel = spec.id ? shortcutLabelFor(spec.id, true) : formatShortcutLabel(entry, true);
      const otherLabel = spec.id
        ? shortcutLabelFor(spec.id, false)
        : formatShortcutLabel(entry, false);
      expect(entry, `SHORTCUT_GROUPS entry for ${action}`).toBeDefined();
      expect(macLabel, `Mac label for ${action}`).not.toBe("");
      expect(otherLabel, `Non-Mac label for ${action}`).not.toBe("");
    }

    expect(
      resolveShortcut(keyEvent({ key: "n", code: "KeyN", ctrlKey: true }), {
        overlayOpen: false,
        otherModalOpen: false,
        mac: false,
      }),
    ).toBeNull();
    expect(
      resolveShortcut(keyEvent({ key: "k", code: "KeyK", ctrlKey: true }), {
        overlayOpen: false,
        otherModalOpen: false,
        mac: true,
      }),
    ).toBeNull();
    expect(
      resolveShortcut(keyEvent({ key: "k", code: "KeyK", metaKey: true }), {
        overlayOpen: false,
        otherModalOpen: false,
        mac: false,
      }),
    ).toBeNull();
    expect(
      resolveShortcut(keyEvent({ key: "ArrowLeft", code: "ArrowLeft", altKey: true }), {
        overlayOpen: false,
        otherModalOpen: false,
        mac: true,
      }),
    ).toBeNull();
    expect(
      resolveShortcut(keyEvent({ key: "[", code: "BracketLeft", ctrlKey: true }), {
        overlayOpen: false,
        otherModalOpen: false,
        mac: false,
      }),
    ).toBeNull();
  });

  it("keeps isTerminalFocusExitShortcut aligned with the documented Leave terminal input row", () => {
    const exitRow = row("Leave terminal input");
    expect(exitRow).toBeDefined();
    expect(formatShortcut(exitRow, true)).toEqual([
      { caps: ["⌃", "⇧", "Esc"] },
      { joiner: "or" },
      { caps: ["F6"] },
    ]);
    expect(
      isTerminalFocusExitShortcut(
        keyEvent({ key: "Escape", code: "Escape", ctrlKey: true, shiftKey: true }),
      ),
    ).toBe(true);
    expect(isTerminalFocusExitShortcut(keyEvent({ key: "F6", code: "F6" }))).toBe(true);
    expect(
      isTerminalFocusExitShortcut(keyEvent({ key: "F6", code: "F6", isComposing: true })),
    ).toBe(false);
    expect(isTerminalFocusExitShortcut(keyEvent({ key: "F6", code: "F6", keyCode: 229 }))).toBe(
      false,
    );
  });
});
