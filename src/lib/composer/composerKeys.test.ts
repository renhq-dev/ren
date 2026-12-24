import { describe, expect, it } from "vitest";
import { submitModeForKey, suggestionActionForKey } from "./composerKeys";

const BASE_ENTER = {
  key: "Enter",
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  isComposing: false,
  keyCode: 13,
};

const IDLE = { touchKeyboard: false, canQueue: false };
const RUNNING = { touchKeyboard: false, canQueue: true };
const TOUCH_RUNNING = { touchKeyboard: true, canQueue: true };

describe("submitModeForKey", () => {
  it("queues on plain Enter during a turn and sends when stopped", () => {
    expect(submitModeForKey(BASE_ENTER, RUNNING)).toBe("queue");
    expect(submitModeForKey(BASE_ENTER, IDLE)).toBe("send");
  });

  it("sends now on Cmd/Ctrl+Enter, including while a touch keyboard is open", () => {
    for (const context of [IDLE, RUNNING, TOUCH_RUNNING]) {
      expect(submitModeForKey({ ...BASE_ENTER, metaKey: true }, context)).toBe("send");
      expect(submitModeForKey({ ...BASE_ENTER, ctrlKey: true }, context)).toBe("send");
    }
  });

  it("ignores Shift+Enter, Alt+Enter, IME composition, and non-Enter keys", () => {
    for (const context of [IDLE, RUNNING]) {
      expect(submitModeForKey({ ...BASE_ENTER, shiftKey: true }, context)).toBeNull();
      expect(
        submitModeForKey({ ...BASE_ENTER, metaKey: true, shiftKey: true }, context),
      ).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, altKey: true }, context)).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, isComposing: true }, context)).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, keyCode: 229 }, context)).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, key: "a" }, context)).toBeNull();
    }
  });

  it("keeps plain Enter as a newline on touch keyboards", () => {
    expect(submitModeForKey(BASE_ENTER, TOUCH_RUNNING)).toBeNull();
  });
});

describe("suggestionActionForKey", () => {
  const press = (patch: Partial<typeof BASE_ENTER>) =>
    suggestionActionForKey({ ...BASE_ENTER, keyCode: 0, ...patch });

  it("moves with arrows or Ctrl+N and Ctrl+P, and accepts with Enter or Tab", () => {
    expect(press({ key: "ArrowDown" })).toBe("next");
    expect(press({ key: "n", ctrlKey: true })).toBe("next");
    expect(press({ key: "ArrowUp" })).toBe("previous");
    expect(press({ key: "p", ctrlKey: true })).toBe("previous");
    expect(press({ key: "Enter" })).toBe("accept");
    expect(press({ key: "Tab" })).toBe("accept");
  });

  it("leaves typing, modified Enter or Tab, and IME composition alone", () => {
    expect(press({ key: "n" })).toBeNull();
    expect(press({ key: "Escape" })).toBeNull();
    for (const modifier of ["shiftKey", "metaKey", "ctrlKey", "altKey"]) {
      expect(press({ key: "Enter", [modifier]: true })).toBeNull();
      expect(press({ key: "Tab", [modifier]: true })).toBeNull();
    }
    expect(press({ key: "ArrowDown", isComposing: true })).toBeNull();
    expect(press({ key: "Enter", keyCode: 229 })).toBeNull();
    expect(press({ key: "Tab", keyCode: 229 })).toBeNull();
    expect(press({ key: "Tab", isComposing: true })).toBeNull();
  });
});
