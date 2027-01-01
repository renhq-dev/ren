import { describe, expect, it } from "vitest";
import { diffQueueItems, resolveQueueDeck, type QueueExit } from "./queueRows";

const a = { id: "a" };
const b = { id: "b" };
const c = { id: "c" };
const d = { id: "d" };

describe("queue deck", () => {
  it("keeps a single card flat and shows up to two behind the lead when collapsed", () => {
    for (const expanded of [false, true]) {
      expect(resolveQueueDeck([], expanded)).toEqual({ total: 0, mode: "flat", cards: [] });
      expect(resolveQueueDeck([a], expanded)).toEqual({ total: 1, mode: "flat", cards: [a] });
    }
    expect(resolveQueueDeck([a, b], false).cards).toEqual([a, b]);
    expect(resolveQueueDeck([a, b, c, d], false)).toEqual({
      total: 4,
      mode: "collapsed",
      cards: [a, b, c],
    });
    expect(resolveQueueDeck([a, b, c, d], true)).toEqual({
      total: 4,
      mode: "expanded",
      cards: [a, b, c, d],
    });
  });

  it("launches a departing lead and removes other departures unless the user chose otherwise", () => {
    const intents = new Map<string, QueueExit>([
      ["a", "remove"],
      ["b", "withdraw"],
      ["c", "launch"],
    ]);
    const diff = diffQueueItems([a, b, c], [d], intents);
    expect([...diff.enteredIds]).toEqual(["d"]);
    expect(diff.exited).toEqual([
      { id: "a", exit: "remove" },
      { id: "b", exit: "withdraw" },
      { id: "c", exit: "launch" },
    ]);
    expect(intents.size).toBe(0);
    expect(diffQueueItems([a, b, c], [c], intents).exited).toEqual([
      { id: "a", exit: "launch" },
      { id: "b", exit: "remove" },
    ]);
  });
});
