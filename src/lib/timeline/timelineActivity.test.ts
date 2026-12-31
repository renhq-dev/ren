import { flush as flushSync, createRenderEffect, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenAgent } from "@ren/client";
import type { WaitingActivity } from "./waitingActivity";
import { toTimelineItem, type TimelineItem } from "./timeline";
import type { TimelineTurnFloor } from "./turns";
import type { WorkingStatus } from "./turnStatus";
import { makeToolCall } from "../../test/builders";
import { REPLY_HANDOFF_MS, REPLY_SETTLE_MS } from "./statusRow";
import { createTimelineActivity, nextStartupOrigin, resolveTurnStartMs } from "./timelineActivity";

const userAt = (key: string, timestamp: string) =>
  toTimelineItem({ type: "user_message", text: "hi" }, key, timestamp);
const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  vi.useRealTimers();
});

function mount() {
  const [activeView, setActiveView] = createSignal(true);
  const [renderedId, setRenderedId] = createSignal<string | null>("a");
  const [clockResets, setClockResets] = createSignal(0);
  const [threadStatus, setThreadStatus] = createSignal<RenAgent["status"] | null>(null);
  const [turnStartedAt, setTurnStartedAt] = createSignal<string | null>(null);
  const [creatingStatus, setCreatingStatus] = createSignal<WorkingStatus | null>(null);
  const [creating, setCreating] = createSignal(false);
  const [promptStatus, setPromptStatus] = createSignal<string | null>(null);
  const [waiting, setWaiting] = createSignal<WaitingActivity | null>(null);
  const [streamBusy, setStreamBusy] = createSignal(false);
  const [streamingKey, setStreamingKey] = createSignal<string | null>(null);
  const [liveStart, setLiveStart] = createSignal<number | null>(null);
  const [turnFloor, setTurnFloor] = createSignal<TimelineTurnFloor | null>(null);
  const [turnCompletions, setTurnCompletions] = createSignal(0);
  const [items, setItems] = createSignal<readonly TimelineItem[]>([]);
  let activity!: ReturnType<typeof createTimelineActivity>;
  const shown: boolean[] = [];
  createRoot((dispose) => {
    disposers.push(dispose);
    activity = createTimelineActivity({
      isActiveView: activeView,
      renderedThreadId: renderedId,
      clockResets,
      creating,
      creatingError: () => null,
      creatingStatus,
      threadStatus,
      turnStartedAt,
      promptStatus,
      waitingActivity: waiting,
      streamBusy,
      streamingItemKey: streamingKey,
      liveTurnStartMs: liveStart,
      turnFloor,
      turnCompletions,
      isStarting: () => false,
      displayedItems: items,
      columnVisible: () => true,
    });
    createRenderEffect(activity.showWorking, (value) => {
      shown.push(value);
    });
  });
  return {
    activity,
    shown,
    setActiveView,
    setRenderedId,
    setClockResets,
    setThreadStatus,
    setTurnStartedAt,
    setCreatingStatus,
    setCreating,
    setPromptStatus,
    setWaiting,
    setStreamBusy,
    setStreamingKey,
    setLiveStart,
    setTurnFloor,
    setTurnCompletions,
    setItems,
  };
}

