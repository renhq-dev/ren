import { describe, expect, it } from "vitest";
import {
  classifyQueueExit,
  createQueueIntents,
  diffQueueItems,
  resolveQueueDeck,
  type QueueExit,
} from "./queueRows";

type Item = { id: string; text?: string };

const item = (id: string, text = id): Item => ({ id, text });

describe("classifyQueueExit", () => {
  it("reads a front departure without an intent as a launch and anything else as a remove", () => {
    expect(classifyQueueExit("a", "a", undefined)).toBe("launch");
    expect(classifyQueueExit("b", "a", undefined)).toBe("remove");
    expect(classifyQueueExit("b", null, undefined)).toBe("remove");
  });

  it("lets the user's own action decide the exit direction", () => {
    expect(classifyQueueExit("a", "a", "withdraw")).toBe("withdraw");
    expect(classifyQueueExit("a", "a", "remove")).toBe("remove");
    expect(classifyQueueExit("c", "a", "launch")).toBe("launch");
  });
});

describe("resolveQueueDeck", () => {
  const a = item("a");
  const b = item("b");
  const c = item("c");
  const d = item("d");

  it("returns an empty state for 0 items", () => {
    expect(resolveQueueDeck([], false)).toEqual({
      total: 0,
      expanded: false,
      collapsed: false,
      peekCount: 0,
      peekPaddingPx: 0,
      cards: [],
    });
    expect(resolveQueueDeck([], true).expanded).toBe(false);
  });

  it("renders 1 item as a standalone card with no peek layers even if expanded was requested", () => {
    for (const expanded of [false, true]) {
      expect(resolveQueueDeck([a], expanded)).toEqual({
        total: 1,
        expanded: false,
        collapsed: false,
        peekCount: 0,
        peekPaddingPx: 0,
        cards: [{ item: a, index: 0, depth: 0, isFront: true, isPeek: false }],
      });
    }
  });

  it("collapses 2 items into 1 front card and 1 peeking card with 6px top padding", () => {
    expect(resolveQueueDeck([a, b], false)).toEqual({
      total: 2,
      expanded: false,
      collapsed: true,
      peekCount: 1,
      peekPaddingPx: 6,
      cards: [
        { item: a, index: 0, depth: 0, isFront: true, isPeek: false },
        { item: b, index: 1, depth: 1, isFront: false, isPeek: true },
      ],
    });
  });

  it("caps collapsed peeking cards at 2 with 12px top padding for 3 or more items", () => {
    const three = resolveQueueDeck([a, b, c], false);
    expect(three.peekCount).toBe(2);
    expect(three.peekPaddingPx).toBe(12);
    expect(three.cards.map((card) => [card.item.id, card.depth, card.isPeek])).toEqual([
      ["a", 0, false],
      ["b", 1, true],
      ["c", 2, true],
    ]);

    const four = resolveQueueDeck([a, b, c, d], false);
    expect(four.total).toBe(4);
    expect(four.peekCount).toBe(2);
    expect(four.peekPaddingPx).toBe(12);
    expect(four.cards.map((card) => card.item.id)).toEqual(["a", "b", "c"]);
  });

  it("fans all items out at depth 0 with 0px peek padding when expanded", () => {
    const state = resolveQueueDeck([a, b, c, d], true);
    expect(state.total).toBe(4);
    expect(state.expanded).toBe(true);
    expect(state.collapsed).toBe(false);
    expect(state.peekCount).toBe(0);
    expect(state.peekPaddingPx).toBe(0);
    expect(
      state.cards.map((card) => [card.item.id, card.depth, card.isFront, card.isPeek]),
    ).toEqual([
      ["a", 0, true, false],
      ["b", 0, false, false],
      ["c", 0, false, false],
      ["d", 0, false, false],
    ]);
  });
});

describe("diffQueueItems", () => {
  const a = item("a");
  const b = item("b");
  const c = item("c");

  it("identifies entered ids and classifies directional exits while consuming intents", () => {
    const intents = createQueueIntents();
    intents.intend("b", "withdraw");
    const diff = diffQueueItems([a, b], [a, c], intents.map);
    expect([...diff.enteredIds]).toEqual(["c"]);
    expect(diff.exited).toEqual([{ id: "b", item: b, exit: "withdraw" }]);
    expect(intents.map.has("b")).toBe(false);
  });

  it("classifies unintended front departure as launch and middle departure as remove", () => {
    const intents = new Map<string, QueueExit>();
    const front = diffQueueItems([a, b, c], [b, c], intents);
    expect(front.exited).toEqual([{ id: "a", item: a, exit: "launch" }]);

    const middle = diffQueueItems([a, b, c], [a, c], intents);
    expect(middle.exited).toEqual([{ id: "b", item: b, exit: "remove" }]);
  });

  it("forgets an intent when an action rolls back", () => {
    const intents = createQueueIntents();
    intents.intend("b", "launch");
    intents.forget("b");
    const diff = diffQueueItems([a, b], [a], intents.map);
    expect(diff.exited).toEqual([{ id: "b", item: b, exit: "remove" }]);
  });
});
