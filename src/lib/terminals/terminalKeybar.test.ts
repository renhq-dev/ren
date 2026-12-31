import { flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { createKeybarState } from "./terminalKeybar";

describe("createKeybarState", () => {
  it("applies an armed Ctrl to the next plain key only", () => {
    const keys = createKeybarState();
    keys.toggleCtrl();
    expect(keys.consumeCtrl("\x1b[A")).toBe(false);
    flush();
    expect(keys.ctrl()).toBe(true);
    expect(keys.consumeCtrl("c")).toBe(true);
    expect(keys.consumeCtrl("c")).toBe(false);
  });

  it("disarms Ctrl when the bar hides, so the next key from a hardware keyboard stays plain", () => {
    const keys = createKeybarState();
    keys.toggleCtrl();
    keys.disarmCtrl();
    expect(keys.consumeCtrl("c")).toBe(false);
  });

  it("keeps an edited paste draft while the bar hides and returns, sending nothing on its own", () => {
    const keys = createKeybarState();
    const opened = keys.openPaste();
    keys.editPaste("make build");
    keys.toggleCtrl();
    keys.disarmCtrl();
    keys.prefillPaste(opened, "from clipboard");
    flush();
    expect(keys.draft()).toEqual({ text: "make build" });
    keys.closePaste();
    flush();
    expect(keys.draft()).toBeNull();
  });

  it("prefills a draft from the clipboard only while it is untouched", () => {
    const keys = createKeybarState();
    const opened = keys.openPaste();
    keys.prefillPaste(opened, "ls -la");
    flush();
    expect(keys.draft()).toEqual({ text: "ls -la" });
  });
});