describe("startup timer origin", () => {
  it("captures Send time until first turn settles or hits a new turn boundary", () => {
    const at = (ms: number, ran = false, turn: number | null = null, turnEnd = 0) => ({
      ms,
      ran,
      turn,
      turnEnd,
    });
    expect(
      nextStartupOrigin(null, {
        creating: true,
        status: null,
        sendMs: 1_000,
        nowMs: 1_050,
        turnMs: null,
      }),
    ).toEqual(at(1_000));
    expect(
      nextStartupOrigin(at(1_000), {
        creating: false,
        status: "running",
        sendMs: null,
        nowMs: 3_000,
        turnMs: 2_000,
      }),
    ).toEqual(at(1_000, true, 2_000));
    expect(
      nextStartupOrigin(at(1_000, true, 2_000), {
        creating: false,
        status: "running",
        sendMs: null,
        nowMs: 3_000,
        turnMs: 66_000,
      }),
    ).toBeNull();
    expect(
      nextStartupOrigin(at(1_000, true), {
        creating: false,
        status: "idle",
        sendMs: null,
        nowMs: 9_000,
        turnMs: null,
      }),
    ).toBeNull();
    expect(
      resolveTurnStartMs({
        startupOriginMs: 1_000,
        serverStartedAt: new Date(2_400).toISOString(),
        liveTs: 2_500,
      }),
    ).toBe(1_000);
    expect(
      resolveTurnStartMs({
        startupOriginMs: null,
        serverStartedAt: new Date(2_400).toISOString(),
        liveTs: null,
      }),
    ).toBe(2_400);
    expect(
      resolveTurnStartMs({
        startupOriginMs: null,
        serverStartedAt: null,
        liveTs: null,
      }),
    ).toBeNull();
  });
});

