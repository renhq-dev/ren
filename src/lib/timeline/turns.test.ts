import { turnDiffs } from "./stepsSummary";
import { describe, expect, it } from "vitest";
import { toTimelineItem, type TimelineItem } from "./timeline";
import { makeToolCall } from "../../test/builders";
import { formatDuration, formatElapsedSeconds, formatRelativeTime } from "../timeFormat";
import {
  createEmptyStatusSlotHold,
  createTurnFooterHold,
  groupTimelineBlocks,
  holdsTurnFooter,
  isChapterItem,
  isNoticeItem,
  lastReplyKey,
  readToolImage,
  reconcileTimelineBlocks,
  resolveWorkingSlotState,
  stepsKeyAfter,
} from "./turns";
import { catalog as pseudoCatalog } from "virtual:ren-i18n/en-XA";
import { createTranslator } from "../i18n/messages.ts";
import {
  formatThreadMessageVerb,
  resolveModelLabel,
  shouldToggleThreadMessageButton,
  shouldToggleThreadMessageCard,
  threadMessagePreview,
  threadSenderName,
  THREAD_MESSAGE_INTERACTIVE_SELECTOR,
  type CardClickEventLike,
  type CardClickTarget,
  type CardSelectionLike,
} from "./turnCards";
import {
  computeStepRevealDelta,
  deriveWorkingStatus,
  formatStepsGroupHeader,
  formatWorkingStatus,
  isStepsGroupOpen,
  streamingAssistantProse,
  runningTurnCommands,
  sameStepsGroupHeader,
  stepImagesByCall,
  stepsGroupSummary,
  trailingAssistantProse,
  type StepsGroupHeader,
} from "./turnStatus";
import { must } from "../../test/assert";

const user = (key = "1", text = "hi", ts?: string) =>
  toTimelineItem({ type: "user_message", text, messageId: `u${key}` }, key, ts);
const reply = (key = "2", text = "done", ts?: string) =>
  toTimelineItem({ type: "assistant_message", text, messageId: `a${key}` }, key, ts);
const tool = (
  key = "3",
  status = "completed",
  detail?: Record<string, unknown>,
  name = "read_file",
) => toTimelineItem(makeToolCall(`c${key}`, { name, status, ...(detail && { detail }) }), key);

