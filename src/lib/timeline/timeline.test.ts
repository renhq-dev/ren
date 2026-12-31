import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "@ren/protocol/agent-types";
import {
  FORK_ORIGIN_TYPE,
  formatThreadMessageText,
  formatUserFileName,
  insertForkOriginDividers,
  parseForkOrigin,
  parseUserFiles,
  shouldRefetchOnEvent,
  toTimelineItem,
  userVideoSrc,
  type RawTimelinePageEntry,
  type RawTimelinePageResult,
  type TimelineItem,
  type TimelinePageFetchOptions,
} from "./timeline";
import { groupTimelineBlocks, isChapterItem } from "./turns";
import {
  fetchTimelineMessagePage,
  isVisibleMessageItem,
  sameTimelineCursor,
  sliceCachedTimelineTail,
  TIMELINE_TARGET_MESSAGES,
} from "./timelinePaging";
import {
  collectConfirmedMessageIds,
  filterTimelineOlderPrefix,
  findMatchedOptimisticIds,
  mergeOptimisticItems,
  mergeTimelineItem,
  mergeTimelineTailPage,
  reconcileTimelineItems,
  stripReplacedTimelineKeys,
} from "./timelineReconcile";
import { rowText, makeTimelineEntry, makeTimelinePage, makeToolCall } from "../../test/builders";
import { must } from "../../test/assert";

const SENDER = "f84e0ba7-38ff-460e-b5e6-c3814fab8bd3";
const mk = <T extends AgentTimelineItem>(raw: T, seq: number, epoch = "e1", timestamp?: string) =>
  toTimelineItem(raw, `${epoch}:${seq}`, timestamp, { epoch, seqStart: seq, seqEnd: seq });
const assistant = (
  seqStart: number,
  seqEnd: number,
  text: string,
  messageId?: string,
  epoch = "e1",
  timestamp?: string,
) =>
  toTimelineItem(
    { type: "assistant_message", text, ...(messageId !== undefined ? { messageId } : {}) },
    `${epoch}:${seqStart}`,
    timestamp,
    { epoch, seqStart, seqEnd },
  );
const tool = (
  seqStart: number,
  seqEnd: number,
  callId: string,
  status = "completed",
  epoch = "e1",
  extra: Record<string, unknown> = {},
) =>
  toTimelineItem(
    makeToolCall(callId, { name: "browser.evaluate_script", status, ...extra }),
    `${epoch}:${seqStart}`,
    undefined,
    { epoch, seqStart, seqEnd },
  );

const liveSwitch: AgentTimelineItem = {
  type: "provider_switch",
  fromProvider: "claude",
  toProvider: "antigravity",
  fromModel: "claude-opus-5-5",
  toModel: "gemini-4-neon",
  context: { includedItems: 64, truncated: true, charCount: 10, budgetChars: 5 },
};

