import { describe, expect, it } from "vitest";
import { arrivalMotion, createFreshKeys, findArrivals, planLiveLanding } from "./arrivals";
import type { ThreadMessage, TimelineItem } from "./timeline";
import { must } from "../../test/assert";

const userItem = (
  key: string,
  ids: { clientMessageId?: string; messageId?: string } = {},
): TimelineItem => ({
  key,
  type: "user_message",
  text: key,
  ...ids,
});
const reply = (key: string): TimelineItem => ({ key, type: "assistant_message", text: key });
const threadMessage = (key: string): TimelineItem => ({
  key,
  type: "tool_call",
  threadMessage: { event: "finished", text: "done", senderId: "a1" } as unknown as ThreadMessage,
});

describe("arrivalMotion", () => {
  it("lifts user and thread messages, settles PR wakes, and leaves every other row still", () => {
    expect(arrivalMotion(userItem("u"))).toBe("lift");
    expect(arrivalMotion(userItem("w", { messageId: "pr-watch:pw_a:1" }))).toBe("settle");
    expect(arrivalMotion(threadMessage("t"))).toBe("lift");
    expect(arrivalMotion(reply("r"))).toBeNull();
    expect(arrivalMotion({ type: "tool_call" })).toBeNull();
  });
});

describe("findArrivals", () => {
  it("picks only new user and thread messages from a live delta", () => {
    const known = [userItem("user:a"), reply("r1")];
    const incoming = [reply("r2"), userItem("user:b"), threadMessage("t1")];
    expect(findArrivals(known, incoming).map((item) => item.key)).toEqual(["user:b", "t1"]);
  });

  it("keeps an echo of the optimistic bubble still, by key or by its message ids", () => {
    const optimistic = userItem("user:m1", { clientMessageId: "m1", messageId: "m1" });
    expect(findArrivals([optimistic], [userItem("user:m1", { clientMessageId: "m1" })])).toEqual(
      [],
    );
    expect(findArrivals([optimistic], [userItem("e:9", { messageId: "m1" })])).toEqual([]);
  });

  const counted = (items: TimelineItem[]) => {
    let reads = 0;
    return {
      reads: () => reads,
      history: {
        *[Symbol.iterator]() {
          for (const item of items) {
            reads++;
            yield item;
          }
        },
      },
    };
  };

  it("never reads the history for a streaming delta with nothing that can arrive", () => {
    const { history, reads } = counted(Array.from({ length: 5000 }, (_, i) => reply(`r${i}`)));
    expect(findArrivals(history, [reply("r5000")])).toEqual([]);
    expect(findArrivals(history, [reply("r5001"), { key: "call:1", type: "tool_call" }])).toEqual(
      [],
    );
    expect(reads()).toBe(0);
  });

  it("reads the history once for a mixed delta and finds only the new arrival", () => {
    const optimistic = userItem("user:m1", { clientMessageId: "m1" });
    const { history, reads } = counted([optimistic, reply("r1")]);
    const card = threadMessage("t1");
    expect(
      findArrivals(history, [reply("r2"), card, userItem("e:4", { clientMessageId: "m1" })]),
    ).toEqual([card]);
    expect(reads()).toBe(2);
  });

  it("counts a repeated key in one delta once", () => {
    const first = userItem("user:q");
    expect(findArrivals([], [first, userItem("user:q")])).toEqual([first]);
  });
});

describe("planLiveLanding", () => {
  const scrolledUp = { atLatest: false, stuck: false };
  const atBottom = { atLatest: true, stuck: true };
  const never = () => null;
  const landing = (landed: TimelineItem) => ({ landed, replacedKeys: new Set<string>() });

  it("always scrolls to a message sent with Send now, even from far up the thread", () => {
    const sent = userItem("user:q");
    expect(planLiveLanding([sent], scrolledUp, ([item]) => landing(must(item)))).toEqual({
      kind: "scroll",
      item: sent,
    });
  });

  it("scrolls to an auto-dispatched queued message only while reading the latest", () => {
    const sent = userItem("user:q");
    expect(planLiveLanding([sent], atBottom, never)).toEqual({ kind: "scroll", item: sent });
    expect(planLiveLanding([sent], scrolledUp, never)).toEqual({ kind: "follow" });
  });

  it("asks about Send now with every sent message in the batch before reading the position", () => {
    const asked: string[][] = [];
    planLiveLanding([userItem("user:x"), reply("r"), userItem("user:y")], atBottom, (sent) => {
      asked.push(sent.map((item) => item.key));
      return null;
    });
    expect(asked).toEqual([["user:x", "user:y"]]);
  });

  it("scrolls to the promoted message of a batch, not the last one", () => {
    const x = userItem("user:x", { clientMessageId: "x" });
    const y = userItem("user:y", { clientMessageId: "y" });
    expect(planLiveLanding([x, y], scrolledUp, () => landing(x))).toEqual({
      kind: "scroll",
      item: x,
    });
  });

  it("glides to a thread message only while following the bottom, never yanks a reader, and never asks about Send now", () => {
    const card = threadMessage("t1");
    let asked = 0;
    const track = () => (asked++, null);
    expect(planLiveLanding([card], atBottom, track)).toEqual({ kind: "glide" });
    expect(planLiveLanding([card], scrolledUp, track)).toEqual({ kind: "follow" });
    expect(asked).toBe(0);
  });

  it("follows plain streaming deltas without asking about Send now", () => {
    let asked = 0;
    expect(planLiveLanding([], atBottom, () => (asked++, null))).toEqual({ kind: "follow" });
    expect(asked).toBe(0);
  });
});

describe("createFreshKeys", () => {
  it("evicts unclaimed sends on the next add while keeping renewed keys", () => {
    let now = 0;
    let reads = 0;
    const fresh = createFreshKeys(1000, () => {
      reads++;
      return now;
    });
    fresh.add("renewed");
    fresh.add("unmounted");
    now = 500;
    fresh.add("renewed");
    now = 1001;
    fresh.add("next");
    const before = reads;
    expect(fresh.take("unmounted")).toBe(false);
    expect(reads).toBe(before);
    expect(fresh.take("renewed")).toBe(true);
  });

  it("lifts a sent bubble once, only within its window", () => {
    let now = 0;
    const fresh = createFreshKeys(1000, () => now);
    fresh.add("user:a");
    fresh.add("user:b");
    expect(fresh.take("user:a")).toBe(true);
    expect(fresh.take("user:a")).toBe(false);
    now = 1500;
    expect(fresh.take("user:b")).toBe(false);
    expect(fresh.take("user:c")).toBe(false);
  });
});
