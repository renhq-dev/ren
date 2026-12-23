import { describe, expect, test } from "vitest";
import type { AgentTimelineItem } from "../agent-sdk-types.js";
import { nextTestDatabasePath } from "../../test-utils/test-database-path.js";
import { AgentTimeline } from "../timeline/index.js";
import { SqliteTimelineBackend } from "../timeline/internal/sqlite-backend.js";
import { openTestTimelineDatabase } from "../timeline/testing.js";
import { ProviderSubagentStore } from "./store.js";

function spawningCall(callId: string): AgentTimelineItem {
  return {
    type: "tool_call",
    callId,
    name: "Task",
    status: "completed",
    error: null,
    detail: { type: "unknown", input: null, output: null },
  };
}

describe("ProviderSubagentStore", () => {
  test("keeps provider children and their timelines scoped to the parent agent", async () => {
    const subagents = new ProviderSubagentStore(new AgentTimeline());

    await subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "child-1",
      title: "Explore",
      cwd: "/workspace/child",
      status: "running",
      timestamp: "2026-07-12T10:00:00.000Z",
    });
    await subagents.apply("parent-a", "codex", {
      type: "timeline",
      id: "child-1",
      item: { type: "assistant_message", text: "Found it." },
      timestamp: "2026-07-12T10:00:01.000Z",
    });
    await subagents.apply("parent-a", "codex", {
      type: "upsert",
      id: "child-1",
      status: "completed",
      timestamp: "2026-07-12T10:00:02.000Z",
    });
    await subagents.apply("parent-b", "claude", {
      type: "upsert",
      id: "child-1",
      title: "Review",
      status: "running",
      timestamp: "2026-07-12T10:00:03.000Z",
    });

    expect(await subagents.list("parent-a")).toEqual([
      expect.objectContaining({
        id: "child-1",
        parentAgentId: "parent-a",
        provider: "codex",
        title: "Explore",
        cwd: "/workspace/child",
        status: "completed",
        createdAt: "2026-07-12T10:00:00.000Z",
        updatedAt: "2026-07-12T10:00:02.000Z",
      }),
    ]);
    expect((await subagents.fetchTimeline("parent-a", "child-1")).rows).toMatchObject([
      {
        seq: 1,
        timestamp: "2026-07-12T10:00:01.000Z",
        item: { type: "assistant_message", text: "Found it." },
      },
    ]);
    expect((await subagents.list("parent-b"))[0]).toMatchObject({
      provider: "claude",
      title: "Review",
    });
    expect(await subagents.deleteParent("parent-a")).toEqual([
      { type: "remove", parentAgentId: "parent-a", subagentId: "child-1" },
    ]);
    expect(await subagents.list("parent-a")).toEqual([]);
    expect(await subagents.list("parent-b")).toHaveLength(1);
  });

  test("anchors each streamed row at the row it grows or updates", async () => {
    const subagents = new ProviderSubagentStore(new AgentTimeline());
    const call = (status: "running" | "completed"): AgentTimelineItem =>
      ({ ...spawningCall("call-1"), status }) as AgentTimelineItem;
    const items: AgentTimelineItem[] = [
      { type: "assistant_message", text: "Looking", messageId: "reply" },
      { type: "assistant_message", text: " closer.", messageId: "reply" },
      call("running"),
      { type: "reasoning", text: "Hm" },
      call("completed"),
    ];
    const updates = await subagents.applyBatch(
      "parent-a",
      items.map((item) => ({
        provider: "codex" as const,
        event: { type: "timeline" as const, id: "child-1", item },
      })),
    );

    expect(
      updates.map((update) =>
        update.type === "timeline" ? [update.row.seq, update.seqStart] : null,
      ),
    ).toEqual([
      [1, 1],
      [2, 1],
      [3, 3],
      [4, 4],
      [5, 3],
    ]);
    const single = await subagents.apply("parent-a", "codex", {
      type: "timeline",
      id: "child-1",
      item: call("completed"),
    });
    expect(single).toMatchObject({ type: "timeline", row: { seq: 6 }, seqStart: 3 });
  });

  test("limits oversized provider child tool output before storage", async () => {
    const subagents = new ProviderSubagentStore(new AgentTimeline());
    const output = "x".repeat(70 * 1024);
    const update = await subagents.apply("parent-a", "opencode", {
      type: "timeline",
      id: "child-1",
      item: {
        type: "tool_call",
        callId: "call-1",
        name: "shell",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "print", output },
      },
    });

    expect(update?.type).toBe("timeline");
    const [row] = (await subagents.fetchTimeline("parent-a", "child-1")).rows;
    expect(row?.item).toMatchObject({
      type: "tool_call",
      detail: { type: "shell", output: expect.stringMatching(/^x+…\[truncated \d+\.\d KB\]$/) },
    });
  });

  test("retires the children of rewound tool calls and drops their late events", async () => {
    const timeline = new AgentTimeline();
    const subagents = new ProviderSubagentStore(timeline);
    const parent = { agentId: "parent-a" };
    await timeline.create(parent, {});
    await timeline.append(parent, [
      { item: { type: "user_message", text: "A", messageId: "a" }, turnId: "t1" },
      { item: spawningCall("call-a"), turnId: "t1" },
      { item: { type: "user_message", text: "B", messageId: "b" }, turnId: "t2" },
      { item: spawningCall("call-b"), turnId: "t2" },
    ]);
    const upsert = (id: string, fields: { toolCallId?: string; parentSubagentId?: string }) =>
      subagents.apply("parent-a", "claude", {
        type: "upsert",
        id,
        status: "running",
        timestamp: "2026-07-12T10:00:00.000Z",
        ...fields,
      });
    await upsert("kept", { toolCallId: "call-a" });
    await upsert("rewound", { toolCallId: "call-b" });
    await upsert("grandchild", { parentSubagentId: "rewound" });
    await subagents.apply("parent-a", "claude", {
      type: "timeline",
      id: "rewound",
      item: { type: "assistant_message", text: "Working on B." },
    });

    const intent = await timeline.beginRewind(parent, "b");
    await timeline.recordRewindCut(parent, intent.id, { kind: "at_target" });
    expect(await timeline.completeRewind(parent, intent.id)).toMatchObject({
      kind: "retired",
      retiredChildIds: ["rewound", "grandchild"],
    });
    expect((await subagents.list("parent-a")).map((subagent) => subagent.id)).toEqual(["kept"]);

    // The retired child's history stays stored; a late event neither revives nor extends it.
    expect(
      await subagents.apply("parent-a", "claude", {
        type: "timeline",
        id: "rewound",
        item: { type: "assistant_message", text: "Late output." },
      }),
    ).toBeNull();
    expect(await upsert("rewound", { toolCallId: "call-b" })).toBeNull();
    expect(
      await subagents.apply("parent-a", "claude", { type: "remove", id: "rewound" }),
    ).toBeNull();
    expect((await subagents.list("parent-a")).map((subagent) => subagent.id)).toEqual(["kept"]);
    expect(
      (await subagents.fetchTimeline("parent-a", "rewound")).rows.map((row) => row.item),
    ).toEqual([{ type: "assistant_message", text: "Working on B." }]);
  });

  test("pages provider history on projected item boundaries", async () => {
    const subagents = new ProviderSubagentStore(new AgentTimeline());
    for (let index = 0; index < 101; index += 1) {
      await subagents.apply("parent-a", "opencode", {
        type: "timeline",
        id: "child-1",
        item: { type: "assistant_message", text: String(index) },
      });
    }

    const page = await subagents.fetchTimeline("parent-a", "child-1", {
      direction: "tail",
      limit: 1,
    });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.seqStart).toBe(1);
    expect(page.rows[0]?.item).toMatchObject({
      text: Array.from({ length: 101 }, (_, i) => String(i)).join(""),
    });
    expect(page.rows.at(-1)?.seq).toBe(101);
    expect(page.hasOlder).toBe(false);
  });

  test("applyBatch commits consecutive timeline entries for a child in one recordChildEntries call", async () => {
    const timeline = new AgentTimeline();
    let recordCalls = 0;
    const origRecord = timeline.recordChildEntries.bind(timeline);
    timeline.recordChildEntries = ((scope, entries) => {
      recordCalls += 1;
      return origRecord(scope, entries);
    }) as typeof timeline.recordChildEntries;

    const subagents = new ProviderSubagentStore(timeline);
    const updates = await subagents.applyBatch("parent-a", [
      {
        provider: "opencode",
        event: {
          type: "upsert",
          id: "child-1",
          title: "Worker",
          status: "running",
          timestamp: "2026-07-12T10:00:00.000Z",
        },
      },
      ...Array.from({ length: 50 }, (_, index) => ({
        provider: "opencode" as const,
        event: {
          type: "timeline" as const,
          id: "child-1",
          item: {
            type: "assistant_message" as const,
            text: `chunk-${index}`,
            messageId: `m-${index}`,
          },
          timestamp: "2026-07-12T10:00:01.000Z",
        },
      })),
      {
        provider: "opencode",
        event: {
          type: "upsert",
          id: "child-1",
          status: "completed",
          timestamp: "2026-07-12T10:00:02.000Z",
        },
      },
    ]);

    expect(recordCalls).toBe(1);
    expect(updates).toHaveLength(52);
    expect(updates[0]?.type).toBe("upsert");
    expect(updates.at(-1)?.type).toBe("upsert");
    expect((await subagents.fetchTimeline("parent-a", "child-1")).rows).toHaveLength(50);
  });

  test("deleteParent removes every child and reports each one", async () => {
    const dbPath = nextTestDatabasePath();
    const database = openTestTimelineDatabase(dbPath);
    const timeline = new AgentTimeline(new SqliteTimelineBackend(database));
    const subagents = new ProviderSubagentStore(timeline);

    await subagents.apply("parent-1", "claude", {
      type: "upsert",
      id: "root-done",
      title: "Root Done",
      status: "completed",
      timestamp: "2026-12-16T01:00:00.000Z",
    });
    await subagents.apply("parent-1", "claude", {
      type: "upsert",
      id: "child-done-1",
      title: "Nested Done 1",
      parentSubagentId: "root-done",
      status: "completed",
      timestamp: "2026-12-16T01:00:01.000Z",
    });
    await subagents.apply("parent-1", "claude", {
      type: "upsert",
      id: "child-done-2",
      title: "Nested Done 2",
      parentSubagentId: "root-done",
      status: "completed",
      timestamp: "2026-12-16T01:00:02.000Z",
    });
    await subagents.apply("parent-1", "claude", {
      type: "upsert",
      id: "child-running",
      title: "Nested Running",
      parentSubagentId: "root-done",
      status: "running",
      timestamp: "2026-12-16T01:00:03.000Z",
    });

    const removals = await subagents.deleteParent("parent-1");
    expect(removals.map((event) => event.subagentId)).toEqual([
      "root-done",
      "child-done-1",
      "child-done-2",
      "child-running",
    ]);
    expect(await subagents.list("parent-1")).toEqual([]);

    await timeline.close();
    database.close();
  });

  test("preserves sticky model across partial upserts and hydrates legacy SQLite descriptors without model as null", async () => {
    const dbPath = nextTestDatabasePath();
    const database = openTestTimelineDatabase(dbPath);
    const timeline = new AgentTimeline(new SqliteTimelineBackend(database));
    const subagents = new ProviderSubagentStore(timeline);

    await subagents.apply("parent-1", "claude", {
      type: "upsert",
      id: "child-1",
      title: "Explore",
      model: "claude-haiku-4-5",
      status: "running",
      timestamp: "2026-12-16T01:00:00.000Z",
    });
    await subagents.apply("parent-1", "claude", {
      type: "upsert",
      id: "child-1",
      status: "completed",
      timestamp: "2026-12-16T01:00:05.000Z",
    });
    expect(await subagents.get("parent-1", "child-1")).toMatchObject({
      id: "child-1",
      model: "claude-haiku-4-5",
      status: "completed",
    });

    await subagents.apply("parent-1", "claude", {
      type: "upsert",
      id: "legacy-1",
      title: "Legacy",
      status: "completed",
      timestamp: "2026-12-16T01:00:10.000Z",
    });
    const storedRow = database.read(
      (sql) =>
        sql.get<{ descriptor: string }>(
          "SELECT descriptor FROM timeline_scopes WHERE agent_id = ? AND subagent_id = ?",
          "parent-1",
          "legacy-1",
        )!,
    );
    const withoutModel = JSON.parse(storedRow.descriptor) as Record<string, unknown>;
    delete withoutModel.model;
    database.write((sql) => {
      sql.run(
        "UPDATE timeline_scopes SET descriptor = ? WHERE agent_id = ? AND subagent_id = ?",
        JSON.stringify(withoutModel),
        "parent-1",
        "legacy-1",
      );
    });

    const reloaded = new ProviderSubagentStore(
      new AgentTimeline(new SqliteTimelineBackend(database)),
    );
    expect(await reloaded.get("parent-1", "legacy-1")).toMatchObject({
      id: "legacy-1",
      model: null,
    });

    await timeline.close();
    database.close();
  });
});