describe("timeline reducer & reconciliation", () => {
  it("reuses equivalent todo snapshots and replaces changes outside the active task", () => {
    const tasks = [
      { id: "a", text: "Test", activeForm: "Testing", status: "in_progress", completed: false },
      { text: "Publish", completed: false },
    ] as const;
    const snapshot = mk({ type: "todo", items: [...tasks] }, 1);
    const repeat = mk({ type: "todo", items: tasks.map((item) => ({ ...item })) }, 1);
    const updated = mk({ type: "todo", items: [tasks[0], { ...tasks[1], completed: true }] }, 1);
    expect(snapshot.todoItems).toEqual(tasks);
    expect(reconcileTimelineItems([snapshot], [repeat])[0]).toBe(snapshot);
    expect(reconcileTimelineItems([snapshot], [updated])[0]).toBe(updated);
  });

  it("merges contiguous deltas, isolates noncontiguous blocks, updates tool_call by callId, and classifies events/visibility", () => {
    const a = toTimelineItem({ type: "assistant_message", text: "Hello ", messageId: "m1" }, "e:1");
    const b = toTimelineItem({ type: "assistant_message", text: "world", messageId: "m1" }, "e:2");
    expect(mergeTimelineItem([a], b)[0]).toMatchObject({ text: "Hello world" });
    expect(
      mergeTimelineItem(
        [a],
        toTimelineItem({ type: "assistant_message", text: "next" }, "e:3"),
        false,
      ),
    ).toHaveLength(2);

    const t1 = toTimelineItem(makeToolCall("c1", { name: "shell" }), "e:2");
    const noncontig = [
      t1,
      toTimelineItem({ type: "assistant_message", text: "B", messageId: "m1" }, "e:3"),
    ].reduce<TimelineItem[]>((acc, item) => mergeTimelineItem(acc, item), [a]);
    expect([noncontig.length, new Set(noncontig.map((m) => m.key)).size]).toEqual([3, 3]);
    const runningTool = toTimelineItem(
      makeToolCall("c1", { name: "shell", status: "running" }),
      "e:2",
    );
    const done = mergeTimelineItem(
      [runningTool],
      toTimelineItem(
        makeToolCall("c1", { name: "shell", detail: { type: "shell", command: "pnpm test" } }),
        "e:4",
      ),
    );
    expect(done).toMatchObject([{ status: "completed", detail: { command: "pnpm test" } }]);

    expect(
      ["turn_completed", "replacement", "rewind", "subscription_restored"].every(
        shouldRefetchOnEvent,
      ),
    ).toBe(true);
    expect(shouldRefetchOnEvent("timeline")).toBe(false);
    expect(isVisibleMessageItem(a)).toBe(true);
    expect(
      isVisibleMessageItem(toTimelineItem({ type: "assistant_message", text: "  " }, "e:5")),
    ).toBe(false);
    expect(isVisibleMessageItem(t1)).toBe(false);
    expect(isVisibleMessageItem(toTimelineItem({ type: "error", message: "boom" }, "e:6"))).toBe(
      true,
    );
  });

  it("parses user images/attachments and preserves row refs while unchanged", () => {
    const raw = (size: number): Extract<AgentTimelineItem, { type: "user_message" }> => ({
      type: "user_message",
      text: "compare",
      clientMessageId: "m1",
      attachments: [
        {
          type: "uploaded_file",
          id: "f1",
          fileName: "a.log",
          mimeType: "text/plain",
          size,
          path: "/u/a.log",
        },
        {
          type: "uploaded_file",
          id: "i1",
          fileName: "a.png",
          mimeType: "image/png",
          size: 1,
          path: "/u/a.png",
        },
        { type: "text", mimeType: "text/plain", text: "note" },
      ],
    });
    const item = toTimelineItem(raw(10), "e:1");
    expect(item.files).toEqual([
      {
        id: "f1",
        path: "/u/a.log",
        fileName: "a.log",
        mimeType: "text/plain",
        kind: "file",
        size: 10,
      },
      { fileName: "", kind: "text" },
    ]);
    expect(formatUserFileName(must(item.files?.[1]))).toBe("Pasted text");
    expect(reconcileTimelineItems([item], [toTimelineItem(raw(10), "e:1")])[0]).toBe(item);
    expect(reconcileTimelineItems([item], [toTimelineItem(raw(11), "e:1")])[0]).not.toBe(item);

    const prevNested = toTimelineItem(
      makeToolCall("c1", { name: "edit", detail: { args: { lines: [1, 2] } } }),
      "e:1",
    );
    const sameNested = toTimelineItem(
      makeToolCall("c1", { name: "edit", detail: { args: { lines: [1, 2] } } }),
      "e:1",
    );
    const diffNested = toTimelineItem(
      makeToolCall("c1", { name: "edit", detail: { args: { lines: [1, 3] } } }),
      "e:1",
    );
    expect(reconcileTimelineItems([prevNested], [sameNested])[0]).toBe(prevNested);
    expect(reconcileTimelineItems([prevNested], [diffNested])[0]).toBe(diffNested);
  });

  it("keeps repeated messages distinct when a snapshot rekeys them and replaces only a changed image", () => {
    const row = (key: string, path: string) =>
      toTimelineItem(
        {
          type: "user_message",
          text: "same",
          images: [{ id: "img", fileName: "shot", mimeType: "image/png", size: 1, path }],
        },
        key,
      );
    const a = row("a", "/a.png");
    const b = row("b", "/b.png");
    const next = reconcileTimelineItems([a, b], [row("x", "/b.png"), row("y", "/a.png")]);
    expect(next[0]).toBe(b);
    expect(next[1]).toBe(a);
    const changed = row("a", "/c.png");
    const updated = reconcileTimelineItems(next, [row("b", "/b.png"), changed]);
    expect(updated[0]).toBe(b);
    expect(updated[1]).toBe(changed);
  });

  it("matches optimistic user messages strictly by clientMessageId and retains local previews stably", () => {
    const opt1 = toTimelineItem(
      { type: "user_message", text: "ping", clientMessageId: "r1" },
      "user:r1",
    );
    const opt2 = toTimelineItem(
      { type: "user_message", text: "ping", clientMessageId: "r2" },
      "user:r2",
    );
    const echo = toTimelineItem(
      { type: "user_message", text: "ping", clientMessageId: "r1", messageId: "r1" },
      "epoch:50",
    );
    expect(echo.key).toBe("user:r1");
    expect(
      findMatchedOptimisticIds(
        [echo],
        [
          { id: "r1", item: opt1 },
          { id: "r2", item: opt2 },
        ],
      ),
    ).toEqual(["r1"]);
    expect(
      mergeOptimisticItems(
        [echo],
        [
          { id: "r1", item: opt1 },
          { id: "r2", item: opt2 },
        ],
      ),
    ).toHaveLength(2);

    const uploaded = toTimelineItem(
      {
        type: "user_message",
        text: "shot",
        clientMessageId: "img-2",
        images: [
          { id: "a", fileName: "a.png", mimeType: "image/png", size: 1, path: "/u/a.png" },
          { id: "b", fileName: "b.png", mimeType: "image/png", size: 1, path: "/u/b.png" },
        ],
      },
      "user:img-2",
    );
    const previews = [{ id: "a", path: "data:image/png;base64,QQ==" }];
    const hydrated = mergeOptimisticItems([uploaded], [], () => previews);
    expect(hydrated[0]).toMatchObject({
      images: [{ path: "data:image/png;base64,QQ==" }, { path: "/u/b.png" }],
    });
    expect(mergeOptimisticItems([uploaded], [], () => previews)[0]).toBe(hydrated[0]);
  });

  it("reconciles sliding tails, drops retired rows, replaces epochs, and merges duplicate tool keys", () => {
    const prev = [
      mk({ type: "user_message", text: "keep" }, 1),
      mk({ type: "assistant_message", text: "rewound" }, 50),
    ];
    const incoming = [mk({ type: "user_message", text: "new" }, 120)];
    expect(
      mergeTimelineTailPage(prev, incoming, "e1", 120, false, [
        { seq: 110, retireFromSeq: 20 },
      ]).map(rowText),
    ).toEqual(["keep", "new"]);
    expect(mergeTimelineTailPage(prev, incoming, "e1", 120, true).map(rowText)).toEqual(["new"]);
    expect(sameTimelineCursor({ epoch: "e1", seq: 42 }, { epoch: "e1", seq: 42 })).toBe(true);
    expect(sameTimelineCursor({ epoch: "e1", seq: 42 }, { epoch: "e2", seq: 42 })).toBe(false);

    const mergedTool = mergeTimelineTailPage(
      [mk({ type: "user_message", text: "old" }, 1), tool(2, 2, "c1", "running")],
      [tool(2, 10, "c1", "completed")],
      "e1",
      5,
      false,
    );
    expect(mergedTool).toMatchObject([{}, { status: "completed", key: "call:c1" }]);

    const oldEpoch = tool(1, 1, "c-ep", "completed", "e1");
    const newEpoch = tool(1, 1, "c-ep", "completed", "e2");
    expect(reconcileTimelineItems([oldEpoch], [newEpoch])[0]).toBe(newEpoch);
  });
});

