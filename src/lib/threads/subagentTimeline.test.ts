import { rowText } from "../../test/builders";
import { flush, createRenderEffect, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HarnessSubagentRow,
  HarnessSubagentTimelineEvent,
  RoutedRenDaemonClient,
} from "../daemon/daemon";
import {
  createSubagentTimeline,
  createSubagentTimelineLoader,
  groupSubagentBlocks,
  INITIAL_SUBAGENT_STREAM,
  INITIAL_SUBAGENT_TIMELINE,
  LIVE_REFRESH_MS,
  settleSubagentItems,
  trackSubagentStreamingKey,
  type SubagentTimelineState,
} from "./subagentTimeline";
import type { HarnessSubagentSubscription } from "./harnessSubagents";
import type { TimelineBlock } from "../timeline/turns";
import { must } from "../../test/assert";

type Fetch = RoutedRenDaemonClient["fetchHarnessSubagentTimeline"];
type Page = Awaited<ReturnType<Fetch>>;
type Row = Page["rows"][number];
type Request = NonNullable<Parameters<Fetch>[2]>;

const row = (seq: number, item: Record<string, unknown>, seqEnd = seq): Row => ({
  item: item as Row["item"],
  timestamp: "2026-12-14T06:00:00.000Z",
  seq: seqEnd,
  seqStart: seq,
  seqEnd,
});
const user = (seq: number) => row(seq, { type: "user_message", text: `prompt ${seq}` });
const reply = (seq: number, text: string, seqEnd = seq) =>
  row(seq, { type: "assistant_message", text }, seqEnd);
const tool = (seq: number, status: string, seqEnd = seq) =>
  row(seq, { type: "tool_call", callId: `c${seq}`, name: "Read", status, detail: {} }, seqEnd);
const page = (rows: Row[], overrides: Partial<Page> = {}): Page => {
  const epoch = overrides.epoch ?? "e1";
  const maxSeq = Math.max(0, ...rows.map((r) => r.seq));
  return {
    requestId: "r",
    parentAgentId: "p",
    subagentId: "s",
    provider: "claude",
    direction: "tail",
    epoch,
    startCursor: rows[0] ? { epoch, seq: rows[0].seqStart ?? 0 } : null,
    endCursor: null,
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: 1, maxSeq, nextSeq: maxSeq + 1 },
    hasOlder: false,
    hasNewer: false,
    rows,
    error: null,
    ...overrides,
  };
};
const delta = (
  seq: number,
  item: Record<string, unknown>,
  seqStart = seq,
  epoch = "e1",
): HarnessSubagentRow => ({
  item: item as Row["item"],
  timestamp: "2026-12-14T06:00:01.000Z",
  epoch,
  seqStart,
  seq,
});
const recentReplies = (from: number) =>
  Array.from({ length: 20 }, (_, i) => reply(from + i, `recent ${from + i}`));

