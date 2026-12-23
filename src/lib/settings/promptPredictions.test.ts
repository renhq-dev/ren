import { describe, expect, it } from "vitest";
import { predictionActionForKey } from "../composer/composerKeys";
import { predictionFor, findLatestReply, predictionTurnKey } from "./promptPredictions";

describe("findLatestReply and predictionFor", () => {
  it("uses strictly the matching LLM prediction and never overrides it with local choice extraction", () => {
    const reply = findLatestReply("t1", [
      { type: "user_message", text: "Fix the bug" },
      {
        type: "assistant_message",
        text: "Fixed it.\n`a)` Run tests (Recommended) `b)` Commit",
        epoch: "ep1",
        seqStart: 2,
        seqEnd: 4,
      },
      { type: "notification", text: "done" },
    ]);
    expect(reply).toEqual({
      threadId: "t1",
      turnKey: "ep1:4",
    });
    expect(predictionFor(reply, undefined)).toBeNull();
    expect(
      predictionFor(reply, {
        turnKey: "ep1:4",
        predictions: [],
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBeNull();
    expect(
      predictionFor(reply, {
        turnKey: "ep1:4",
        predictions: ["Check git diff"],
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe("Check git diff");
    expect(
      predictionFor(reply, {
        turnKey: "ep1:4",
        predictions: ["yes"],
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe("yes");
  });

  it("ignores server predictions from an older turnKey even on choice replies", () => {
    const reply = findLatestReply("t1", [
      { type: "user_message", text: "Next?" },
      { type: "assistant_message", text: "Pick:\na) First\nb) Second", epoch: "ep1", seqEnd: 9 },
    ]);
    expect(
      predictionFor(reply, {
        turnKey: "ep1:5",
        predictions: ["Stale suggestion"],
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBeNull();
  });

  it("returns null when a user message comes after the last assistant message", () => {
    expect(
      findLatestReply("t1", [
        { type: "assistant_message", text: "Hi", epoch: "ep1", seqEnd: 2 },
        { type: "user_message", text: "Follow up" },
      ]),
    ).toBeNull();
    expect(predictionTurnKey("", 1)).toBeNull();
  });
});

describe("predictionActionForKey", () => {
  const key = (overrides: Partial<Parameters<typeof predictionActionForKey>[0]> = {}) => ({
    key: "Tab",
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 9,
    ...overrides,
  });

  it("accepts on unmodified Tab when a prediction is visible and ignores Shift+Tab, modifiers, or empty state", () => {
    expect(predictionActionForKey(key(), true)).toBe("accept");
    expect(predictionActionForKey(key({ shiftKey: true }), true)).toBeNull();
    expect(predictionActionForKey(key(), false)).toBeNull();
    expect(predictionActionForKey(key({ metaKey: true }), true)).toBeNull();
    expect(predictionActionForKey(key({ ctrlKey: true }), true)).toBeNull();
    expect(predictionActionForKey(key({ altKey: true }), true)).toBeNull();
    expect(predictionActionForKey(key({ isComposing: true }), true)).toBeNull();
    expect(predictionActionForKey(key({ keyCode: 229 }), true)).toBeNull();
    expect(predictionActionForKey(key({ key: "Enter" }), true)).toBeNull();
  });
});
