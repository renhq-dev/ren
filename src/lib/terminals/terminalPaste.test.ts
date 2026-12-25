import { describe, expect, it } from "vitest";
import { pasteKeyAction, prefillPasteDraft, type PasteDraft } from "./terminalPaste";

describe("terminal paste prefill", () => {
  it("fills an untouched field with the clipboard text, line breaks included", () => {
    const opened: PasteDraft = { text: "" };
    expect(prefillPasteDraft(opened, opened, "cd app\nls")).toEqual({ text: "cd app\nls" });
  });

  it("keeps what the user typed or pasted before the clipboard read resolves", () => {
    const opened: PasteDraft = { text: "" };
    const typed = { text: "git status" };
    expect(prefillPasteDraft(typed, opened, "rm -rf build")).toBe(typed);
  });

  it("keeps an emptied field empty after the user deleted their text", () => {
    const opened: PasteDraft = { text: "" };
    const cleared = { text: "" };
    expect(prefillPasteDraft(cleared, opened, "clipboard")).toBe(cleared);
  });

  it("ignores a clipboard read from a field that was closed or reopened", () => {
    const opened: PasteDraft = { text: "" };
    expect(prefillPasteDraft(null, opened, "stale")).toBeNull();
    const reopened: PasteDraft = { text: "" };
    expect(prefillPasteDraft(reopened, opened, "stale")).toBe(reopened);
  });
});

describe("terminal paste keys", () => {
  const key = (init: Partial<Omit<KeyboardEvent, "keyCode">> & { keyCode?: number }) => ({
    key: "",
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    ...init,
  });

  it("inserts on Enter and keeps Shift+Enter as a line break", () => {
    expect(pasteKeyAction(key({ key: "Enter" }), true)).toBe("insert");
    expect(pasteKeyAction(key({ key: "Enter", shiftKey: true }), true)).toBeNull();
  });

  it("closes the paste field on Escape instead of leaving it to the dialog", () => {
    expect(pasteKeyAction(key({ key: "Escape" }), true)).toBe("close");
    expect(pasteKeyAction(key({ key: "Escape", shiftKey: true }), true)).toBe("close");
  });

  it("closes only the paste bar on Escape from its Cancel or Insert button", () => {
    expect(pasteKeyAction(key({ key: "Escape" }), false)).toBe("close");
    expect(pasteKeyAction(key({ key: "Escape", keyCode: 229 }), false)).toBeNull();
  });

  it("leaves Enter on a button to the button itself", () => {
    expect(pasteKeyAction(key({ key: "Enter" }), false)).toBeNull();
    expect(pasteKeyAction(key({ key: " " }), false)).toBeNull();
  });

  it("leaves keys alone while an IME is composing", () => {
    expect(pasteKeyAction(key({ key: "Enter", isComposing: true }), true)).toBeNull();
    expect(pasteKeyAction(key({ key: "Escape", keyCode: 229 }), true)).toBeNull();
    expect(pasteKeyAction(key({ key: "a" }), true)).toBeNull();
  });

  it("ignores repeated Enter and Escape so held keys cannot double-submit or cascade", () => {
    expect(pasteKeyAction(key({ key: "Enter", repeat: true }), true)).toBeNull();
    expect(pasteKeyAction(key({ key: "Escape", repeat: true }), true)).toBeNull();
    expect(pasteKeyAction(key({ key: "Escape", repeat: true }), false)).toBeNull();
  });
});