describe("timeline turn grouping & footer holds", () => {
  it("targets the last rendered assistant message only within the latest turn", () => {
    const items = [user(), reply(), tool(), reply("4"), reply("5", " ")];
    expect(lastReplyKey(groupTimelineBlocks(items))).toBe("4");
    expect(lastReplyKey(groupTimelineBlocks([...items, user("6"), tool("7")]))).toBeNull();
  });

  it("groups steps, skips unrendered markers without splitting steps, and anchors keys cleanly", () => {
    const blocks = groupTimelineBlocks([
      user("1"),
      tool("2"),
      toTimelineItem({ type: "todo", items: [] }, "3"),
      toTimelineItem({ type: "reasoning", text: "hmm" }, "4"),
      reply("5"),
      toTimelineItem({ type: "compaction", status: "loading" }, "6"),
      toTimelineItem({ type: "notification", level: "info", message: "  " }, "7"),
    ]);
    expect(
      blocks.map((b) => (b.kind === "steps" ? `steps:${b.items.length}` : b.item.type)),
    ).toEqual(["user_message", "steps:2", "assistant_message"]);
    expect(must(blocks[1]).key).toBe("steps-after:1");
    expect(blocks[2]).toMatchObject({ isTurnEnd: true });
    expect(stepsKeyAfter(undefined)).toBe("steps-after:start");
  });

  it("keeps chapters/notices between turns, preserves earlier reply isTurnEnd, and preserves block refs on reconcile", () => {
    const items = [
      user("1", "hi", "2026-01-01T00:00:00Z"),
      reply("2", "done", "2026-01-01T00:00:05Z"),
      toTimelineItem({ type: "notification", level: "warning", message: "Rate limited" }, "3"),
      toTimelineItem(
        {
          type: "provider_switch",
          fromProvider: "claude",
          toProvider: "codex",
          context: { includedItems: 1, truncated: false, charCount: 1, budgetChars: 1 },
        },
        "4",
      ),
      user("5", "next"),
      toTimelineItem({ type: "compaction", status: "completed", preTokens: 90000 }, "6"),
      tool("7"),
    ];
    const first = groupTimelineBlocks(items);
    expect(first[1]).toMatchObject({ isTurnEnd: true, turnDurationMs: 5000 });
    expect(first.at(-1)?.key).toBe("steps-after:6");
    const next = reconcileTimelineBlocks(first, groupTimelineBlocks([...items, reply("8")]));
    first.forEach((b, i) => expect(next[i]).toBe(b));
    expect(isChapterItem(must(items[3]))).toBe(true);
    expect(isChapterItem(toTimelineItem({ type: "compaction", status: "loading" }, "x"))).toBe(
      false,
    );
    expect(isNoticeItem(must(items[2]))).toBe(true);
    expect(isNoticeItem(toTimelineItem({ type: "error", message: "Hi" }, "y"))).toBe(false);
  });

  it("tracks createTurnFooterHold across streaming, tools, markers, scope changes, and overlapped tool endings", () => {
    const blocks = groupTimelineBlocks([user("1"), reply("2"), user("3"), reply("4")]);
    const block3 = must(blocks[3]);
    const liveKey = block3.kind === "item" ? block3.item.key : null;
    expect(holdsTurnFooter(blocks, 3, { working: true, streaming: false })).toBe(true);
    expect(holdsTurnFooter(blocks, 0, { working: true, streaming: false })).toBe(false);
    expect(holdsTurnFooter(blocks, 3, { working: false, streaming: false })).toBe(false);

    const hold = createTurnFooterHold();
    expect(hold(blocks, { working: true, streamingKey: liveKey, scope: "a" })).toEqual({
      held: must(blocks[3]).key,
      reserved: null,
    });
    expect(hold(blocks, { working: false, streamingKey: null, scope: "a" })).toEqual({
      held: null,
      reserved: null,
    });
    expect(hold(blocks, { working: true, streamingKey: null, scope: "a" })).toEqual({
      held: null,
      reserved: null,
    });
    expect(hold(blocks, { working: true, streamingKey: null, scope: "b" }).held).toBe(
      must(blocks[3]).key,
    );

    const marked = groupTimelineBlocks([
      user("1"),
      reply("2"),
      toTimelineItem({ type: "notification", level: "warning", message: "Wait" }, "3"),
    ]);
    const mHold = createTurnFooterHold();
    expect(mHold(marked, { working: true, streamingKey: null })).toEqual({
      held: must(marked[1]).key,
      reserved: must(marked[1]).key,
    });
    expect(mHold(marked, { working: false, streamingKey: null })).toEqual({
      held: null,
      reserved: null,
    });

    const overlapped = groupTimelineBlocks([
      user("e1:1", "hi", "2026-12-18T10:00:00Z"),
      toTimelineItem(
        { type: "assistant_message", text: "Done.", messageId: "m1" },
        "e1:2",
        "2026-12-18T10:00:04Z",
        { epoch: "e1", seqStart: 2, seqEnd: 6 },
      ),
      toTimelineItem(makeToolCall("c1", { name: "shell" }), "e1:3", undefined, {
        epoch: "e1",
        seqStart: 3,
        seqEnd: 5,
      }),
    ]);
    expect(overlapped[1]).toMatchObject({ isTurnEnd: true, turnDurationMs: 4000 });
    expect(
      resolveWorkingSlotState({ showWorking: false, footerHeld: "a1", footerReserved: null }),
    ).toBe("reserve");
    expect(
      resolveWorkingSlotState({ showWorking: false, footerHeld: "a1", footerReserved: "a1" }),
    ).toBe("idle");
    expect(
      resolveWorkingSlotState({ showWorking: false, footerHeld: "a1", hasWaiting: true }),
    ).toBe("reserve-double");
    expect(resolveWorkingSlotState({ showWorking: true, footerHeld: "a1", hasWaiting: true })).toBe(
      "reserve",
    );
    expect(resolveWorkingSlotState({ showWorking: true, footerHeld: null, hasWaiting: true })).toBe(
      "idle",
    );
    expect(
      resolveWorkingSlotState({ showWorking: false, footerHeld: null, holdEmptyStatus: true }),
    ).toBe("reserve");

    const emptyHold = createEmptyStatusSlotHold();
    expect(
      emptyHold({
        scope: "t1",
        working: true,
        showWorking: true,
        footerHeld: null,
        hasWaiting: false,
        tailKey: "err-1",
      }),
    ).toBe(false);
    expect(
      emptyHold({
        scope: "t1",
        working: false,
        showWorking: false,
        footerHeld: null,
        hasWaiting: false,
        tailKey: "err-1",
      }),
    ).toBe(true);
    expect(
      emptyHold({
        scope: "t1",
        working: false,
        showWorking: false,
        footerHeld: null,
        hasWaiting: false,
        tailKey: "u-2",
      }),
    ).toBe(false);
    expect(
      emptyHold({
        scope: "t2",
        working: false,
        showWorking: false,
        footerHeld: null,
        hasWaiting: false,
        tailKey: "err-1",
      }),
    ).toBe(false);
  });

  it("reuses empty image collections across tool updates without losing late images", () => {
    const images = (items: TimelineItem[]) => {
      const block = groupTimelineBlocks(items)[0];
      if (block?.kind !== "steps") throw new Error("Expected steps");
      return block.toolImages;
    };
    const initial = images([tool("2", "running")]);
    expect(images([tool("2")])).toBe(initial);
    expect(stepImagesByCall(initial)).toBe(stepImagesByCall([]));
    const late = toTimelineItem(
      {
        type: "assistant_message",
        text: "![Image](file:///tmp/b.png)",
        messageId: "tool-image:c2:0",
      },
      "4",
    );
    const withImage = images([tool("2"), reply("3"), late]);
    expect(stepImagesByCall(withImage).get("c2")?.[0]?.key).toBe("4");
    expect(initial).toHaveLength(0);
  });

  it("folds tool-result images into their tool's steps group and keeps unmatched or merged images inline", () => {
    const image = (
      key: string,
      callId: string,
      text = "\n\n![Image](file:///tmp/paseo-attachments/a.png)\n\n",
    ) =>
      toTimelineItem({ type: "assistant_message", text, messageId: `tool-image:${callId}:0` }, key);
    const shot = image("3", "c2");
    const items = [
      user("1"),
      tool("2"),
      shot,
      tool("4"),
      image("5", "missing"),
      image("6", "c4", "![Image](file:///tmp/b.png)\n\nThe header still clips."),
      reply("7"),
    ];
    const blocks = groupTimelineBlocks(items);
    expect(
      blocks.map((b) => (b.kind === "steps" ? `steps:${b.items.length}` : b.item.key)),
    ).toEqual(["1", "steps:2", "5", "6", "7"]);
    expect(blocks[1]).toMatchObject({ toolImages: [shot] });
    expect(readToolImage(shot)).toEqual({
      key: "3",
      callId: "c2",
      src: "file:///tmp/paseo-attachments/a.png",
      alt: "Image",
    });
    expect(reconcileTimelineBlocks(blocks, groupTimelineBlocks(items))).toBe(blocks);
    const swapped = reconcileTimelineBlocks(
      blocks,
      groupTimelineBlocks(items.map((it) => (it === shot ? image("3", "c2") : it))),
    );
    expect(swapped[1]).not.toBe(blocks[1]);
    expect(swapped[0]).toBe(blocks[0]);

    expect(trailingAssistantProse([user("1"), tool("2"), shot])).toBeNull();
    expect(trailingAssistantProse([user("1"), tool("2"), image("3", "missing")])?.key).toBe("3");
    expect(
      trailingAssistantProse([user("1"), tool("2"), user("3", "steer"), image("4", "c2")]),
    ).toBeNull();

    const viewCall = (key: string, callId: string) =>
      toTimelineItem(
        makeToolCall(callId, {
          name: "view_image",
          detail: { type: "read", filePath: "DerivedData/qa/view.png" },
        }),
        key,
      );
    const viewBlocks = groupTimelineBlocks([
      user("u1"),
      tool("t1"),
      viewCall("v1", "exec-1"),
      image("i1", "exec-1", "\n\n![Image](file:///tmp/paseo-attachments/hash1.png)\n\n"),
      tool("t2"),
      viewCall("v2", "exec-2"),
      image("i2", "exec-2", "\n\n![Image](file:///tmp/paseo-attachments/hash2.png)\n\n"),
      image("g1", "gen-1", "\n\n![Image](file:///tmp/generated.png)\n\n"),
    ]);
    expect(
      viewBlocks.map((b) => (b.kind === "steps" ? `steps:${b.items.length}` : b.item.key)),
    ).toEqual(["u1", "steps:4", "g1"]);
    expect(viewBlocks[1]?.kind === "steps" ? viewBlocks[1].toolImages?.length : 0).toBe(2);
    expect(
      trailingAssistantProse([
        user("u1"),
        viewCall("v1", "exec-1"),
        image("i1", "exec-1", "\n\n![Image](file:///tmp/paseo-attachments/hash1.png)\n\n"),
      ]),
    ).toBeNull();
  });

  it("pulls incoming agent messages out of steps as turn starters", () => {
    const blocks = groupTimelineBlocks([
      user("1"),
      tool("2"),
      toTimelineItem(
        makeToolCall("am:1", {
          name: "agent_message",
          agentMessage: { event: "message", sender: { id: "s1" }, text: "Hi" },
        }),
        "3",
      ),
      tool("4", "completed", { type: "unknown", input: {} }, "mcp__ren__list_pull_request_watches"),
      reply("6"),
    ]);
    expect(
      blocks.map((b) =>
        b.kind === "steps"
          ? `steps:${b.items.length}`
          : b.item.type === "tool_call"
            ? b.item.name
            : b.item.type,
      ),
    ).toEqual(["user_message", "steps:1", "agent_message", "steps:1", "assistant_message"]);
    expect(blocks[2]).toMatchObject({ isTurnStart: true });
    const block2 = must(blocks[2]);
    expect(
      formatWorkingStatus(
        deriveWorkingStatus([
          user("1"),
          tool("2", "running"),
          block2.kind === "item" ? block2.item : tool("3"),
        ]),
      ),
    ).toBe("Starting…");
  });
});