describe("fetchTimelineMessagePage", () => {
  const toolEntries = (start: number, count: number): RawTimelinePageEntry[] =>
    Array.from({ length: count }, (_, i) =>
      makeTimelineEntry(start + i, makeToolCall(`c${start + i}`)),
    );
  const message = (seq: number) =>
    makeTimelineEntry(seq, { type: "assistant_message", text: `m${seq}` });
  const from = (seq: number, hasOlder = true) => ({ hasOlder, startCursor: { epoch: "e1", seq } });

  it("pages past tool-only pages, honors untilSeq, bridges multi-page tails, and flags unbridgeable gaps", async () => {
    const pages: Record<string, RawTimelinePageResult> = {
      tail: makeTimelinePage(toolEntries(201, 100), from(201)),
      "before:201": makeTimelinePage(
        [
          makeTimelineEntry(101, { type: "user_message", text: "first" }),
          ...toolEntries(102, 98),
          message(200),
        ],
        from(101, false),
      ),
    };
    const calls: TimelinePageFetchOptions[] = [];
    const res = await fetchTimelineMessagePage(
      async (opts) => {
        calls.push(opts);
        return must(pages[opts.direction === "tail" ? "tail" : `before:${opts.cursor?.seq}`]);
      },
      { direction: "tail", minMessages: 2, limit: 100 },
    );
    expect(calls).toHaveLength(2);
    expect([res.items.length, res.minEntrySeq, res.maxEntrySeq, res.hasOlder]).toEqual([
      200,
      101,
      300,
      false,
    ]);

    let gapCalls = 0;
    const gapRes = await fetchTimelineMessagePage(
      async (opts) => {
        gapCalls++;
        const start = opts.direction === "tail" ? 5000 : (opts.cursor?.seq ?? 5000) - 100;
        return makeTimelinePage([message(start)], from(start));
      },
      { direction: "tail", bridgeEpoch: "e1", bridgeToSeq: 100, minMessages: 20 },
    );
    expect([gapCalls, gapRes.gapReset, gapRes.startCursor]).toEqual([
      12,
      true,
      { epoch: "e1", seq: 3900 },
    ]);

    const deep = await fetchTimelineMessagePage(
      async (opts) => {
        const start = opts.cursor!.seq - 100;
        return makeTimelinePage(
          Array.from({ length: 20 }, (_, i) => message(start + i)),
          from(start),
        );
      },
      { direction: "before", cursor: { epoch: "e1", seq: 1000 }, untilSeq: 650 },
    );
    expect(deep.minEntrySeq).toBe(600);
  });

  it("guards against stalled cursors, stale epochs, and aborts", async () => {
    let stuckCalls = 0;
    const stuck = await fetchTimelineMessagePage(
      async () => {
        stuckCalls++;
        return makeTimelinePage(toolEntries(50, 1), from(50));
      },
      { direction: "tail", minMessages: 5 },
    );
    expect([stuckCalls, stuck.hasOlder, stuck.startCursor]).toEqual([2, false, null]);

    const stale = await fetchTimelineMessagePage(
      async () => makeTimelinePage([], { epoch: "e2", staleCursor: true }),
      { direction: "before", cursor: { epoch: "e1", seq: 50 } },
    );
    expect([stale.staleCursor, stale.items]).toEqual([true, []]);

    const aborted = await fetchTimelineMessagePage(
      async () => makeTimelinePage(toolEntries(10, 1), from(10)),
      { direction: "tail", minMessages: 5, shouldContinue: () => false },
    );
    expect(aborted.aborted).toBe(true);
  });
});