describe("createTimelineActivity", () => {
  it("holds working, streaming, turn start, and prompt status while switching threads", () => {
    const t = mount();
    t.setStreamBusy(true);
    flushSync();
    t.setStreamingKey("k1");
    flushSync();
    t.setTurnStartedAt("2026-12-16T10:00:00.000Z");
    flushSync();
    t.setPromptStatus("Waiting for your answer…");
    flushSync();
    t.setActiveView(false);
    flushSync();
    t.setStreamBusy(false);
    flushSync();
    t.setStreamingKey(null);
    flushSync();
    t.setTurnStartedAt(null);
    flushSync();
    t.setPromptStatus(null);
    flushSync();
    expect([t.activity.working(), t.activity.streamingKey(), t.activity.promptStatus()]).toEqual([
      true,
      "k1",
      "Waiting for your answer…",
    ]);
    t.setActiveView(true);
    flushSync();
    expect([t.activity.working(), t.activity.streamingKey(), t.activity.promptStatus()]).toEqual([
      false,
      null,
      null,
    ]);
  });

  it("tracks one Send clock into thinking, resets on queued follow-up, and ignores stale server timestamp", () => {
    const t = mount();
    const sendTs = "2026-12-19T05:40:00.000Z";
    const turn2Live = Date.parse("2026-12-19T05:40:05.000Z");
    t.setItems([userAt("u1", sendTs)]);
    flushSync();
    t.setCreating(true);
    flushSync();
    t.setCreatingStatus({ kind: "creating_worktree" });
    flushSync();
    t.setCreating(false);
    flushSync();
    t.setCreatingStatus(null);
    flushSync();
    t.setThreadStatus("running");
    flushSync();
    t.setTurnStartedAt("2026-12-19T05:40:01.000Z");
    flushSync();
    expect([t.activity.statusStartMs(), t.activity.statusLabel()]).toEqual([
      Date.parse(sendTs),
      "Starting…",
    ]);

    t.setTurnCompletions(1);
    t.setLiveStart(turn2Live);

    flushSync();
    expect(t.activity.statusStartMs()).toBe(turn2Live);
    t.setTurnStartedAt("2026-12-19T05:40:05.200Z");
    flushSync();
    expect(t.activity.statusStartMs()).toBe(Date.parse("2026-12-19T05:40:05.200Z"));
  });

  it("omits turn clock when no valid turn start exists and prefers live turn start over lagging server timestamp", () => {
    const t = mount();
    t.setItems([
      userAt("u1", "2026-12-16T06:00:00.000Z"),
      toTimelineItem(
        makeToolCall("am1", {
          name: "agent_message",
          agentMessage: { event: "finished", sender: { id: "s1", title: "worker" }, text: "Done" },
        }),
        "am1",
        "2026-12-16T10:00:00.000Z",
      ),
    ]);
    flushSync();
    t.setStreamBusy(true);
    flushSync();
    expect(t.activity.turnStartMs()).toBeNull();
    expect(t.activity.statusStartMs()).toBeNull();
    const live = Date.parse("2026-12-16T11:00:30.000Z");
    t.setLiveStart(live);
    flushSync();
    t.setTurnStartedAt("2026-12-16T11:00:00.000Z");
    flushSync();
    expect(t.activity.turnStartMs()).toBe(live);
  });

  it("keeps bottom turn row visible above tools as Working…, combines waiting subagent + running command, and swaps prompt status immediately", () => {
    const t = mount();
    const cmdStart = "2026-12-16T10:01:00.000Z";
    const runningCmd = toTimelineItem(
      makeToolCall("cmd1", {
        name: "Bash",
        status: "running",
        detail: {
          type: "shell",
          command: "cd /w && timeout -k 5s 1500 pnpm run test:daemon --all",
        },
      }),
      "cmd1",
      cmdStart,
    );
    const interim = toTimelineItem(
      { type: "assistant_message", text: "Running both in parallel now." },
      "a1",
    );
    t.setItems([userAt("u1", "2026-12-16T10:00:00.000Z"), runningCmd]);
    flushSync();
    t.setThreadStatus("running");
    flushSync();
    expect([t.activity.showWorking(), t.activity.rowLabel()]).toEqual([true, "Working…"]);

    t.setItems([userAt("u1", "2026-12-16T10:00:00.000Z"), runningCmd, interim]);
    flushSync();
    t.setWaiting({
      label: "Waiting on v0224 review…",
      parts: ["v0224 review"],
      startedAtMs: Date.parse("2026-12-16T10:01:30.000Z"),
      targets: { threadIds: ["c1"], harnessSubagentIds: [], bgItemIds: [] },
      target: { kind: "thread" as const, threadId: "c1", name: "v0224 review" },
    });
    flushSync();
    expect(t.activity.rowLabel()).toBe("Waiting on v0224 review and 1 command…");
    expect(t.activity.tailWaiting()?.target).toEqual({ kind: "menu" });
    expect(t.activity.tailWaiting()?.targets.commands).toEqual([
      {
        key: runningCmd.key,
        command: "pnpm run test:daemon --all",
        rawCommand: "cd /w && timeout -k 5s 1500 pnpm run test:daemon --all",
        startedAtMs: Date.parse(cmdStart),
      },
    ]);

    t.setPromptStatus("Waiting for approval…");
    flushSync();
    expect([t.activity.rowLabel(), t.activity.tailWaiting()]).toEqual([
      "Waiting for approval…",
      null,
    ]);
    t.setThreadStatus("idle");
    flushSync();
    t.setWaiting({
      label: "Waiting on 2 subagents…",
      parts: ["2 subagents"],
      startedAtMs: 5,
      targets: { threadIds: ["c1", "c2"], harnessSubagentIds: [], bgItemIds: [] },
      target: { kind: "menu" as const },
    });
    flushSync();
    expect([
      t.activity.showWorking(),
      t.activity.rowLabel(),
      t.activity.statusStartMs(),
      t.activity.promptStatus(),
    ]).toEqual([true, "Waiting on 2 subagents…", 5, null]);
  });

  it("keeps only the current turn's latest checklist through tools, reasoning and streaming replies", () => {
    vi.useFakeTimers();
    const t = mount();
    const tasks = [
      { text: "Read", completed: true },
      { text: "Test", completed: false },
    ];
    const todo = toTimelineItem({ type: "todo", items: tasks }, "t", undefined, {
      epoch: "e",
      seqStart: 2,
    });
    const clear = toTimelineItem({ type: "todo", items: [] }, "c");
    const reply = toTimelineItem({ type: "assistant_message", text: "Progress" }, "a");
    const next = userAt("u2", "2026-12-16T10:00:00.000Z");
    t.setThreadStatus("running");
    flushSync();
    t.setItems([todo, toTimelineItem(makeToolCall("cmd", { status: "running" }), "cmd")]);
    flushSync();
    expect(t.activity.todos()).toEqual(tasks);
    t.setItems([todo, toTimelineItem({ type: "reasoning", text: "**Testing**" }, "r")]);
    flushSync();
    expect(t.activity.todos()).toEqual(tasks);
    t.setItems([todo, reply]);
    flushSync();
    t.setStreamingKey("a");
    flushSync();
    vi.advanceTimersByTime(REPLY_HANDOFF_MS);
    flushSync();
    expect(t.activity.showWorking()).toBe(true);
    expect(t.activity.todos()).toEqual(tasks);
    t.setItems([todo, reply, clear]);
    flushSync();
    expect(t.activity.todos()).toBeNull();
    t.setItems([todo, next]);
    flushSync();
    expect(t.activity.todos()).toBeNull();
    t.setItems([todo]);
    flushSync();
    t.setTurnFloor({ epoch: "e", seq: 2 });
    flushSync();
    expect(t.activity.todos()).toBeNull();
    t.setTurnFloor(null);
    flushSync();
    expect(t.activity.todos()).toEqual(tasks);
    t.setThreadStatus("idle");
    flushSync();
    expect(t.activity.todos()).toBeNull();
  });

  it("hands status row to streaming prose after REPLY_HANDOFF_MS, cancels on thread switch, and restores for compaction/prompts/tools/todos", () => {
    vi.useFakeTimers();
    const t = mount();
    const user = userAt("u1", "2026-12-16T10:00:00.000Z");
    const prose = toTimelineItem({ type: "assistant_message", text: "Streaming reply" }, "a1");
    t.setItems([user]);
    flushSync();
    t.setThreadStatus("running");
    flushSync();
    t.shown.length = 0;

    t.setItems([user, prose]);
    t.setStreamingKey("a1");

    flushSync();
    expect(t.activity.showWorking()).toBe(true);
    vi.advanceTimersByTime(REPLY_HANDOFF_MS);
    flushSync();
    expect(t.shown.filter((v, i) => i === 0 || v !== t.shown[i - 1])).toEqual([true, false]);

    const todo = toTimelineItem(
      {
        type: "todo",
        items: [
          {
            id: "1",
            text: "Check",
            completed: false,
            status: "in_progress",
            activeForm: "Checking tests",
          },
        ],
      },
      "todo1",
    );
    t.setItems([user, prose, todo]);
    flushSync();
    expect([t.activity.showWorking(), t.activity.rowLabel()]).toEqual([true, "Checking tests…"]);
    t.setItems([user, prose, toTimelineItem({ type: "compaction", status: "loading" }, "comp1")]);
    flushSync();
    expect(t.activity.showWorking()).toBe(true);

    t.setRenderedId("b");
    t.setItems([user, toTimelineItem({ type: "assistant_message", text: "Other" }, "b1")]);
    t.setStreamingKey("b1");

    flushSync();
    vi.advanceTimersByTime(REPLY_HANDOFF_MS * 2);
    flushSync();
    expect(t.activity.showWorking()).toBe(false);
  });

  it("brings the working row back once a reply stops growing while the turn waits, naming real waiting work", () => {
    vi.useFakeTimers();
    const t = mount();
    const user = userAt("u1", "2026-12-21T10:00:00.000Z");
    const reply = (text: string) => toTimelineItem({ type: "assistant_message", text }, "a1");
    const subagent = {
      label: "Waiting on Scroll Regression Investigation…",
      parts: ["Scroll Regression Investigation"],
      startedAtMs: null,
      targets: { threadIds: [], harnessSubagentIds: ["s1"], bgItemIds: [] },
      target: {
        kind: "harness" as const,
        subagentId: "s1",
        name: "Scroll Regression Investigation",
      },
    };
    t.setThreadStatus("running");
    flushSync();

    t.setItems([user, reply("Investigating")]);
    t.setStreamingKey("a1");

    flushSync();
    vi.advanceTimersByTime(REPLY_SETTLE_MS - 1);
    flushSync();
    t.setItems([user, reply("Investigating what landed")]);
    flushSync();
    vi.advanceTimersByTime(REPLY_SETTLE_MS - 1);
    flushSync();
    expect([t.activity.showWorking(), t.activity.tailWaiting()]).toEqual([false, null]);
    vi.advanceTimersByTime(1);
    flushSync();
    expect([t.activity.showWorking(), t.activity.rowLabel(), t.activity.tailWaiting()]).toEqual([
      true,
      "Thinking…",
      null,
    ]);

    t.setWaiting(subagent);
    flushSync();
    expect([t.activity.showWorking(), t.activity.rowLabel(), t.activity.tailWaiting()]).toEqual([
      true,
      subagent.label,
      subagent,
    ]);
    t.setPromptStatus("Waiting for approval…");
    flushSync();
    expect([t.activity.rowLabel(), t.activity.tailWaiting()]).toEqual([
      "Waiting for approval…",
      null,
    ]);
    t.setPromptStatus(null);
    flushSync();

    t.setItems([user, reply("Investigating what landed around scrolling")]);
    flushSync();
    expect([t.activity.showWorking(), t.activity.tailWaiting()]).toEqual([false, null]);

    t.setStreamingKey(null);
    t.setItems([user, reply("Reopened while the turn waits")]);

    flushSync();
    expect([t.activity.showWorking(), t.activity.rowLabel()]).toEqual([true, subagent.label]);
    t.setThreadStatus("idle");
    flushSync();
    expect(t.activity.tailWaiting()).toBe(subagent);
  });

  it("excludes canceled prior-turn commands via turnFloor and server turnStartedAt while preserving steered commands", () => {
    const t = mount();
    const seqTool = (callId: string, command: string, seq: number, ts: string) =>
      toTimelineItem(
        makeToolCall(callId, {
          name: "Bash",
          status: "running",
          detail: { type: "shell", command },
        }),
        `e1:${seq}`,
        ts,
        { epoch: "e1", seqStart: seq, seqEnd: seq },
      );
    const seqMsg = (
      type: "user_message" | "assistant_message",
      text: string,
      seq: number,
      ts: string,
    ) =>
      toTimelineItem({ type, text }, `e1:${seq}`, ts, { epoch: "e1", seqStart: seq, seqEnd: seq });

    const history = [
      seqMsg("user_message", "run 30", 1, "2026-12-24T10:00:00.000Z"),
      seqTool("old", "sleep 30", 2, "2026-12-24T10:00:01.000Z"),
      seqMsg("user_message", "hi", 3, "2026-12-24T10:01:00.000Z"),
      seqMsg("assistant_message", "hello", 4, "2026-12-24T10:01:05.000Z"),
      seqMsg("user_message", "run 2", 5, "2026-12-24T10:02:00.000Z"),
      seqTool("cur", "sleep 2", 6, "2026-12-24T10:02:01.000Z"),
      seqMsg("user_message", "steer", 7, "2026-12-24T10:02:02.000Z"),
    ];
    t.setItems(history);
    flushSync();
    t.setThreadStatus("running");
    flushSync();
    t.setWaiting({
      label: "Waiting on qa…",
      parts: ["qa"],
      startedAtMs: Date.parse("2026-12-24T10:02:00.000Z"),
      targets: { threadIds: ["c1"], harnessSubagentIds: [], bgItemIds: [] },
      target: { kind: "thread", threadId: "c1", name: "qa" },
    });
    flushSync();
    t.setTurnFloor({ epoch: "e1", seq: 4 });
    flushSync();
    expect(t.activity.tailWaiting()?.targets.commands?.map((c) => c.command)).toEqual(["sleep 2"]);

    t.setTurnFloor({ epoch: "e1", seq: 1 });
    flushSync();
    t.setTurnStartedAt("2026-12-24T10:02:00.000Z");
    flushSync();
    expect(t.activity.tailWaiting()?.targets.commands?.map((c) => c.command)).toEqual(["sleep 2"]);

    t.setTurnFloor(null);
    flushSync();
    expect(t.activity.tailWaiting()?.targets.commands?.map((c) => c.command)).toEqual(["sleep 2"]);
  });

  it("resets startup origin and stale server timestamp synchronously on same-batch thread switch + turn completion and skips redundant turnBoundary scans", () => {
    vi.useFakeTimers();
    const t = mount();
    const seenStarts: Array<number | null> = [];
    let itemReads = 0;
    const [itemsSignal, setItemsSignal] = createSignal<readonly TimelineItem[]>([]);
    const [renderedId, setRenderedId] = createSignal<string | null>("a");
    const [clockResets, setClockResets] = createSignal(0);
    const [threadStatus, setThreadStatus] = createSignal<RenAgent["status"] | null>(null);
    const [turnStartedAt, setTurnStartedAt] = createSignal<string | null>(null);
    const [creating, setCreating] = createSignal(false);
    const [liveStart, setLiveStart] = createSignal<number | null>(null);
    const [turnFloor, setTurnFloor] = createSignal<TimelineTurnFloor | null>(null);
    const [turnCompletions, setTurnCompletions] = createSignal(0);
    let activity!: ReturnType<typeof createTimelineActivity>;

    createRoot((dispose) => {
      disposers.push(dispose);
      activity = createTimelineActivity({
        isActiveView: () => true,
        renderedThreadId: renderedId,
        clockResets,
        creating,
        creatingError: () => null,
        creatingStatus: () => null,
        threadStatus,
        turnStartedAt,
        promptStatus: () => null,
        waitingActivity: () => null,
        streamBusy: () => false,
        streamingItemKey: () => null,
        liveTurnStartMs: liveStart,
        turnFloor,
        turnCompletions,
        isStarting: () => false,
        displayedItems: () => {
          itemReads++;
          return itemsSignal();
        },
        columnVisible: () => true,
      });
      createRenderEffect(activity.turnStartMs, (value) => {
        seenStarts.push(value);
      });
      createRenderEffect(activity.rowLabel, () => {});
    });

    const sendTs = "2026-12-24T10:00:00.000Z";
    const serverTs = "2026-12-24T10:00:01.000Z";
    setItemsSignal([userAt("u1", sendTs)]);
    flushSync();
    setCreating(true);
    flushSync();
    setCreating(false);
    flushSync();
    setThreadStatus("running");
    flushSync();
    setTurnStartedAt(serverTs);
    flushSync();
    expect(activity.turnStartMs()).toBe(Date.parse(sendTs));

    seenStarts.length = 0;
    const turn2Live = Date.parse("2026-12-24T10:00:05.000Z");

    setTurnCompletions(1);
    setLiveStart(turn2Live);

    flushSync();
    expect(seenStarts).toEqual([turn2Live]);

    seenStarts.length = 0;

    setRenderedId("b");
    setTurnCompletions(2);
    setLiveStart(null);
    setTurnStartedAt(serverTs);

    flushSync();
    expect(seenStarts).toEqual([Date.parse(serverTs)]);

    setTurnStartedAt(null);
    flushSync();
    const readsBefore = itemReads;
    setTurnStartedAt("not-a-date");
    flushSync();
    setClockResets(1);
    flushSync();
    setTurnCompletions(3);
    flushSync();
    expect(itemReads).toBe(readsBefore);
    setTurnFloor({ epoch: "e1", seq: 2 });
    flushSync();
    expect(itemReads).toBeGreaterThan(readsBefore);

    const user = userAt("u1", "2026-12-24T10:00:00.000Z");
    const prose = toTimelineItem({ type: "assistant_message", text: "Hi" }, "a1");
    t.setItems([user]);
    flushSync();
    t.setThreadStatus("running");
    flushSync();

    t.setItems([user, prose]);
    t.setStreamingKey("a1");

    flushSync();
    expect(t.activity.replyHandoff()).toBe(true);
    vi.advanceTimersByTime(REPLY_HANDOFF_MS);
    flushSync();
    expect(t.activity.replyHandoff()).toBe(false);
    t.setStreamingKey(null);
    flushSync();
    t.setStreamingKey("a1");
    flushSync();
    expect(t.activity.replyHandoff()).toBe(false);
  });
});
