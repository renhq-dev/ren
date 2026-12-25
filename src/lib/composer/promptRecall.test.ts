import { describe, expect, it, vi } from "vitest";
import { collectSentPrompts, createPromptRecall, type RecallKey } from "./promptRecall";
import { must } from "../../test/assert";

const SENT = ["Newest prompt", "Middle\nprompt\nspans lines", "Oldest prompt"];
const press = (key: string, mod: Partial<Omit<RecallKey, "key">> = {}): RecallKey => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...mod,
});

function composer(sent: readonly string[] = SENT) {
  const recall = createPromptRecall<{ text: string }>();
  const readAt = vi.fn((i: number) => (sent[i] === undefined ? undefined : { text: sent[i] }));
  let text = "";
  let caret = 0;
  let end = 0;
  const write = (next: string, at = next.length) => {
    text = next;
    caret = at;
    end = at;
    recall.noteEdit();
  };
  const key = (name: string, mod?: Partial<Omit<RecallKey, "key">>) => {
    const step = recall.handleKey(
      press(name, mod),
      { text, selectionStart: caret, selectionEnd: end },
      readAt,
    );
    if (step) {
      recall.beginApply();
      try {
        write(step.entry?.text ?? "");
      } finally {
        recall.endApply();
      }
    }
    return step;
  };
  return {
    recall,
    readAt,
    type: write,
    key,
    text: () => text,
    move: (at: number) => {
      caret = at;
      end = at;
    },
    select: (s: number, e: number) => {
      caret = s;
      end = e;
    },
  };
}

describe("promptRecall contract", () => {
  it("walks older/newer, clears past newest, and respects multiline caret boundaries", () => {
    const c = composer();
    expect(c.key("ArrowDown")).toBeNull();
    expect(c.key("ArrowUp")).toEqual({ index: 0, entry: { text: "Newest prompt" } });
    expect(c.key("ArrowDown")).toEqual({ index: null, entry: null });
    expect(c.key("ArrowUp")).toEqual({ index: 0, entry: { text: "Newest prompt" } });
    c.move(0);
    expect(c.key("ArrowUp")?.entry?.text).toBe(SENT[1]);
    c.move(must(SENT[1]).indexOf("prompt"));
    expect(c.key("ArrowUp")).toBeNull();
    expect(c.key("ArrowDown")).toBeNull();
    c.move(3);
    expect(c.key("ArrowUp")?.entry?.text).toBe("Oldest prompt");
    c.move(0);
    expect(c.key("ArrowUp")).toBeNull();
  });

  it("disengages on edits, ignores modifiers/IME/selection, and resets cleanly", () => {
    const c = composer();
    for (const mod of [
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
      { shiftKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      expect(c.key("ArrowUp", mod)).toBeNull();
    }
    c.key("ArrowUp");
    c.select(0, 6);
    expect(c.key("ArrowDown")).toBeNull();
    c.type("Newest prompt!");
    c.type("Newest prompt");
    c.move(0);
    expect(c.key("ArrowUp")).toBeNull();
    c.type("");
    expect(c.key("ArrowUp")?.index).toBe(0);
    c.recall.reset();
    expect(c.key("ArrowUp")).toBeNull();
  });

  it("collects user messages newest first, drops PR watch wakes, and dedupes consecutive repeats", () => {
    expect(
      collectSentPrompts([
        { type: "user_message", text: "see @Plan (a-1)" },
        { type: "user_message", text: "PR watch pw_a:", messageId: "pr-watch:pw_a:1" },
        { type: "assistant_message", text: "reply" },
        { type: "user_message", text: "retry" },
        { type: "user_message", text: "   " },
        { type: "user_message", text: "retry" },
        { type: "user_message", text: "see @Plan (b-2)" },
      ]),
    ).toEqual(["see @Plan (b-2)", "retry", "see @Plan (a-1)"]);
  });
});