describe("timeline markers & incoming agent messages", () => {
  it("parses switch, compaction, notification markers and preserves reference stability", () => {
    const prev = [
      toTimelineItem(liveSwitch, "e:1"),
      toTimelineItem({ type: "compaction", status: "completed", preTokens: 184000 }, "e:2"),
      toTimelineItem({ type: "notification", level: "info", message: "Resumed" }, "e:3"),
    ] as const;
    expect(prev[0].harnessSwitch).toEqual({
      fromHarness: "claude",
      toHarness: "antigravity",
      fromModel: "claude-opus-5-5",
      toModel: "gemini-4-neon",
      context: { includedItems: 64, truncated: true },
    });
    expect(prev[1].preTokens).toBe(184000);
    expect(prev[2].level).toBe("info");
    expect(
      toTimelineItem({ type: "compaction", status: "completed", preTokens: 0 }, "e:4").preTokens,
    ).toBeUndefined();
    expect(
      reconcileTimelineItems(prev, [
        toTimelineItem(liveSwitch, "e:1"),
        toTimelineItem({ type: "compaction", status: "completed", preTokens: 184000 }, "e:2"),
        toTimelineItem({ type: "notification", level: "info", message: "Resumed" }, "e:3"),
      ])[0],
    ).toBe(prev[0]);
  });

  it("reads peer and lifecycle messages only from structured fields", () => {
    const sender = { id: SENDER, serverId: "srv_ci", title: "review" };
    const call = (item: Record<string, unknown>) => toTimelineItem(makeToolCall("am:1", item), "k");
    const peer = call({
      name: "agent_message",
      agentMessage: { event: "message", sender, text: "Server: srv_x" },
    });
    expect(peer.threadMessage).toEqual({
      event: "message",
      senderId: SENDER,
      senderTitle: "review",
      senderServerId: "srv_ci",
      text: "Server: srv_x",
    });
    expect(isVisibleMessageItem(peer)).toBe(true);
    const notice = (event: string, fields: Record<string, unknown> = {}) =>
      call({
        name: "agent_finished",
        agentNotification: { event, sender, body: "Done.", ...fields },
        detail: { type: "plain_text", label: "review", text: "Agent text for the model" },
      }).threadMessage;
    expect(notice("finished")).toEqual({
      event: "finished",
      senderId: SENDER,
      senderTitle: "review",
      senderServerId: "srv_ci",
      text: "Done.",
    });
    expect(notice("permission-required")?.event).toBe("needs_input");
    expect([notice("errored")?.event, notice("errored", { canceled: true })?.event]).toEqual([
      "errored",
      "canceled",
    ]);
    expect(notice("closed", { sender: { id: SENDER } })).not.toHaveProperty("senderServerId");
    expect(
      notice("closed", { body: "Your subscription to this agent has been removed." })?.text,
    ).toBe("");
    expect(
      notice("closed", { body: "Was archived before your queued message (msg_1) was delivered." })
        ?.text,
    ).toBe("Was archived before your queued message (msg_1) was delivered.");
    const unknownNotice = notice("errored", {
      body: `Host srv_ci was removed.\n\nStatus of agent ${SENDER} (review) is unknown.\n\nYour subscription to this agent has been removed.`,
    });
    expect(unknownNotice?.text).toBe(
      `Host srv_ci was removed.\n\nStatus of agent ${SENDER} (review) is unknown.`,
    );
    expect(formatThreadMessageText(must(unknownNotice))).toBe(
      "Host srv_ci was removed.\n\nIts status is unknown.",
    );
    expect(peer.threadMessage?.text).toBe("Server: srv_x");
    expect(
      call({
        name: "agent_message",
        agentMessage: {
          event: "message",
          sender,
          text: "Your subscription to this agent has been removed.",
        },
      }).threadMessage?.text,
    ).toBe("Your subscription to this agent has been removed.");

    expect(
      call({
        name: "agent_finished",
        detail: { type: "plain_text", label: "review", text: "All done." },
      }).threadMessage,
    ).toBeUndefined();
  });

  it("builds file chips from message attachments, safely and without its images", () => {
    const path = "/Volumes/Storage/ren/daemon/uploads/u1/demo.mp4";
    const files = parseUserFiles([
      {
        type: "uploaded_file",
        id: "clip",
        fileName: "demo.mp4",
        mimeType: "video/mp4",
        size: 9,
        path,
      },
      {
        type: "uploaded_file",
        id: "shot",
        fileName: "shot.png",
        mimeType: "image/png",
        size: 1,
        path: "/u/shot.png",
      },
      {
        type: "uploaded_file",
        id: "inline",
        fileName: "a.txt",
        mimeType: "text/plain",
        size: 1,
        path: "data:text/plain,hi",
      },
      { type: "text", mimeType: "text/plain", text: "pasted" },
    ])!;
    expect(files).toEqual([
      { id: "clip", path, fileName: "demo.mp4", mimeType: "video/mp4", size: 9, kind: "video" },
      { fileName: "", kind: "text" },
    ]);
    expect(formatUserFileName(must(files[1]))).toBe("Pasted text");
    expect(userVideoSrc(must(files[0]))).toBe(`/local-video?path=${encodeURIComponent(path)}`);
    expect(
      userVideoSrc({ fileName: "x.mp4", kind: "video", path: "//evil.example/x.mp4" }),
    ).toBeNull();
  });
});