describe("working status and holds", () => {
  it("prioritizes reasoning headings, compaction, todo, and prose detection", () => {
    const u = user("1");
    const r = toTimelineItem({ type: "reasoning", text: "**Evaluating**" }, "2");
    const doneTool = tool("3", "completed");
    const runningTool = tool("4", "running", { type: "shell", command: "pnpm test" }, "shell");
    const todo = toTimelineItem(
      {
        type: "todo",
        items: [
          {
            id: "1",
            text: "Check",
            completed: false,
            status: "in_progress",
            activeForm: "Testing",
          },
        ],
      },
      "5",
    );
    const compactStart = toTimelineItem({ type: "compaction", status: "loading" }, "6");
    const compactDone = toTimelineItem({ type: "compaction", status: "completed" }, "7");
    const a = reply("8", "Here it is");

    const statusText = (
      items: readonly TimelineItem[],
      options?: Parameters<typeof deriveWorkingStatus>[1],
    ) => formatWorkingStatus(deriveWorkingStatus(items, options));

    expect(deriveWorkingStatus([u], { threadStatus: "closed" })).toEqual({ kind: "starting" });
    expect(statusText([u], { threadStatus: "closed" })).toBe("Starting…");
    expect(statusText([u])).toBe("Starting…");
    expect(deriveWorkingStatus([u, r])).toEqual({ kind: "reasoning", label: "Evaluating…" });
    expect(statusText([u, r])).toBe("Evaluating…");
    const punctReasoning = toTimelineItem({ type: "reasoning", text: "**...**" }, "2b");
    expect(deriveWorkingStatus([u, punctReasoning])).toEqual({ kind: "working" });
    expect(statusText([u, punctReasoning])).toBe("Working…");
    const punctTodo = toTimelineItem(
      {
        type: "todo",
        items: [{ id: "1", text: "...", completed: false, status: "in_progress" }],
      },
      "5d",
    );
    expect(deriveWorkingStatus([u, punctTodo, doneTool])).toEqual({ kind: "working" });
    expect(deriveWorkingStatus([u, r, todo, doneTool])).toEqual({
      kind: "todo",
      label: "Testing…",
    });
    expect(statusText([u, r, todo, doneTool])).toBe("Testing…");
    const agyTodo = toTimelineItem(
      {
        type: "todo",
        items: [
          { id: '["Lint",1]', text: "Lint", status: "completed", completed: true },
          { id: '["Ship",1]', text: "Ship (failed)", status: "pending", completed: false },
          { id: '["Run tests",1]', text: "Run tests", status: "in_progress", completed: false },
        ],
      },
      "5b",
    );
    expect(statusText([u, r, agyTodo, doneTool])).toBe("Run tests…");
    expect(deriveWorkingStatus([u, r, compactStart])).toEqual({ kind: "compacting" });
    expect(statusText([u, r, compactStart])).toBe("Compacting context…");
    expect(deriveWorkingStatus([u, compactStart, compactDone])).toEqual({ kind: "thinking" });
    expect(statusText([u, compactStart, compactDone])).toBe("Thinking…");
    expect(deriveWorkingStatus([u, compactStart, runningTool])).toEqual({ kind: "working" });
    expect(statusText([u, compactStart, runningTool])).toBe("Working…");
    expect(statusText([u, r, a])).toBe("Thinking…");
    const todoDone = toTimelineItem(
      {
        type: "todo",
        items: [
          { id: "1", text: "Check", completed: true, status: "completed", activeForm: "Testing" },
        ],
      },
      "5c",
    );
    expect(statusText([u, todo, doneTool, todoDone, a])).toBe("Thinking…");

    expect(streamingAssistantProse([u, a], "8")).toBe(a);
    expect(streamingAssistantProse([u, a], null)).toBeNull();
    expect(streamingAssistantProse([u, runningTool, a], "8")).toBe(a);
    expect(streamingAssistantProse([u, a, compactStart], "8")).toBeNull();
    expect(streamingAssistantProse([u, compactStart, a], "8")).toBe(a);
    expect(streamingAssistantProse([u, reply("9", " \n ")], "9")).toBeNull();

    const runningCmd = {
      ...tool(
        "cmd1",
        "running",
        { type: "shell", command: "cd /w && timeout -k 5s 1500 pnpm run test:daemon --all" },
        "Bash",
      ),
      timestamp: "2026-12-24T10:00:00.000Z",
    };
    expect(runningTurnCommands([u, runningCmd, a])).toEqual([
      {
        key: runningCmd.key,
        command: "pnpm run test:daemon --all",
        rawCommand: "cd /w && timeout -k 5s 1500 pnpm run test:daemon --all",
        startedAtMs: Date.parse("2026-12-24T10:00:00.000Z"),
      },
    ]);
    const steer = user("steer-1", "also check mobile");
    const interim2 = reply("a2", "Checking mobile too.");
    const steer2 = user("steer-2", "and narrow");
    expect(runningTurnCommands([u, runningCmd, a, steer])).toHaveLength(1);
    expect(statusText([u, runningCmd, a, steer])).toBe("Working…");
    expect(trailingAssistantProse([u, runningCmd, a, steer])).toBeNull();
    expect(runningTurnCommands([u, runningCmd, steer, interim2, steer2])).toHaveLength(1);
    expect(statusText([u, runningCmd, steer, interim2, steer2])).toBe("Working…");
    expect(statusText([u, doneTool, a, steer])).toBe("Starting…");

    const seqItem = (item: TimelineItem, seq: number, timestamp: string): TimelineItem => ({
      ...item,
      epoch: "e1",
      seqStart: seq,
      seqEnd: seq,
      timestamp,
    });
    const canceledSleep30 = seqItem(
      tool("t1-cmd", "running", { type: "shell", command: "sleep 30" }, "Bash"),
      2,
      "2026-12-24T10:00:01.000Z",
    );
    const turn3Cmd = seqItem(
      tool("t3-cmd", "running", { type: "shell", command: "sleep 2" }, "Bash"),
      6,
      "2026-12-24T10:02:01.000Z",
    );
    const multiTurn = [
      seqItem(user("u1", "run 30"), 1, "2026-12-24T10:00:00.000Z"),
      canceledSleep30,
      seqItem(user("u2", "hi"), 3, "2026-12-24T10:01:00.000Z"),
      seqItem(reply("a2", "hello"), 4, "2026-12-24T10:01:05.000Z"),
      seqItem(user("u3", "run 2"), 5, "2026-12-24T10:02:00.000Z"),
      turn3Cmd,
      seqItem(user("s1", "steer 1"), 7, "2026-12-24T10:02:02.000Z"),
      seqItem(reply("a3", "checking"), 8, "2026-12-24T10:02:03.000Z"),
      seqItem(user("s2", "steer 2"), 9, "2026-12-24T10:02:04.000Z"),
    ];
    expect(
      runningTurnCommands(multiTurn, { floor: { epoch: "e1", seq: 4 } }).map((c) => c.command),
    ).toEqual(["sleep 2"]);
    expect(
      runningTurnCommands(multiTurn, {
        startedAtMs: Date.parse("2026-12-24T10:02:00.000Z"),
      }).map((c) => c.command),
    ).toEqual(["sleep 2"]);
    expect(
      runningTurnCommands(multiTurn, {
        floor: { epoch: "e1", seq: 1 },
        startedAtMs: Date.parse("2026-12-24T10:02:00.000Z"),
      }).map((c) => c.command),
    ).toEqual(["sleep 2"]);
    expect(
      statusText(multiTurn.slice(0, 5), {
        boundary: { floor: { epoch: "e1", seq: 4 } },
      }),
    ).toBe("Starting…");
  });

  it("keeps StepsGroup active while a reply has no visible text", () => {
    const items = [
      user("e:1"),
      tool("call:c1", "completed"),
      toTimelineItem({ type: "assistant_message", text: "\n\n", messageId: "a1" }, "e:3"),
    ];
    expect(groupTimelineBlocks(items).map((b) => b.kind)).toEqual(["item", "steps"]);
    expect(streamingAssistantProse(items, "e:3")).toBeNull();
    expect(formatWorkingStatus(deriveWorkingStatus(items))).toBe("Thinking…");
  });
});

