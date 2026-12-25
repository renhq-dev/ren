import { describe, expect, it } from "vitest";
import { createLiveCommit, liveBlockMotion } from "./arrivals";
import { parseMessageSegments, reconcileSegments } from "./segments";
import { toTimelineItem, type TimelineItem } from "./timeline";
import { makeToolCall } from "../../test/builders";
import { groupTimelineBlocks, type TimelineBlock } from "./turns";
import { must } from "../../test/assert";

const tool = (key: string): TimelineItem =>
  toTimelineItem(makeToolCall(key, { name: "Read", status: "running" }), key);
const user = (key: string) =>
  toTimelineItem({ type: "user_message", text: key, messageId: key }, key);
const reply = (key: string) =>
  toTimelineItem({ type: "assistant_message", text: key, messageId: key }, key);
const notice = (key: string) =>
  toTimelineItem({ type: "notification", level: "warning", message: "Rate limited" }, key);
const compacted = (key: string) => toTimelineItem({ type: "compaction", status: "completed" }, key);

describe("live block motion", () => {
  it("materializes new steps and assistant replies and delivers new markers, leaving user messages to their own motion", () => {
    const blocks = groupTimelineBlocks([
      user("1"),
      tool("2"),
      reply("3"),
      notice("4"),
      compacted("5"),
    ]);
    const motion = (type: string) =>
      liveBlockMotion(
        blocks.find((b) => (b.kind === "steps" ? type === "steps" : b.item.type === type))!,
      );
    expect(motion("steps")).toBe("materialize");
    expect(motion("assistant_message")).toBe("materialize");
    expect(motion("notification")).toBe("settle");
    expect(motion("compaction")).toBe("settle");
    expect(motion("user_message")).toBeNull();
  });

  it("moves only blocks that mount inside a live commit, never on open, a cached switch, Load earlier, or a reload", () => {
    const commit = createLiveCommit();
    const [steps, assistant] = groupTimelineBlocks([tool("1"), reply("2")]);
    expect(commit.motionFor(must(steps))).toBeNull();
    expect(commit.motionFor(must(assistant))).toBeNull();
    commit.begin();
    expect(commit.motionFor(must(steps))).toBe("materialize");
    expect(commit.motionFor(must(assistant))).toBe("materialize");
    commit.end();
    expect(commit.motionFor(must(steps))).toBeNull();
    expect(commit.motionFor(must(assistant))).toBeNull();
  });

  it("keeps a steps group's key while tools append into it, so it never materializes twice", () => {
    const keyOf = (blocks: TimelineBlock[]) => blocks.find((b) => b.kind === "steps")!.key;
    const before = groupTimelineBlocks([user("1"), tool("2")]);
    const after = groupTimelineBlocks([user("1"), tool("2"), tool("3"), tool("4")]);
    expect(keyOf(after)).toBe(keyOf(before));
  });

  it("keeps a streaming code block's key while lines append, so it never materializes twice", () => {
    const first = reconcileSegments([], parseMessageSegments("Here:\n\n```ts\nconst a = 1;\n", []));
    const grown = reconcileSegments(
      first,
      parseMessageSegments("Here:\n\n```ts\nconst a = 1;\nconst b = 2;\n", first),
    );
    const code = (list: typeof first) => list.find((s) => s.kind === "code")!;
    expect(code(grown).key).toBe(code(first).key);
  });
});