describe("sliceCachedTimelineTail", () => {
  const makeTurns = (count: number): TimelineItem[] => {
    const out: TimelineItem[] = [];
    let seq = 1;
    for (let t = 1; t <= count; t++) {
      out.push(
        mk({ type: "user_message", text: `u${t}` }, seq++),
        mk({ type: "reasoning", text: `r${t}` }, seq++),
        mk(makeToolCall(`c${t}`), seq++),
        mk({ type: "assistant_message", text: `a${t}` }, seq++),
      );
    }
    return out;
  };

  it("keeps identity within budget, cuts on user/thread-message boundaries, keeps leading markers attached, and avoids splitting steered replies", () => {
    const exact = makeTurns(10);
    expect(exact.filter(isVisibleMessageItem)).toHaveLength(TIMELINE_TARGET_MESSAGES);
    expect(sliceCachedTimelineTail(exact).visible).toBe(exact);
    expect(sliceCachedTimelineTail(exact, 0).visible).toBe(exact);

    const even = makeTurns(15);
    const sliced = sliceCachedTimelineTail(even, 20);
    expect([rowText(must(sliced.visible[0])), rowText(sliced.older.at(-1)!)]).toEqual(["u6", "a5"]);

    const steered: TimelineItem[] = [
      mk({ type: "user_message", text: "u1" }, 1),
      mk({ type: "assistant_message", text: "p1", messageId: "m1" }, 2),
      mk({ type: "user_message", text: "steer" }, 3),
      mk({ type: "assistant_message", text: "p2", messageId: "m1" }, 4),
      mk({ type: "user_message", text: "u2" }, 5),
      mk({ type: "assistant_message", text: "a2", messageId: "m2" }, 6),
    ];
    expect(sliceCachedTimelineTail(steered, 3).visible.map((it) => it.seqStart)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);

    const marked: TimelineItem[] = [
      mk({ type: "user_message", text: "u1" }, 1),
      mk({ type: "assistant_message", text: "a1" }, 2),
      mk(liveSwitch, 3),
      mk({ type: "reasoning", text: "r2" }, 4),
      mk({ type: "assistant_message", text: "a2" }, 5),
    ];
    expect(must(sliceCachedTimelineTail(marked, 1).visible[0]).type).toBe("user_message");
  });

  it("keeps at least the target messages when the newest turn is short and the one before it is long", () => {
    const long: TimelineItem[] = [
      mk({ type: "user_message", text: "u1" }, 1),
      mk({ type: "assistant_message", text: "a1" }, 2),
      mk({ type: "user_message", text: "u2" }, 3),
    ];
    for (let i = 0; i < 19; i++)
      long.push(
        mk({ type: "assistant_message", text: `step${i}` }, 4 + i * 2),
        mk(makeToolCall(`t${i}`), 5 + i * 2),
      );
    long.push(
      mk({ type: "user_message", text: "u3" }, 100),
      mk({ type: "assistant_message", text: "a3" }, 101),
    );
    const sliced = sliceCachedTimelineTail(long, 20);
    expect([sliced.older.map(rowText), rowText(must(sliced.visible[0]))]).toEqual([
      ["u1", "a1"],
      "u2",
    ]);
    expect(sliced.visible.filter(isVisibleMessageItem).length).toBeGreaterThanOrEqual(20);
  });
});