describe("labels, headers, and time formatting", () => {
  it("formats model/switch summaries and thread message previews", () => {
    expect(
      resolveModelLabel(
        [
          {
            harnessId: "claude",
            label: "Claude Code",
            models: [{ id: "m1", label: "Opus", reasoningOptions: [] }],
            permissions: [],
          },
        ],
        "claude",
        "m1",
      ),
    ).toBe("Opus");
    expect(resolveModelLabel([], "antigravity", null)).toBe("Antigravity");
    expect(threadMessagePreview("## Title\n\nBody")).toBe("Title");
  });

  it("derives truthful stepsGroupSummary solely from items, equality, open gate, and reveal clamp", () => {
    const running = tool("1", "running", { type: "shell", command: "pnpm test" }, "shell");
    const running2 = tool("2", "running", { type: "shell", command: "pnpm lint" }, "shell");
    const completedRead = tool("3", "completed", { type: "read", filePath: "/w/a.ts" }, "Read");
    const unknownDone = tool("4", "completed", { type: "unknown", input: {} }, "mcp__linear__get");
    expect(formatStepsGroupHeader(stepsGroupSummary([running, running2]))).toEqual({
      label: "",
      runningCount: 2,
    });
    expect(formatStepsGroupHeader(stepsGroupSummary([completedRead, running]))).toEqual({
      label: "Read a.ts",
      runningCount: 1,
    });
    expect(formatStepsGroupHeader(stepsGroupSummary([unknownDone, running]))).toEqual({
      label: "1 tool call",
      runningCount: 1,
    });
    expect(
      sameStepsGroupHeader(
        {
          kind: "summary",
          summary: { primary: { kind: "read", count: 1, fileName: "a.ts" } },
          runningCount: 1,
        },
        {
          kind: "summary",
          summary: { primary: { kind: "read", count: 1, fileName: "a.ts" } },
          runningCount: 0,
        },
      ),
    ).toBe(false);
    expect(
      sameStepsGroupHeader(
        { kind: "tool_calls", toolCount: 2, runningCount: 0 },
        { kind: "tool_calls", toolCount: 2, runningCount: 0 },
      ),
    ).toBe(true);
    expect(
      sameStepsGroupHeader(
        { kind: "tool_calls", toolCount: 2, runningCount: 0 },
        { kind: "thoughts", thoughtCount: 2, runningCount: 0 },
      ),
    ).toBe(false);
    expect([
      isStepsGroupOpen(2, false),
      isStepsGroupOpen(0, true),
      isStepsGroupOpen(2, true),
    ]).toEqual([false, false, true]);
    expect(computeStepRevealDelta({ btnTop: 18, rowBottom: 460, listHeight: 320 })).toBe(18);
    expect(computeStepRevealDelta({ btnTop: 40, rowBottom: 180, listHeight: 320 })).toBe(0);
    expect(computeStepRevealDelta({ btnTop: -12, rowBottom: 240, listHeight: 320 })).toBe(-12);
  });

  describe("finished steps summary", () => {
    const edit = (key: string, filePath: string, unifiedDiff = "", status = "completed") =>
      tool(key, status, { type: "edit", filePath, unifiedDiff }, "Edit");
    const run = (key: string, command: string, status = "completed") =>
      tool(key, status, { type: "shell", command }, "Bash");
    const read = (key: string, filePath: string) =>
      tool(key, "completed", { type: "read", filePath }, "Read");
    const search = (key: string) =>
      tool(key, "completed", { type: "search", query: "coalesce" }, "Grep");
    const thought = (key: string) => toTimelineItem({ type: "reasoning", text: "hmm" }, key);
    const plusTwoMinusOne = "@@ -1,2 +1,3 @@\n keep\n-old\n+new\n+more\n";
    const formattedHeader = (items: readonly TimelineItem[]) =>
      formatStepsGroupHeader(stepsGroupSummary(items));

    it("groups successful edits across prose, deduplicates paths, and stops at the next turn", () => {
      const patch = [
        "--- /dev/null",
        "+++ b/new.ts",
        "@@ -0,0 +1,2 @@",
        "+new",
        "+++ extra",
        "--- a/gone.ts",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-gone",
      ].join("\n");
      const blocks = groupTimelineBlocks([
        user("u"),
        edit("e", "/repo/src/a.ts", plusTwoMinusOne),
        reply("progress"),
        edit("patch", "new.ts", patch),
        edit("again", "./src/a.ts", plusTwoMinusOne),
        edit("failed", "bad.ts", plusTwoMinusOne, "failed"),
        reply("done"),
        user("u2"),
        read("read", "new.ts"),
        reply("no-edits"),
        user("u3"),
        tool("write", "completed", { type: "write", filePath: "empty.txt" }, "Write"),
        reply("written"),
        user("u4"),
        edit("live", "future.ts", plusTwoMinusOne),
      ]);
      const { replies } = turnDiffs(blocks, "/repo");
      expect([...replies.keys()]).toEqual(["done", "written"]);
      const done = replies.get("done")!;
      expect({
        key: done.key,
        added: done.added,
        removed: done.removed,
        files: done.files.map(({ path, absolutePath, added, removed, items }) => ({
          path,
          absolutePath,
          added,
          removed,
          itemCount: items.length,
        })),
      }).toEqual({
        key: "done",
        added: 6,
        removed: 3,
        files: [
          { path: "src/a.ts", absolutePath: "/repo/src/a.ts", added: 4, removed: 2, itemCount: 2 },
          { path: "new.ts", absolutePath: "/repo/new.ts", added: 2, removed: 0, itemCount: 1 },
          { path: "gone.ts", absolutePath: "/repo/gone.ts", added: 0, removed: 1, itemCount: 1 },
        ],
      });
      expect(
        replies.get("written")?.files.map(({ path, added, removed }) => ({ path, added, removed })),
      ).toEqual([{ path: "empty.txt", added: 0, removed: 0 }]);
    });

    it("names a single edited file with its diff counts", () => {
      expect(formattedHeader([edit("1", "/w/src/coalescer.ts", plusTwoMinusOne)])).toEqual({
        label: "Edited coalescer.ts",
        diff: { added: 2, removed: 1, secondaryText: null, secondaryTooltip: null },
        runningCount: 0,
      });
      expect(formattedHeader([edit("1", "/w/src/coalescer.ts")])).toEqual({
        label: "Edited coalescer.ts",
        runningCount: 0,
      });
      expect(formattedHeader([edit("1", "")]).label).toBe("Edited 1 file");
    });

    it("counts distinct paths, sums every diff, and skips edits that failed", () => {
      const items = [
        edit("1", "/w/a/index.ts", plusTwoMinusOne),
        edit("2", "/w/b/index.ts", plusTwoMinusOne),
        edit("3", "/w/a/index.ts", plusTwoMinusOne),
        edit("4", "/w/c/index.ts", plusTwoMinusOne, "failed"),
      ];
      expect(formattedHeader(items)).toMatchObject({
        label: "Edited 2 files",
        diff: { added: 6, removed: 3, secondaryText: null, secondaryTooltip: null },
      });
    });

    it("counts every file in a multi-file unified diff patch", () => {
      const multiPatch = [
        "diff --git a/alpha.txt b/alpha.txt",
        "--- a/alpha.txt",
        "+++ b/alpha.txt",
        "@@ -1 +1,2 @@",
        "-old",
        "+new",
        "+++ not a header",
        "diff --git a/beta.txt b/beta.txt",
        "--- a/beta.txt",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-gone",
        "diff --git a/old.txt b/renamed.txt",
        "rename from old.txt",
        "rename to renamed.txt",
      ].join("\n");
      expect(formattedHeader([edit("1", "alpha.txt", multiPatch)])).toEqual({
        label: "Edited 3 files",
        diff: { added: 2, removed: 2, secondaryText: null, secondaryTooltip: null },
        runningCount: 0,
      });
      const plainMulti = [
        "--- a/first.ts",
        "+++ b/first.ts",
        "@@ -1 +1 @@",
        "-a",
        "+b",
        "--- a/second.ts",
        "+++ b/second.ts",
        "@@ -1 +1 @@",
        "-c",
        "+d",
      ].join("\n");
      expect(formattedHeader([edit("2", "first.ts", plainMulti)])).toEqual({
        label: "Edited 2 files",
        diff: { added: 2, removed: 2, secondaryText: null, secondaryTooltip: null },
        runningCount: 0,
      });
    });

    it("adds one more clause after edits", () => {
      const edited = edit("1", "/w/a.ts", plusTwoMinusOne);
      expect(
        formattedHeader([
          read("2", "/w/b.ts"),
          edited,
          run("3", "cd /w && pnpm vitest run a.test.ts"),
          run("4", "git status"),
        ]),
      ).toMatchObject({
        label: "Edited a.ts",
        diff: { secondaryText: ", ran tests", secondaryTooltip: "Ran tests" },
        omittedText: ", +2 more",
      });
      expect(
        formattedHeader([edited, run("3", "git status"), run("4", "git diff", "failed")]).diff,
      ).toMatchObject({
        secondaryText: ", ran 2 commands",
        secondaryTooltip: "Ran 2 commands",
      });
      expect(formattedHeader([edit("1", "/w/a.ts"), read("2", "/w/b.ts")]).label).toBe(
        "Edited a.ts, read b.ts",
      );
    });

    it.each([
      [
        "Read 2 files, searched codebase",
        [
          read("1", "/w/a.ts"),
          read("2", "/w/b.ts"),
          read("3", "/w/a.ts"),
          search("4"),
          thought("5"),
        ],
      ],
      ["Searched codebase", [search("1"), search("2")]],
      ["Ran 1 command", [run("1", "grep -rn vitest src")]],
      ["Ran 1 command", [run("1", "test -f package.json")]],
      ["Ran 1 command", [run("1", "pnpm run build && pnpm test", "failed")]],
      ["Ran tests", [run("1", "pnpm test", "failed")]],
      ["Ran tests", [run("1", "CI=1 pnpm run test:daemon server")]],
      ["Ran tests, ran 1 command", [run("1", "go test ./..."), run("2", "ls")]],
      [
        "Started 2 subagents",
        [
          tool("1", "completed", { type: "sub_agent" }, "Task"),
          tool("2", "completed", { type: "unknown", input: {} }, "mcp__ren__create_agent"),
        ],
      ],
      [
        "Searched the web, fetched 1 page",
        [
          tool("1", "completed", { type: "fetch", url: "https://a.dev" }, "WebFetch"),
          tool(
            "2",
            "completed",
            { type: "search", toolName: "web_search", query: "solid" },
            "web_search",
          ),
        ],
      ],
    ])("summarizes %s", (label, items) => {
      expect(formattedHeader(items)).toEqual({ label, runningCount: 0 });
    });

    it("falls back to counts for thoughts and tools it doesn't know", () => {
      const unknown = tool(
        "1",
        "completed",
        { type: "unknown", input: {} },
        "mcp__linear__list_issues",
      );
      expect(formattedHeader([thought("1")]).label).toBe("Thought");
      expect(formattedHeader([thought("1"), thought("2")]).label).toBe("2 thoughts");
      expect(formattedHeader([unknown]).label).toBe("1 tool call");
      expect(formattedHeader([unknown, unknown, thought("2")]).label).toBe("2 tools, 1 thought");
    });

    it("distinguishes omitted tool counts and localizes them separately from the label", () => {
      const items = [run("1", "pnpm test"), run("2", "ls"), thought("3"), read("4", "/w/a.ts")];
      const header = stepsGroupSummary(items);
      expect(formatStepsGroupHeader(header)).toEqual({
        label: "Ran tests, ran 1 command",
        omittedText: ", +1 more",
        runningCount: 0,
      });
      expect(
        sameStepsGroupHeader(header, stepsGroupSummary([...items, read("5", "/w/a.ts")])),
      ).toBe(false);
      const large: StepsGroupHeader = {
        kind: "summary",
        summary: { primary: { kind: "ran_tests" }, omittedCount: 1_000_000 },
        runningCount: 0,
      };
      const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
      expect(formatStepsGroupHeader(large).omittedText).toBe(", +1,000,000 more");
      expect(formatStepsGroupHeader(large, pseudo).omittedText).toBe(
        pseudo.t("format.steps.omittedHeader", { count: 1_000_000 }),
      );
    });

    it("compares diff counts and combines completed summary with running count", () => {
      const items = [edit("1", "/w/a.ts", plusTwoMinusOne), run("2", "pnpm test")];
      const header = stepsGroupSummary(items);
      expect(header.kind).toBe("summary");
      if (header.kind !== "summary") return;
      expect(sameStepsGroupHeader(header, stepsGroupSummary(items))).toBe(true);
      const variants: StepsGroupHeader[] = [
        {
          ...header,
          summary: { ...header.summary, diff: { added: 9, removed: header.summary.diff!.removed } },
        },
        {
          ...header,
          summary: { ...header.summary, diff: { added: header.summary.diff!.added, removed: 9 } },
        },
        {
          ...header,
          summary: { primary: header.summary.primary, diff: header.summary.diff! },
        },
        {
          ...header,
          summary: { primary: header.summary.primary, secondary: header.summary.secondary! },
        },
      ];
      for (const variant of variants) {
        expect(sameStepsGroupHeader(header, variant)).toBe(false);
      }
      expect(formattedHeader([...items, run("3", "pnpm run test:daemon", "running")])).toEqual({
        label: "Edited a.ts",
        diff: { added: 2, removed: 1, secondaryText: ", ran tests", secondaryTooltip: "Ran tests" },
        runningCount: 1,
      });
    });
  });

  it.each([
    [1, "1s"],
    [60, "1m"],
    [3_660, "1h 1m"],
    [86_400, "1d"],
    [90_000, "1d 1h"],
  ])("formats %is as %s", (seconds, label) => {
    expect(formatDuration(seconds * 1000)).toBe(label);
    expect(formatElapsedSeconds(seconds * 1000)).toBe(label);
  });

  it("handles duration edge cases and relative timestamps", () => {
    expect(formatDuration(3_599_600)).toBe("1h");
    expect(formatElapsedSeconds(3_599_600)).toBe("59m 59s");
    expect([undefined, Number.NaN, 999].map((ms) => formatDuration(ms))).toEqual(["", "", ""]);
    expect([Number.NaN, -1, 999].map((ms) => formatElapsedSeconds(ms))).toEqual(["0s", "0s", "0s"]);
    const now = Date.parse("2026-12-13T12:40:00.000Z");
    expect(formatRelativeTime("2026-12-13T12:39:05.000Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-12-13T12:35:00.000Z", now)).toBe("5m ago");
    expect(formatRelativeTime("2026-12-11T10:15:00.000Z", now)).toMatch(/Dec\s+11/);

    const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
    expect(formatRelativeTime("2026-12-13T12:39:05.000Z", now, pseudo)).toBe(
      pseudo.t("format.relative.justNow"),
    );
    expect(formatWorkingStatus({ kind: "thinking" }, pseudo)).toBe(
      pseudo.t("format.status.thinking"),
    );
    expect(
      formatStepsGroupHeader({ kind: "tool_calls", toolCount: 1_000_000, runningCount: 0 }, pseudo)
        .label,
    ).toBe(pseudo.t("format.steps.toolCalls", { count: 1_000_000 }));
    expect(formatThreadMessageVerb("needs_input", pseudo)).toBe(
      pseudo.t("threads.messageVerb.needsInput"),
    );
    expect(threadSenderName({ senderTitle: null }, undefined, undefined, pseudo)).toBe(
      pseudo.t("threads.sender.anotherThread"),
    );
  });
});