function setup() {
  const requests: Request[] = [];
  const settlers: Array<{ resolve: (page: Page) => void; reject: (err: Error) => void }> = [];
  let state: SubagentTimelineState = INITIAL_SUBAGENT_TIMELINE;
  const loader = createSubagentTimelineLoader({
    fetchPage: (req) => (
      requests.push(req),
      new Promise((resolve, reject) => settlers.push({ resolve, reject }))
    ),
    onChange: (next) => {
      state = next;
    },
  });
  const answer = async (next: Page | Error) => {
    await vi.advanceTimersByTimeAsync(0);
    const s = settlers.shift()!;
    if (next instanceof Error) s.reject(next);
    else s.resolve(next);
    await vi.advanceTimersByTimeAsync(0);
  };
  return {
    loader,
    requests,
    answer,
    state: () => state,
    texts: () =>
      state.items.map((i) => (i.type === "tool_call" ? `${i.callId}:${i.status}` : rowText(i))),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("subagentTimeline loader & helpers", () => {
  it("loads tail and incrementally updates keeping unchanged object references", async () => {
    const t = setup();
    void t.loader.refresh();
    await t.answer(page([user(1), tool(2, "running"), reply(3, "Look")]));
    const [prompt, , msg] = t.state().items;
    void t.loader.refresh();
    await t.answer(page([tool(2, "completed", 4), reply(3, "Looking", 5), reply(6, "Done")]));
    expect([
      t.requests[1],
      t.texts(),
      t.state().items[0] === prompt,
      must(t.state().items[2]).key === must(msg).key,
    ]).toEqual([
      { direction: "after", cursor: { epoch: "e1", seq: 3 } },
      ["prompt 1", "c2:completed", "Looking", "Done"],
      true,
      true,
    ]);
  });

  it("applies streamed rows without refetching, growing and updating the rows they anchor to", async () => {
    const t = setup();
    void t.loader.refresh();
    t.loader.applyRow(delta(3, { type: "assistant_message", text: "Look", messageId: "a" }));
    t.loader.applyRow(delta(4, { type: "assistant_message", text: "ing", messageId: "a" }, 3));
    await t.answer(
      page([
        user(1),
        tool(2, "running"),
        row(3, { type: "assistant_message", text: "Look", messageId: "a" }),
      ]),
    );
    expect(t.texts()).toEqual(["prompt 1", "c2:running", "Looking"]);
    const [prompt, call] = t.state().items;

    t.loader.applyRow(delta(5, { type: "user_message", text: "steer" }));
    t.loader.applyRow(delta(6, { type: "assistant_message", text: " on", messageId: "a" }, 3));
    t.loader.applyRow(
      delta(
        7,
        {
          type: "tool_call",
          callId: "c2",
          name: "Read",
          status: "completed",
          detail: { type: "unknown" },
        },
        2,
      ),
    );
    t.loader.applyRow(delta(7, { type: "assistant_message", text: "repeat" }));
    await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS * 2);
    expect([t.texts(), t.requests.length]).toEqual([
      ["prompt 1", "c2:completed", "Looking on", "steer"],
      1,
    ]);
    expect([
      t.state().items[0] === prompt,
      must(t.state().items[1]).key === must(call).key,
    ]).toEqual([true, true]);
  });

  it.each([
    ["a skipped row", delta(5, { type: "assistant_message", text: "late" })],
    ["another epoch", delta(2, { type: "assistant_message", text: "new" }, 2, "e2")],
    ["a row it does not hold", delta(2, { type: "assistant_message", text: "tail" }, 0)],
  ])("refetches once on %s", async (_name, row) => {
    const t = setup();
    void t.loader.refresh();
    await t.answer(page([reply(1, "Hi")]));
    t.loader.applyRow(row);
    t.loader.applyRow({ ...row, seq: row.seq + 1 });
    await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS);
    expect(t.requests.slice(1)).toEqual([{ direction: "after", cursor: { epoch: "e1", seq: 1 } }]);
    await t.answer(page([reply(2, "There", 6)]));
    expect(t.texts()).toEqual(["Hi", "There"]);
  });

  it("keeps rows of unloaded history out and folds rows that arrive while an older page loads", async () => {
    const t = setup();
    void t.loader.refresh();
    await t.answer(page(recentReplies(50), { hasOlder: true }));
    t.loader.applyRow(
      delta(
        70,
        { type: "tool_call", callId: "c9", name: "Read", status: "completed", detail: {} },
        9,
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect([t.state().items.length, t.requests.length]).toEqual([20, 1]);

    void t.loader.loadOlder();
    await vi.advanceTimersByTimeAsync(0);
    t.loader.applyRow(delta(71, { type: "assistant_message", text: " included" }, 10));
    t.loader.applyRow(delta(72, { type: "assistant_message", text: " streamed" }, 10));
    await t.answer(page([tool(9, "completed", 70), reply(10, "older included", 71)]));
    await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS * 2);
    expect([t.texts().slice(0, 2), t.state().items.length, t.requests.length]).toEqual([
      ["c9:completed", "older included streamed"],
      22,
      2,
    ]);
  });

  it("prepends older rows once, reloads on stale cursor, separates older errors, and stops when disposed", async () => {
    const t = setup();
    void t.loader.refresh();
    await t.answer(page(recentReplies(50), { hasOlder: true }));
    const commit = vi.fn((apply: () => void) => apply());
    void t.loader.loadOlder(commit);
    void t.loader.loadOlder(commit);
    await t.answer(new Error("Connection lost"));
    expect(t.state()).toMatchObject({ older: "failed", error: null });
    void t.loader.loadOlder(commit);
    await t.answer(page([user(1), tool(2, "completed", 50)]));
    expect([commit.mock.calls.length, t.state().older]).toEqual([1, "exhausted"]);

    const stale = setup();
    void stale.loader.refresh();
    await stale.answer(page(recentReplies(50), { hasOlder: true }));
    void stale.loader.loadOlder();
    await stale.answer(page([reply(1, "other")], { epoch: "e2", reset: true, staleCursor: true }));
    expect(stale.requests[2]).toMatchObject({ direction: "tail" });
    await stale.answer(page([reply(1, "fresh")], { epoch: "e2" }));
    expect(stale.texts()).toEqual(["fresh"]);
  });

  it("keeps older loading locked when a reset refresh resolves while an older page request is queued", async () => {
    const t = setup();
    void t.loader.refresh();
    await t.answer(page(recentReplies(50), { hasOlder: true }));

    void t.loader.refresh();
    await t.answer(page([], { epoch: "e2", reset: true }));
    expect(t.requests[2]).toMatchObject({ direction: "tail" });

    void t.loader.loadOlder();
    expect(t.state().older).toBe("loading");

    await t.answer(page(recentReplies(80), { epoch: "e2", hasOlder: true }));
    expect(t.state().older).toBe("loading");

    void t.loader.loadOlder();
    expect(t.requests.filter((req) => req.direction === "before")).toHaveLength(1);

    await t.answer(page([reply(10, "older 10")], { epoch: "e2", hasOlder: false }));
    expect(t.state().older).toBe("exhausted");
    expect(t.requests.filter((req) => req.direction === "before")).toHaveLength(1);
    expect(t.texts()[0]).toBe("older 10");
  });

  it("coalesces live refresh bursts, surfaces RPC errors cleanly, settles tools, tracks streaming, and preserves step group keys", async () => {
    const t = setup();
    void t.loader.refresh();
    await vi.advanceTimersByTimeAsync(0);
    t.loader.scheduleRefresh();
    t.loader.scheduleRefresh();
    await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS);
    expect(t.requests).toHaveLength(1);
    await t.answer(page([reply(1, "Hi")]));
    await t.answer(page([reply(2, "There")]));
    expect(t.texts()).toEqual(["Hi", "There"]);

    const raw = [user(1), tool(2, "running")];
    const items = page(raw).rows.map((r) => ({
      ...r.item,
      key: `k${r.seq}`,
      seqStart: r.seqStart,
      seqEnd: r.seqEnd,
    })) as SubagentTimelineState["items"];
    const settled = settleSubagentItems([], items, "canceled");
    expect(settled[0]).toBe(items[0]);
    expect(settled[1]).toMatchObject({ status: "canceled" });

    const s1 = trackSubagentStreamingKey(
      INITIAL_SUBAGENT_STREAM,
      [{ key: "a1", type: "assistant_message", text: "Hi" }],
      "running",
    );
    const s2 = trackSubagentStreamingKey(
      s1,
      [{ key: "a1", type: "assistant_message", text: "Hi there" }],
      "running",
    );
    expect([
      s1.kind,
      s2.kind,
      trackSubagentStreamingKey(
        s2,
        [{ key: "a1", type: "assistant_message", text: "Hi there" }],
        "completed",
      ).kind,
    ]).toEqual(["tracking", "streaming", "idle"]);

    const b1: TimelineBlock[] = groupSubagentBlocks([], items.slice(1));
    const b2 = groupSubagentBlocks(b1, items);
    expect(b2[1]).toMatchObject({ kind: "steps", key: must(b1[0]).key });
  });

  it("never renders a prior transcript under a new subagent or parent", async () => {
    const frames: string[] = [];
    const ctx = createRoot((dispose) => {
      const [parentThreadId, setParent] = createSignal("p");
      const [subagentId, setId] = createSignal("a");
      const timeline = createSubagentTimeline({
        client: () => ({
          fetchHarnessSubagentTimeline: async (parent, id) => page([reply(1, parent + id)]),
        }),
        subscription: () => "ready",
        recover: () => {},
        parentThreadId,
        subagentId,
        onTimeline: () => () => {},
      });
      createRenderEffect(
        () => [parentThreadId(), subagentId(), timeline()?.state().items.map(rowText)].join("/"),
        (frame) => {
          frames.push(frame);
        },
      );
      return { dispose, setId, setParent };
    });
    await vi.advanceTimersByTimeAsync(0);
    ctx.setId("b");
    await vi.advanceTimersByTimeAsync(0);
    ctx.setParent("q");
    await vi.advanceTimersByTimeAsync(0);
    expect(frames).toEqual(["p/a/", "p/a/pa", "p/b/", "p/b/pb", "q/b/", "q/b/qb"]);
    ctx.dispose();
  });

  it("ignores late replies on switch/close and refreshes on matching activity or resubscribe", async () => {
    const settlers = new Map<string, (page: Page) => void>();
    const handlers = new Set<(event: HarnessSubagentTimelineEvent) => void>();
    const fetch = vi.fn<Fetch>(
      (parent, id) => new Promise((resolve) => settlers.set(`${parent}/${id}`, resolve)),
    );
    await createRoot(async (dispose) => {
      const [subagentId, setSubagentId] = createSignal<string | null>("a");
      const [subscription, setSubscription] = createSignal<HarnessSubagentSubscription>("ready");
      const timeline = createSubagentTimeline({
        client: () => ({ fetchHarnessSubagentTimeline: fetch }),
        subscription,
        recover: () => {},
        parentThreadId: () => "p",
        subagentId,
        onTimeline: (h) => (handlers.add(h), () => handlers.delete(h)),
      });
      await vi.advanceTimersByTimeAsync(0);
      setSubagentId("b");
      await vi.advanceTimersByTimeAsync(0);
      settlers.get("p/a")!(page([reply(1, "stale")]));
      settlers.get("p/b")!(page([reply(1, "fresh")]));
      await vi.advanceTimersByTimeAsync(0);
      expect(timeline()?.state().items.map(rowText)).toEqual(["fresh"]);

      for (const handler of handlers) {
        handler({
          parentThreadId: "p",
          subagentId: "other",
          row: delta(2, { type: "assistant_message", text: "elsewhere" }),
        });
        handler({
          parentThreadId: "p",
          subagentId: "b",
          row: delta(2, { type: "assistant_message", text: "streamed" }),
        });
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(timeline()?.state().items.map(rowText)).toEqual(["fresh", "streamed"]);

      setSubscription("pending");
      flush();
      setSubscription("ready");
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(3);
      setSubagentId(null);
      flush();
      expect([timeline()?.state().items.map(rowText), handlers.size]).toEqual([
        ["fresh", "streamed"],
        0,
      ]);
      dispose();
    });
  });

  it("freezes the closing snapshot without retaining a live loader or leaking across parent switches", async () => {
    const settlers = new Map<string, (page: Page) => void>();
    const handlers = new Set<(event: HarnessSubagentTimelineEvent) => void>();
    const recover = vi.fn();
    const fetch = vi.fn<Fetch>(
      (parent, id) => new Promise((resolve) => settlers.set(`${parent}/${id}`, resolve)),
    );
    await createRoot(async (dispose) => {
      const [parentThreadId, setParentThreadId] = createSignal("p1");
      const [subagentId, setSubagentId] = createSignal<string | null>("a");
      const [subscription, setSubscription] = createSignal<HarnessSubagentSubscription>("ready");
      const timeline = createSubagentTimeline({
        client: () => ({ fetchHarnessSubagentTimeline: fetch }),
        subscription,
        recover,
        parentThreadId,
        subagentId,
        onTimeline: (h) => (handlers.add(h), () => handlers.delete(h)),
      });
      await vi.advanceTimersByTimeAsync(0);
      settlers.get("p1/a")!(page([reply(1, "hello")]));
      await vi.advanceTimersByTimeAsync(0);
      const openHandle = timeline();
      expect(openHandle?.state().items.map(rowText)).toEqual(["hello"]);

      setSubagentId(null);
      flush();
      expect(timeline()).toBe(openHandle);
      expect(handlers.size).toBe(0);
      expect(timeline()?.state().items.map(rowText)).toEqual(["hello"]);

      setSubscription("failed");
      expect(timeline()?.state().error).toBeNull();
      timeline()?.refresh();
      await timeline()?.loadOlder();
      expect(recover).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);

      setParentThreadId("p2");
      flush();
      expect(timeline()).toBeNull();

      setSubscription("ready");
      setSubagentId("a");
      await vi.advanceTimersByTimeAsync(0);
      expect(timeline()).not.toBe(openHandle);
      settlers.get("p2/a")!(page([reply(1, "reopened")]));
      await vi.advanceTimersByTimeAsync(0);
      expect(timeline()?.state().items.map(rowText)).toEqual(["reopened"]);

      const switchingHandle = timeline();
      setParentThreadId("p3");
      setSubagentId(null);
      flush();

      expect(timeline()).toBe(switchingHandle);
      expect(timeline()?.state().items.map(rowText)).toEqual(["reopened"]);
      expect(handlers.size).toBe(0);

      setParentThreadId("p4");
      flush();
      expect(timeline()).toBeNull();
      dispose();
    });
  });

  it("does not refetch when an unrelated dependency recomputes the same ready subscription status", async () => {
    const fetch = vi.fn<Fetch>(async () => page([reply(1, "steady")]));
    await createRoot(async (dispose) => {
      const [unrelatedTick, setUnrelatedTick] = createSignal(0);
      const [status, setStatus] = createSignal<HarnessSubagentSubscription>("ready");
      const timeline = createSubagentTimeline({
        client: () => ({ fetchHarnessSubagentTimeline: fetch }),
        subscription: () => {
          unrelatedTick();
          return status();
        },
        recover: () => {},
        parentThreadId: () => "p",
        subagentId: () => "a",
        onTimeline: () => () => {},
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(timeline()?.state().loaded).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);

      setUnrelatedTick(1);
      await vi.advanceTimersByTimeAsync(0);
      setUnrelatedTick(2);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(1);

      setStatus("pending");
      flush();
      setStatus("ready");
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(2);
      dispose();
    });
  });
});