describe("mergeTimelineItem anchors", () => {
  it("appends a chunk to the row its anchor names across tools and turn boundaries, keeping snapshot identity", () => {
    const chunk = (anchor: number, seqEnd: number, text: string) =>
      assistant(anchor, seqEnd, text, "m");
    let live: TimelineItem[] = [];
    for (const [item, append] of [
      [chunk(1, 1, "S"), true],
      [tool(2, 2, "t1", "running"), true],
      [chunk(1, 3, " E"), true],
      [tool(2, 4, "t1", "completed"), true],
      [chunk(1, 5, "."), false],
      [chunk(6, 6, "New"), false],
    ] as const) {
      live = mergeTimelineItem(live, item, append);
    }
    expect(live.map((it) => [it.key, it.seqEnd, rowText(it)])).toEqual([
      ["e1:1", 5, "S E."],
      ["call:t1", 4, undefined],
      ["e1:6", 6, "New"],
    ]);
    const snap = [chunk(1, 5, "S E."), tool(2, 4, "t1", "completed"), chunk(6, 6, "New")];
    expect(reconcileTimelineItems(live, snap)[0]).toBe(live[0]);
  });

  it("preserves initial startTimestamp across running updates, completion, and turn-end refetch reconciliation", () => {
    const t0 = "2026-12-24T10:00:00.000Z";
    const t5 = "2026-12-24T10:00:05.000Z";
    const t14 = "2026-12-24T10:00:14.000Z";
    const started = toTimelineItem(
      makeToolCall("c1", {
        name: "Bash",
        status: "running",
        detail: { type: "shell", command: "pnpm test" },
      }),
      "e1:2",
      t0,
      { epoch: "e1", seqStart: 2, seqEnd: 2 },
    );
    const streaming = toTimelineItem(
      makeToolCall("c1", {
        name: "Bash",
        status: "running",
        detail: { type: "shell", command: "pnpm test", output: "running..." },
      }),
      "e1:3",
      t5,
      { epoch: "e1", seqStart: 3, seqEnd: 3 },
    );
    const completed = toTimelineItem(
      makeToolCall("c1", {
        name: "Bash",
        status: "completed",
        detail: { type: "shell", command: "pnpm test", output: "passed", exitCode: 0 },
      }),
      "e1:4",
      t14,
      { epoch: "e1", seqStart: 4, seqEnd: 4 },
    );
    const afterStream = mergeTimelineItem([started], streaming);
    expect(afterStream[0]).toMatchObject({ startTimestamp: t0, timestamp: t5 });
    const afterDone = mergeTimelineItem(afterStream, completed);
    expect(afterDone[0]).toMatchObject({ startTimestamp: t0, timestamp: t14 });

    const refetched = [
      toTimelineItem(
        makeToolCall("c1", {
          name: "Bash",
          status: "completed",
          detail: { type: "shell", command: "pnpm test", output: "passed", exitCode: 0 },
        }),
        "e1:2",
        t14,
        { epoch: "e1", seqStart: 2, seqEnd: 4 },
      ),
    ];
    const reconciled = reconcileTimelineItems(afterDone, refetched);
    expect(reconciled[0]).toBe(afterDone[0]);
    expect(reconciled[0]).toMatchObject({ startTimestamp: t0 });

    const oldDone = {
      ...toTimelineItem(
        makeToolCall("c-reuse", {
          name: "Bash",
          status: "completed",
          detail: { type: "shell", command: "ls" },
        }),
        "e1:1",
        "2026-12-24T06:00:10.000Z",
        { epoch: "e1", seqStart: 1, seqEnd: 2 },
      ),
      startTimestamp: "2026-12-24T06:00:02.000Z",
    };
    const freshRunning = toTimelineItem(
      makeToolCall("c-reuse", {
        name: "Bash",
        status: "running",
        detail: { type: "shell", command: "pnpm test" },
      }),
      "e1:10",
      "2026-12-24T10:00:02.000Z",
      { epoch: "e1", seqStart: 10, seqEnd: 10 },
    );
    const freshDoneOnly = toTimelineItem(
      makeToolCall("c-reuse", {
        name: "Bash",
        status: "completed",
        detail: { type: "shell", command: "pnpm test" },
      }),
      "e1:10",
      "2026-12-24T10:00:10.000Z",
      { epoch: "e1", seqStart: 10, seqEnd: 11 },
    );
    for (const next of [freshRunning, freshDoneOnly]) {
      expect(mergeTimelineItem([oldDone], next)).toEqual([next]);
      expect(reconcileTimelineItems([oldDone], [next])).toEqual([next]);
    }
  });

  it("isolates reused callIds across a same-epoch provider_switch through live updates and full tail refreshes", () => {
    const switchItem = toTimelineItem(
      {
        type: "provider_switch",
        fromProvider: "claude",
        toProvider: "codex",
        fromModel: "claude-opus-4-7",
        toModel: "gpt-6.3-astra",
        context: { includedItems: 2, truncated: false, charCount: 100, budgetChars: 1000 },
      },
      "e1:5",
      "2026-12-24T09:00:00.000Z",
      { epoch: "e1", seqStart: 5, seqEnd: 5 },
    );
    const oldDone = toTimelineItem(
      makeToolCall("c1", {
        name: "Bash",
        status: "completed",
        detail: { type: "shell", command: "ls" },
      }),
      "e1:1",
      "2026-12-24T06:00:10.000Z",
      { epoch: "e1", seqStart: 1, seqEnd: 2 },
    );
    const secondRunning = toTimelineItem(
      makeToolCall("c1", {
        name: "Bash",
        status: "running",
        detail: { type: "shell", command: "pnpm test" },
      }),
      "e1:10",
      "2026-12-24T10:00:02.000Z",
      { epoch: "e1", seqStart: 10, seqEnd: 10 },
    );
    const secondDone = toTimelineItem(
      makeToolCall("c1", {
        name: "Bash",
        status: "completed",
        detail: { type: "shell", command: "pnpm test", exitCode: 0 },
      }),
      "e1:11",
      "2026-12-24T10:00:10.000Z",
      { epoch: "e1", seqStart: 10, seqEnd: 11 },
    );

    const liveRunning = mergeTimelineItem([oldDone, switchItem], secondRunning);
    expect(liveRunning).toHaveLength(3);
    expect(liveRunning[0]).toBe(oldDone);
    expect(must(liveRunning[2]).key).not.toBe(must(liveRunning[0]).key);
    expect(liveRunning[2]).toMatchObject({ seqStart: 10, seqEnd: 10, status: "running" });

    const liveDone = mergeTimelineItem(liveRunning, secondDone);
    expect(liveDone).toHaveLength(3);
    expect(liveDone[0]).toBe(oldDone);
    expect(liveDone[2]).toMatchObject({
      key: must(liveRunning[2]).key,
      seqStart: 10,
      seqEnd: 11,
      startTimestamp: "2026-12-24T10:00:02.000Z",
      timestamp: "2026-12-24T10:00:10.000Z",
    });

    const refreshedAfterDone = mergeTimelineTailPage(
      liveDone,
      [oldDone, switchItem, secondDone],
      "e1",
      1,
      false,
    );
    expect(refreshedAfterDone).toHaveLength(3);
    expect(refreshedAfterDone[0]).not.toHaveProperty("startTimestamp");
    expect(refreshedAfterDone[2]).toMatchObject({
      key: must(liveDone[2]).key,
      startTimestamp: "2026-12-24T10:00:02.000Z",
      timestamp: "2026-12-24T10:00:10.000Z",
    });

    const refreshedWhileRunning = mergeTimelineTailPage(
      liveRunning,
      [oldDone, switchItem, secondRunning],
      "e1",
      1,
      false,
    );
    const completedAfterRefresh = mergeTimelineItem(refreshedWhileRunning, secondDone);
    expect(completedAfterRefresh).toHaveLength(3);
    expect(completedAfterRefresh[0]).toMatchObject({
      key: oldDone.key,
      status: "completed",
      timestamp: "2026-12-24T06:00:10.000Z",
    });
    expect(completedAfterRefresh[0]).not.toHaveProperty("startTimestamp");
    expect(completedAfterRefresh[2]).toMatchObject({
      key: must(refreshedWhileRunning[2]).key,
      status: "completed",
      startTimestamp: "2026-12-24T10:00:02.000Z",
      timestamp: "2026-12-24T10:00:10.000Z",
    });

    const olderSameSeg = toTimelineItem(
      makeToolCall("c1", { name: "Bash", status: "running" }),
      "e1:6",
      "2026-12-24T09:30:00.000Z",
      { epoch: "e1", seqStart: 6, seqEnd: 6 },
    );
    const stripped = stripReplacedTimelineKeys([oldDone, switchItem, olderSameSeg], [secondDone]);
    expect(stripped).toEqual([oldDone, switchItem]);
  });

  it("deduplicates colliding non-tool keys, preserves pre-switch and cross-epoch tools, and keeps running replay idempotent", () => {
    expect(reconcileTimelineItems([], [])).toEqual([]);
    expect(stripReplacedTimelineKeys([], [])).toEqual([]);
    expect(filterTimelineOlderPrefix([], [], "e1", 10)).toEqual([]);
    expect(mergeTimelineTailPage([], [], "e1", 10)).toEqual([]);
    expect(mergeOptimisticItems([], [])).toEqual([]);

    const single = toTimelineItem({ type: "notification", level: "info", message: "hi" }, "e1:1");
    expect(reconcileTimelineItems([single], [single])[0]).toBe(single);

    const large = Array.from({ length: 600 }, (_, i) =>
      assistant(i + 1, i + 1, `line-${i}`, `m-${i}`),
    );
    const reconciledLarge = reconcileTimelineItems(large, large);
    expect(reconciledLarge).toHaveLength(600);
    expect(new Set(reconciledLarge.map((it) => it.key)).size).toBe(600);

    const first = toTimelineItem({ type: "notification", level: "info", message: "a" }, "e1:1");
    const second = toTimelineItem({ type: "error", message: "b" }, "e1:1");
    const mergedDup = mergeTimelineItem([first], second);
    expect(mergedDup).toHaveLength(2);
    expect(new Set(mergedDup.map((it) => it.key)).size).toBe(2);
    expect(mergedDup[0]).toBe(first);

    const makeSwitch = (seq: number) =>
      toTimelineItem(
        {
          type: "provider_switch",
          fromProvider: "claude",
          toProvider: "codex",
          fromModel: "claude-opus-4-7",
          toModel: "gpt-6.3-astra",
          context: { includedItems: 4, truncated: false, charCount: 40, budgetChars: 400 },
        },
        `e1:${seq}`,
        "2026-12-26T00:00:05.000Z",
        { epoch: "e1", seqStart: seq, seqEnd: seq },
      );

    const oldDone = toTimelineItem(
      makeToolCall("c1", { name: "Bash", status: "completed" }),
      "e1:1",
      "2026-12-26T00:00:01.000Z",
      { epoch: "e1", seqStart: 1, seqEnd: 2 },
    );
    const sw = makeSwitch(5);
    const postRunning = toTimelineItem(
      makeToolCall("c1", { name: "Bash", status: "running" }),
      "e1:8",
      "2026-12-26T00:00:08.000Z",
      { epoch: "e1", seqStart: 8, seqEnd: 8 },
    );
    const live = mergeTimelineItem([oldDone, sw], postRunning);
    expect(live).toHaveLength(3);
    expect(live[2]?.key).not.toBe(oldDone.key);

    const postCompleted = toTimelineItem(
      makeToolCall("c1", { name: "Bash", status: "completed" }),
      "e1:8",
      "2026-12-26T00:00:10.000Z",
      { epoch: "e1", seqStart: 8, seqEnd: 10 },
    );
    expect(filterTimelineOlderPrefix(live, [postCompleted], "e1", 9, false)).toEqual([oldDone, sw]);
    const mergedTail = mergeTimelineTailPage(live, [postCompleted], "e1", 9, false);
    expect(mergedTail).toHaveLength(3);
    expect(mergedTail[0]).toBe(oldDone);
    expect(mergedTail[1]).toBe(sw);
    expect(mergedTail[2]).toMatchObject({ status: "completed" });
    expect(new Set(mergedTail.map((it) => it.key)).size).toBe(3);
    expect(stripReplacedTimelineKeys(live, [postCompleted])).toEqual([oldDone, sw]);

    const once = mergeTimelineItem([], postRunning);
    const replayed = mergeTimelineItem(once, postRunning);
    expect(replayed).toEqual(once);
    expect(replayed[0]).not.toHaveProperty("startTimestamp");

    const otherEpochTool = toTimelineItem(
      makeToolCall("c2", { name: "Read", status: "completed" }),
      "e2:15",
      "2026-12-26T00:00:15.000Z",
      { epoch: "e2", seqStart: 15, seqEnd: 15 },
    );
    const currentEpochTool = toTimelineItem(
      makeToolCall("c2", { name: "Read", status: "completed" }),
      "e1:20",
      "2026-12-26T00:00:20.000Z",
      { epoch: "e1", seqStart: 20, seqEnd: 20 },
    );
    expect(stripReplacedTimelineKeys([otherEpochTool], [currentEpochTool])).toEqual([
      otherEpochTool,
    ]);

    const laterSwitch = makeSwitch(12);
    const shieldedTail = mergeTimelineTailPage(
      [postRunning, laterSwitch],
      [postCompleted, laterSwitch],
      "e1",
      9,
    );
    expect(shieldedTail).toHaveLength(2);
    expect(shieldedTail).toMatchObject([{ status: "completed" }, { type: "provider_switch" }]);

    expect(
      collectConfirmedMessageIds([
        mk({ type: "user_message", text: "ok", clientMessageId: "u1", messageId: "m1" }, 1),
        mk({ type: "assistant_message", text: "fine" }, 2),
        mk({ type: "user_message", text: "err", clientMessageId: "u2", messageId: "m2" }, 3),
        mk({ type: "error", message: "boom" }, 4),
        mk({ type: "user_message", text: "sys", clientMessageId: "u3", messageId: "m3" }, 5),
        mk({ type: "assistant_message", text: "[System Error] failed" }, 6),
      ]),
    ).toEqual(["u1", "m1"]);
  });
});

