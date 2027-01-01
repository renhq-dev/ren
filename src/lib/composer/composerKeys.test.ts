import { describe, expect, it } from "vitest";
import {
  isPersistentThinking,
  predictionActionForKey,
  submitModeForKey,
  suggestionActionForKey,
} from "./composerKeys";

const BASE_ENTER = {
  key: "Enter",
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  repeat: false,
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

  it("sends now on platform mod+Enter (Cmd+Enter on Mac, Ctrl+Enter off-Mac), including while a touch keyboard is open", () => {
    for (const context of [IDLE, RUNNING, TOUCH_RUNNING]) {
      expect(submitModeForKey({ ...BASE_ENTER, metaKey: true }, { ...context, mac: true })).toBe(
        "send",
      );
      expect(
        submitModeForKey({ ...BASE_ENTER, ctrlKey: true }, { ...context, mac: true }),
      ).toBeNull();
      expect(
        submitModeForKey(
          { ...BASE_ENTER, metaKey: true, ctrlKey: true },
          { ...context, mac: true },
        ),
      ).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, ctrlKey: true }, { ...context, mac: false })).toBe(
        "send",
      );
      expect(
        submitModeForKey({ ...BASE_ENTER, metaKey: true }, { ...context, mac: false }),
      ).toBeNull();
    }
  });

  it("ignores Shift+Enter, Alt+Enter, repeated Enter, IME composition, and non-Enter keys", () => {
    for (const context of [IDLE, RUNNING]) {
      expect(submitModeForKey({ ...BASE_ENTER, shiftKey: true }, context)).toBeNull();
      expect(
        submitModeForKey({ ...BASE_ENTER, metaKey: true, shiftKey: true }, context),
      ).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, altKey: true }, context)).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, repeat: true }, context)).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, metaKey: true, repeat: true }, context)).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, isComposing: true }, context)).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, keyCode: 229 }, context)).toBeNull();
      expect(submitModeForKey({ ...BASE_ENTER, key: "a" }, context)).toBeNull();
    }
  });

  it("keeps plain Enter as a newline on touch keyboards", () => {
    expect(submitModeForKey(BASE_ENTER, TOUCH_RUNNING)).toBeNull();
  });
});

describe("isPersistentThinking", () => {
  it("checks runtimeInfo, effectiveThinkingOptionId, and thinkingOptionId in order", () => {
    expect(isPersistentThinking(null)).toBe(false);
    expect(isPersistentThinking({ thinkingOptionId: "high" })).toBe(false);
    expect(isPersistentThinking({ thinkingOptionId: "persistent" })).toBe(true);
    expect(isPersistentThinking({ effectiveThinkingOptionId: "persistent" })).toBe(true);
    expect(
      isPersistentThinking({
        thinkingOptionId: "high",
        effectiveThinkingOptionId: "high",
        runtimeInfo: { thinkingOptionId: "persistent" },
      }),
    ).toBe(true);
    expect(
      isPersistentThinking({
        thinkingOptionId: "persistent",
        runtimeInfo: { thinkingOptionId: "high" },
      }),
    ).toBe(false);
  });
});

describe("suggestionActionForKey & predictionActionForKey", () => {
  const press = (patch: Partial<typeof BASE_ENTER>) =>
    suggestionActionForKey({ ...BASE_ENTER, keyCode: 0, ...patch });

  it("moves with unmodified arrows or Ctrl+N and Ctrl+P (including CapsLock and repeats), and accepts with non-repeat Enter or Tab", () => {
    expect(press({ key: "ArrowDown" })).toBe("next");
    expect(press({ key: "ArrowDown", repeat: true })).toBe("next");
    expect(press({ key: "n", ctrlKey: true, repeat: true })).toBe("next");
    expect(press({ key: "N", ctrlKey: true, shiftKey: false })).toBe("next");
    expect(press({ key: "ArrowUp", repeat: true })).toBe("previous");
    expect(press({ key: "p", ctrlKey: true, repeat: true })).toBe("previous");
    expect(press({ key: "P", ctrlKey: true, shiftKey: false })).toBe("previous");
    expect(press({ key: "Enter" })).toBe("accept");
    expect(press({ key: "Tab" })).toBe("accept");
    expect(press({ key: "Enter", repeat: true })).toBeNull();
    expect(press({ key: "Tab", repeat: true })).toBeNull();
    expect(predictionActionForKey({ ...BASE_ENTER, key: "Tab", repeat: false }, true)).toBe(
      "accept",
    );
    expect(predictionActionForKey({ ...BASE_ENTER, key: "Escape", repeat: false }, true)).toBe(
      "dismiss",
    );
    expect(predictionActionForKey({ ...BASE_ENTER, key: "Tab", repeat: true }, true)).toBeNull();
    expect(predictionActionForKey({ ...BASE_ENTER, key: "Escape", repeat: true }, true)).toBeNull();
    expect(predictionActionForKey({ ...BASE_ENTER, key: "Tab", shiftKey: true }, true)).toBeNull();
    expect(
      predictionActionForKey({ ...BASE_ENTER, key: "Escape", shiftKey: true }, true),
    ).toBeNull();
  });

  it("leaves typing, modified arrows/Ctrl+N/P/Enter/Tab, and IME composition alone", () => {
    expect(press({ key: "n" })).toBeNull();
    expect(press({ key: "Escape" })).toBeNull();
    for (const modifier of ["shiftKey", "metaKey", "ctrlKey", "altKey"]) {
      expect(press({ key: "ArrowDown", [modifier]: true })).toBeNull();
      expect(press({ key: "ArrowUp", [modifier]: true })).toBeNull();
      expect(press({ key: "Enter", [modifier]: true })).toBeNull();
      expect(press({ key: "Tab", [modifier]: true })).toBeNull();
    }
    for (const modifier of ["shiftKey", "metaKey", "altKey"]) {
      expect(press({ key: "n", ctrlKey: true, [modifier]: true })).toBeNull();
      expect(press({ key: "p", ctrlKey: true, [modifier]: true })).toBeNull();
    }
    expect(press({ key: "ArrowDown", isComposing: true })).toBeNull();
    expect(press({ key: "Enter", keyCode: 229 })).toBeNull();
    expect(press({ key: "Tab", keyCode: 229 })).toBeNull();
    expect(press({ key: "Tab", isComposing: true })).toBeNull();
  });
});