describe("thread message card toggles", () => {
  const cardEl = {} as Node;
  const TOGGLE = ".threadMessageToggle";
  const target = (...matched: string[]): CardClickTarget => ({
    closest: (selector: string) =>
      matched.some((m) => selector.split(",").some((part) => part.trim() === m)) ? {} : null,
  });
  const selection = (collapsed: boolean, intersects: boolean): CardSelectionLike => ({
    isCollapsed: collapsed,
    rangeCount: 1,
    getRangeAt: () => ({ intersectsNode: () => intersects }),
  });
  const click: CardClickEventLike = {
    defaultPrevented: false,
    detail: 1,
    clientX: 100,
    clientY: 100,
    target: target(),
  };
  type CardPatch = {
    expandable?: boolean;
    event?: Partial<CardClickEventLike>;
    selection?: CardSelectionLike;
  };
  const card = (patch: CardPatch) =>
    shouldToggleThreadMessageCard({
      expandable: patch.expandable ?? true,
      event: { ...click, ...patch.event },
      pressStart: { x: 100, y: 100 },
      toggleSelector: TOGGLE,
      cardEl,
      selection: patch.selection ?? null,
    });

  it.each<[string, CardPatch]>([
    ["a plain body click", {}],
    ["a click that drifts under the drag threshold", { event: { clientX: 103, clientY: 102 } }],
    ["a collapsed selection", { selection: selection(true, true) }],
    ["a selection outside the card", { selection: selection(false, false) }],
  ])("toggles the card on %s", (_name, patch) => {
    expect(card(patch)).toBe(true);
  });

  it.each<[string, CardPatch]>([
    ["a card that cannot expand", { expandable: false }],
    ["a handled click", { event: { defaultPrevented: true } }],
    ["a click on the toggle button", { event: { target: target(TOGGLE) } }],
    ["a drag past the threshold", { event: { clientX: 105, clientY: 100 } }],
    ["a multi-click", { event: { detail: 2 } }],
    ["a selection drag inside the card", { selection: selection(false, true) }],
    ...THREAD_MESSAGE_INTERACTIVE_SELECTOR.split(",").map((part): [string, CardPatch] => [
      `a click inside ${part.trim()}`,
      { event: { target: target(part.trim()) } },
    ]),
  ])("leaves the card alone on %s", (_name, patch) => {
    expect(card(patch)).toBe(false);
  });

  it("toggles the button on a keyboard press or a still click, never after a drag or over a selection", () => {
    const button = (
      event: Partial<CardClickEventLike>,
      pressStart: { x: number; y: number } | null,
      sel: CardSelectionLike | null,
    ) =>
      shouldToggleThreadMessageButton({
        event: { ...click, ...event },
        pressStart,
        cardEl,
        selection: sel,
      });
    expect(button({ detail: 0, clientX: 0, clientY: 0 }, null, selection(false, true))).toBe(true);
    expect(button({}, { x: 100, y: 100 }, null)).toBe(true);
    expect(button({ clientX: 212 }, { x: 100, y: 100 }, null)).toBe(false);
    expect(button({}, { x: 100, y: 100 }, selection(false, true))).toBe(false);
  });

  it("preserves UTF-16 surrogate pairs when truncating reasoning headings and todo status labels", () => {
    const isWellFormedUtf16 = (text: string) => {
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = text.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            i++;
            continue;
          }
          return false;
        }
        if (code >= 0xdc00 && code <= 0xdfff) return false;
      }
      return true;
    };

    const heading = formatWorkingStatus(
      deriveWorkingStatus([
        user("1"),
        toTimelineItem({ type: "reasoning", text: `**${"a".repeat(42)}🎉tail**` }, "2"),
      ]),
    );
    expect(heading).toBe(`${"a".repeat(42)}…`);
    expect(isWellFormedUtf16(heading)).toBe(true);

    const status = deriveWorkingStatus([
      user("1", "go"),
      toTimelineItem(
        {
          type: "todo",
          items: [
            {
              id: "1",
              text: `${"b".repeat(40)}🚀tail`,
              completed: false,
              status: "in_progress",
            },
          ],
        },
        "2",
      ),
    ]);
    expect(status).toEqual({ kind: "todo", label: `${"b".repeat(40)}…` });
    expect(isWellFormedUtf16(status.kind === "todo" ? status.label : "")).toBe(true);
  });
});