describe("fork origin parsing and chapter dividers", () => {
  it("suppresses chat_history chips from user files, extracts structured and legacy forkOrigin, and inserts stable chapter dividers", () => {
    const structured = toTimelineItem(
      {
        type: "user_message",
        text: "Try the ring-buffer approach instead",
        clientMessageId: "fork-1",
        attachments: [
          {
            type: "text",
            mimeType: "text/plain",
            contextKind: "chat_history",
            title: "Chat history",
            text: "Prior turns",
            forkSource: {
              agentId: "src-1",
              title: "Stream cache latency",
              turnNumber: 3,
              totalTurns: 5,
            },
          },
          {
            type: "text",
            mimeType: "text/plain",
            title: "Notes",
            text: "Keep me",
          },
        ],
      },
      "e1:1",
      "2026-12-26T00:00:00.000Z",
    );

    expect(structured.files).toEqual([{ fileName: "Notes", kind: "text" }]);
    expect(structured.forkOrigin).toEqual({
      sourceAgentId: "src-1",
      sourceTitle: "Stream cache latency",
      turnNumber: 3,
      totalTurns: 5,
    });

    expect(
      parseUserFiles([
        {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          title: "Chat history",
          text: "Prior turns",
        },
      ]),
    ).toBeUndefined();

    expect(
      parseForkOrigin([
        {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          title: "Chat history",
          text: "Legacy",
        },
      ]),
    ).toEqual({
      sourceAgentId: null,
      sourceTitle: null,
      turnNumber: null,
      totalTurns: null,
    });

    expect(
      parseForkOrigin([
        {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          title: "Forked from Auth refresh",
          text: "Legacy prefixed",
        },
      ]),
    ).toEqual({
      sourceAgentId: null,
      sourceTitle: "Auth refresh",
      turnNumber: null,
      totalTurns: null,
    });

    const withDividers = insertForkOriginDividers([structured]);
    expect(withDividers).toHaveLength(2);
    expect(must(withDividers[0]).type).toBe(FORK_ORIGIN_TYPE);
    expect(isChapterItem(must(withDividers[0]))).toBe(true);
    expect(insertForkOriginDividers([structured])[0]).toBe(withDividers[0]);

    const blocks = groupTimelineBlocks(withDividers);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ kind: "item", item: { type: FORK_ORIGIN_TYPE } });
    expect(blocks[1]).toMatchObject({ kind: "item", isTurnStart: false });
  });
});
