import { asHostKey } from "../daemon/hostRef";
import { describe, expect, it } from "vitest";
import { must } from "../../test/assert";
import type { Thread, ThreadBackgroundWorkItem } from "../daemon/domain";
import { setLocale } from "../i18n/runtime";
import type { ThreadStatusKind } from "../daemon/threads";
import { sortSubagents, type SidebarNode } from "../sidebar/sidebar";
import { hasWaitingWork, withRunningCommands } from "../timeline/waitingActivity";
import {
  activeHarnessSubagentLabel,
  applyHarnessSubagentDelta,
  backgroundWorkIconKind,
  formatBgWorkAge,
  formatBgWorkDetail,
  formatBgWorkLabel,
  formatHeartbeatCountdown,
  heartbeatScheduleId,
  formatStopConfirmLabel,
  formatTokenCount,
  harnessSubagentStatusSentence,
  resolveContextUsage,
  resolveWaitingActivity,
  resolveWaitingPeers,
  selectRunningHarnessSubagents,
  selectSameWorktreeThreads,
  stopConfirmKey,
  waitingPopupRole,
} from "./activeWork";

const node = (
  id: string,
  title: string,
  ownStatus: ThreadStatusKind,
  effectiveStatus: ThreadStatusKind = ownStatus,
  latestActivityAt = "2026-12-14T08:00:00.000Z",
): SidebarNode => ({
  thread: { id, title, provider: "codex", model: "gpt-6.3-astra" } as Thread,
  location: null,
  parentId: asHostKey("parent-1"),
  contextLabel: null,
  ownStatus,
  effectiveStatus,
  latestActivityAt,
  children: [],
});
const task = (
  id: string,
  description: string,
  startedAt = "2026-12-14T08:00:00.000Z",
  kind = "shell",
) => ({ id, kind, description, startedAt }) as ThreadBackgroundWorkItem;

describe("activeWork", () => {
  it("identifies only daemon heartbeat ids and counts down through the due time", () => {
    const item = task("heartbeat:pulse", "  ", undefined, "heartbeat");
    expect(heartbeatScheduleId(item)).toBe("pulse");
    expect(heartbeatScheduleId({ ...item, id: "provider:heartbeat:pulse" })).toBeNull();
    expect(formatBgWorkLabel(item)).toBe("Heartbeat");
    const due = Date.parse(item.startedAt);
    expect(formatHeartbeatCountdown(item.startedAt, due - 9 * 60_000)).toMatch(/in 9 ?m/);
    expect(formatHeartbeatCountdown(item.startedAt, due)).toBe("Due now");
  });

  it("sorts subagents newest first and replays harness subagent deltas without reviving removed entries", () => {
    const child = (id: string, createdAt: string) => ({
      ...node(id, id, "idle"),
      thread: { ...node(id, id, "idle").thread, createdAt },
    });
    expect(
      sortSubagents([
        child("old", "2026-12-14T06:00:00Z"),
        child("new", "2026-12-14T08:00:00Z"),
        child("mid", "2026-12-14T07:00:00Z"),
      ]).map((n) => n.thread.id),
    ).toEqual(["new", "mid", "old"]);

    const snap = [
      {
        id: "s1",
        harnessId: "claude",
        model: null,
        title: "explore",
        status: "running" as const,
        subtitle: null,
        cwd: null,
        createdAt: "2026-12-14T06:00:00.000Z",
      },
      {
        id: "s2",
        harnessId: "claude",
        model: null,
        title: "removed",
        status: "running" as const,
        subtitle: null,
        cwd: null,
        createdAt: "2026-12-14T06:00:00.000Z",
      },
    ];
    const removed = applyHarnessSubagentDelta(snap, {
      kind: "remove",
      parentThreadId: "p1",
      subagentId: "s2",
    });
    const done = applyHarnessSubagentDelta(removed, {
      kind: "upsert",
      parentThreadId: "p1",
      subagent: { ...must(snap[0]), status: "completed" },
    });
    expect(selectRunningHarnessSubagents(done)).toEqual([]);
    expect(
      selectRunningHarnessSubagents(
        applyHarnessSubagentDelta(done, {
          kind: "upsert",
          parentThreadId: "p1",
          subagent: { ...must(snap[0]), id: "s3" },
        }),
      ).map((s) => s.id),
    ).toEqual(["s3"]);
  });

  it("resolves waiting activity labels, targets, waitingOn floor, and ignores heartbeats", () => {
    const evals = task("b1", "Run the paired evals", "2026-12-14T08:05:00.000Z");
    const heartbeat = task("h1", "patrol", "2026-12-13T08:00:00.000Z", "heartbeat");
    const watch = task(
      "daemon:change-request-watch:https://github.com/o/r/pull/7",
      "Watch PR",
      "2026-12-14T08:00:00.000Z",
      "monitor",
    );
    const parent = (
      children: SidebarNode[],
      waitingOn?: number,
      ownStatus: ThreadStatusKind = "waiting",
    ): SidebarNode => {
      const base = node("p", "ren", ownStatus);
      return { ...base, parentId: null, thread: { ...base.thread, waitingOn }, children };
    };

    const awaited = (...ids: string[]) =>
      ids.map((threadId) => ({ threadId, name: "", node: null }));
    expect(
      resolveWaitingActivity(
        parent([node("c1", "new  thread\nqa", "working"), node("c2", "idle-p", "idle", "working")]),
        [],
        [heartbeat],
        awaited("c1"),
      ),
    ).toEqual({
      label: "Waiting on new thread qa…",
      parts: ["new thread qa"],
      startedAtMs: null,
      targets: { threadIds: ["c1"], harnessSubagentIds: [], bgItemIds: [] },
      target: { kind: "thread", threadId: "c1", name: "new thread qa" },
    });
    expect(resolveWaitingActivity(parent([]), [{ id: "s1", title: "Audit" }], [])?.target).toEqual({
      kind: "harness",
      subagentId: "s1",
      name: "Audit",
    });
    expect(resolveWaitingActivity(parent([]), [{ id: "s1", title: "  " }], [])?.label).toBe(
      "Waiting on a subagent…",
    );
    expect(
      resolveWaitingActivity(
        parent([node("c1", "w1", "working"), node("c2", "w2", "waiting")], 3),
        [],
        [evals],
        awaited("c1", "c2"),
      )?.label,
    ).toBe("Waiting on 2 subagents and a background task…");
    expect(
      resolveWaitingActivity(parent([node("c1", "w1", "working")], 3), [], [], awaited("c1"))
        ?.label,
    ).toBe("Waiting on 3 subagents…");
    expect(
      resolveWaitingActivity(parent([node("c1", "idle-p", "idle", "working")], 2), [], [])?.label,
    ).toBe("Waiting…");
    expect(
      resolveWaitingActivity(parent([], undefined, "waiting"), [], [heartbeat, evals]),
    ).toMatchObject({
      label: "Waiting on Run the paired evals…",
      startedAtMs: Date.parse(evals.startedAt),
      target: { kind: "menu" },
    });
    expect(resolveWaitingActivity(parent([], undefined, "working"), [], [])).toBeNull();
    expect(
      resolveWaitingActivity(parent([], undefined, "working"), [], [heartbeat, watch]),
    ).toBeNull();
    expect(
      hasWaitingWork(resolveWaitingActivity(parent([], undefined, "working"), [], [evals])),
    ).toBe(true);
    expect(
      hasWaitingWork(
        resolveWaitingActivity(
          parent([node("c1", "w1", "working")], undefined, "working"),
          [],
          [],
          awaited("c1"),
        ),
      ),
    ).toBe(true);
    expect(
      hasWaitingWork(
        resolveWaitingActivity(
          parent([node("c1", "idle-p", "idle", "working")], 2, "waiting"),
          [],
          [],
        ),
      ),
    ).toBe(false);
    expect(resolveWaitingActivity(parent([], undefined, "idle"), [], [evals])).toBeNull();
    const watch2 = task(
      "daemon:change-request-watch:w9:https://gitlab.com/o/r/-/merge_requests/12",
      "Watch MR",
      "2026-12-14T07:00:00.000Z",
      "monitor",
    );
    expect(resolveWaitingActivity(parent([], 1), [], [heartbeat, watch])).toEqual({
      label: "Watching #7…",
      parts: ["#7"],
      startedAtMs: Date.parse(watch.startedAt),
      targets: { threadIds: [], harnessSubagentIds: [], bgItemIds: [watch.id] },
      target: { kind: "menu" },
    });
    expect(resolveWaitingActivity(parent([], 2), [], [watch2])?.label).toBe("Watching #12…");
    expect(resolveWaitingActivity(parent([], 2), [], [watch, watch2])).toMatchObject({
      label: "Watching 2 PRs…",
      startedAtMs: Date.parse(watch2.startedAt),
    });
    expect(resolveWaitingActivity(parent([], 2), [], [watch, evals])?.label).toBe(
      "Waiting on a background task and a PR…",
    );
    expect(
      resolveWaitingActivity(
        parent([], 2),
        [{ id: "s1", title: "Audit", createdAt: "2026-12-14T07:30:00.000Z" }],
        [watch],
      ),
    ).toMatchObject({
      label: "Waiting on Audit and a PR…",
      startedAtMs: Date.parse("2026-12-14T07:30:00.000Z"),
      target: { kind: "menu" },
    });
    expect(
      resolveWaitingActivity(
        parent([], 1),
        [{ id: "s1", title: "Audit", createdAt: "2026-12-14T07:30:00.000Z" }],
        [],
      )?.startedAtMs,
    ).toBe(Date.parse("2026-12-14T07:30:00.000Z"));
    const turnChild = (activeTurn?: Thread["activeTurn"]) => {
      const c = node("c1", "w1", "working");
      return {
        ...c,
        thread: { ...c.thread, lastUserMessageAt: "2026-12-13T08:00:00.000Z", activeTurn },
      };
    };
    expect(
      resolveWaitingActivity(
        parent([turnChild({ startedAt: "2026-12-14T07:59:30.000Z" } as Thread["activeTurn"])]),
        [],
        [],
        awaited("c1"),
      )?.startedAtMs,
    ).toBe(Date.parse("2026-12-14T07:59:30.000Z"));
    expect(
      resolveWaitingActivity(parent([turnChild()]), [], [], awaited("c1"))?.startedAtMs,
    ).toBeNull();
    expect(
      resolveWaitingActivity(
        parent([node("c1", "w1", "working")], undefined, "needs_input"),
        [],
        [],
        awaited("c1"),
      ),
    ).toBeNull();
  });

  it("counts a running subagent only when its parent awaits it", () => {
    const parent = (children: SidebarNode[], waitingOn: number, ownStatus: ThreadStatusKind) => {
      const base = node("p", "ren", ownStatus);
      return { ...base, parentId: null, thread: { ...base.thread, waitingOn }, children };
    };
    const lint = node("c1", "Lint pass", "working");
    const qa = node("c2", "Run QA sweep", "working");

    expect(resolveWaitingActivity(parent([lint], 0, "idle"), [], [])).toBeNull();
    expect(hasWaitingWork(resolveWaitingActivity(parent([lint], 0, "working"), [], []))).toBe(
      false,
    );
    expect(
      resolveWaitingActivity(
        parent([lint, qa], 1, "waiting"),
        [],
        [],
        [{ threadId: "c2", name: "Run QA sweep", node: qa }],
      ),
    ).toMatchObject({
      label: "Waiting on Run QA sweep…",
      targets: { threadIds: ["c2"] },
      target: { kind: "thread", threadId: "c2" },
    });
  });

  it("names the threads a snapshot waits on, hosts included, and targets only the ones it knows", () => {
    const evals = task("b1", "Run the paired evals", "2026-12-14T08:05:00.000Z");
    const known = new Map(
      [
        node("peer", "Release captain", "working"),
        node("gpu:far", "Far peer", "working"),
        node("c1", "lint child", "idle"),
      ].map((n) => [n.thread.id, n]),
    );
    const wait = (
      waitingPeers: Thread["waitingPeers"],
      children: SidebarNode[] = [],
      bg: ThreadBackgroundWorkItem[] = [],
      id = "p",
    ) => {
      const base = node(id, "ren", "waiting");
      const parent = {
        ...base,
        parentId: null,
        thread: {
          ...base.thread,
          waitingOn: (waitingPeers?.length ?? 0) + bg.length,
          waitingPeers,
        },
        children,
      };
      return resolveWaitingActivity(
        parent,
        [],
        bg,
        resolveWaitingPeers(parent, (key) => known.get(key), "mac"),
      );
    };

    expect(wait([{ agentId: "peer", title: "Old title" }])).toMatchObject({
      label: "Waiting on Release captain…",
      targets: { threadIds: ["peer"] },
      target: { kind: "thread", threadId: "peer", name: "Release captain" },
    });
    expect(wait([{ agentId: "far", title: null, serverId: "gpu" }])?.target).toMatchObject({
      threadId: "gpu:far",
    });
    expect(wait([{ agentId: "far", title: "Far peer" }], [], [], "gpu:lead")?.target).toMatchObject(
      { threadId: "gpu:far" },
    );
    expect(
      wait([{ agentId: "peer", title: null, serverId: "mac" }], [], [], "gpu:lead")?.target,
    ).toMatchObject({ threadId: "peer" });
    expect(wait([{ agentId: "gone", title: "Elsewhere" }])).toMatchObject({
      label: "Waiting on Elsewhere…",
      targets: { threadIds: [] },
      target: null,
    });
    expect(wait([{ agentId: "gone", title: null }])?.label).toBe("Waiting on a thread…");

    expect(
      wait([{ agentId: "c1", title: "lint child" }], [known.get("c1")!])?.target,
    ).toMatchObject({ threadId: "c1" });
    const running = { ...known.get("c1")!, ownStatus: "working" as const };
    expect(
      wait(
        [
          { agentId: "c1", title: null },
          { agentId: "peer", title: null },
        ],
        [running],
        [evals],
      ),
    ).toMatchObject({
      label: "Waiting on a subagent, a thread, and a background task…",
      targets: { threadIds: ["c1", "peer"], bgItemIds: ["b1"] },
      target: { kind: "menu" },
    });
    expect(wait(undefined)?.label).toBe("Waiting…");
  });

  it("handles stopConfirmKey, token/context usage thresholds, same-worktree filtering, and formatters", () => {
    const bg = {
      ...task("bg1", "flake-patrol-1h", "2026-12-14T08:00:00.000Z", "heartbeat"),
      canStop: true,
      stopToken: "tok-1",
    } as ThreadBackgroundWorkItem;
    expect(stopConfirmKey({ ...bg })).toBe(stopConfirmKey(bg));
    expect(stopConfirmKey({ ...bg, stopToken: "tok-2" })).not.toBe(stopConfirmKey(bg));
    expect(formatStopConfirmLabel(bg)).toBe("Confirm stop flake-patrol-1h");

    expect([
      formatTokenCount(850),
      formatTokenCount(1_500),
      formatTokenCount(327_210),
      formatTokenCount(1_048_576),
    ]).toEqual(["850", "1.5k", "327k", "1.0M"]);
    expect(
      resolveContextUsage({ contextWindowMaxTokens: 0, contextWindowUsedTokens: 10 }),
    ).toBeNull();
    expect(
      resolveContextUsage({ contextWindowUsedTokens: 149_200, contextWindowMaxTokens: 200_000 })
        ?.tone,
    ).toBe("normal");
    expect(
      resolveContextUsage({ contextWindowUsedTokens: 150_000, contextWindowMaxTokens: 200_000 })
        ?.tone,
    ).toBe("warn");
    expect(
      resolveContextUsage({ contextWindowUsedTokens: 180_000, contextWindowMaxTokens: 200_000 })
        ?.tone,
    ).toBe("danger");
    expect(
      resolveContextUsage({ contextWindowUsedTokens: 250_000, contextWindowMaxTokens: 200_000 })
        ?.percent,
    ).toBe(100);

    const top = (
      id: string,
      workspaceId: string,
      status: ThreadStatusKind,
      at: string,
    ): SidebarNode => ({
      ...node(id, id, status, status, at),
      parentId: null,
      thread: { id, title: id, workspaceId, provider: "codex", model: "gpt-6.3-astra" } as Thread,
    });
    const nodes = [
      top("self", "w1", "working", "2026-12-14T08:00:00Z"),
      top("b", "w1", "idle", "2026-12-14T07:00:00Z"),
      top("a", "w1", "finished", "2026-12-14T06:00:00Z"),
      top("other", "w2", "working", "2026-12-14T08:00:00Z"),
    ];
    expect(
      selectSameWorktreeThreads(
        new Set(["self"]),
        { id: "w1", workspaceKind: "worktree" },
        nodes,
      ).map((n) => n.thread.id),
    ).toEqual(["a", "b"]);
    expect(
      selectSameWorktreeThreads(new Set(["self"]), { id: "w1", workspaceKind: "checkout" }, nodes),
    ).toEqual([]);

    expect(formatBgWorkDetail(task("b", "watch", "", "heartbeat"))).toBe("Heartbeat");
    expect(
      formatBgWorkAge("2026-12-15T11:42:00.000Z", Date.parse("2026-12-15T12:00:00.000Z")),
    ).toBe("18m");
    expect([
      activeHarnessSubagentLabel("completed"),
      activeHarnessSubagentLabel("running"),
      harnessSubagentStatusSentence("failed"),
      harnessSubagentStatusSentence("canceled"),
    ]).toEqual([null, "working", "Failed", "Canceled"]);
  });

  it("counts swarm waits separately and sends mixed activity to the menu", () => {
    const owner = node("p", "owner", "waiting");
    const swarm = task("daemon:swarm:one", "Cache", undefined, "monitor");
    const workflow = task("daemon:workflow:one", "Review", undefined, "monitor");
    const single = resolveWaitingActivity(owner, [], [swarm]);
    expect(single?.target).toEqual({ kind: "swarm", runId: "one", name: "Cache" });
    expect(formatBgWorkDetail(swarm)).toBe("Swarm");
    expect(resolveWaitingActivity(owner, [], [workflow, swarm])).toMatchObject({
      parts: ["a workflow", "a swarm"],
      target: { kind: "menu" },
    });
    expect(
      resolveWaitingActivity(owner, [], [swarm, { ...swarm, id: "daemon:swarm:two" }])?.parts,
    ).toEqual(["2 swarms"]);
    expect(
      withRunningCommands(single, [
        { key: "cmd", command: "test", rawCommand: "test", startedAtMs: null },
      ]),
    ).toMatchObject({ parts: ["a swarm", "1 command"], target: { kind: "menu" } });
  });

  it("distinguishes run monitors from other background work", () => {
    const kinds = [
      task("hb", "patrol", undefined, "Heartbeat"),
      task("cron", "nightly", undefined, "cron"),
      task("sh", "pnpm test", undefined, "Shell"),
      { ...task("cmd", "tail logs", undefined, "custom"), command: "tail -f app.log" },
      { ...task("blank", "watch", undefined, "custom"), command: "   " },
      task("daemon:workflow:one", "Review changes", undefined, "monitor"),
      task("daemon:swarm:one", "Cache", undefined, "monitor"),
      task("mon", "Watch deploy", undefined, "monitor"),
      task("timer", "Sleep 5m", undefined, "timer"),
    ].map((item) => backgroundWorkIconKind(item));
    expect(kinds).toEqual([
      "heartbeat",
      "heartbeat",
      "terminal",
      "terminal",
      "wait",
      "workflow",
      "swarm",
      "wait",
      "wait",
    ]);
  });

  it("combines in-flight turn commands into waiting activity only when waiting work exists", () => {
    const cmd1 = {
      key: "call:c1",
      command: "pnpm run test:daemon --all",
      rawCommand: "cd /w && pnpm run test:daemon --all",
      startedAtMs: 1_000,
    };
    const cmd2 = {
      key: "call:c2",
      command: "pnpm run lint",
      rawCommand: "pnpm run lint",
      startedAtMs: 2_000,
    };
    expect(withRunningCommands(null, [cmd1])).toBeNull();
    const base = {
      label: "Waiting on v0224 review…",
      parts: ["v0224 review"],
      startedAtMs: 1_500,
      targets: { threadIds: ["t1"], harnessSubagentIds: [], bgItemIds: [] },
      target: { kind: "thread" as const, threadId: "t1", name: "v0224 review" },
    };
    expect(withRunningCommands(base, [])).toBe(base);
    expect(withRunningCommands(base, [cmd1])).toEqual({
      label: "Waiting on v0224 review and 1 command…",
      parts: ["v0224 review", "1 command"],
      startedAtMs: 1_000,
      targets: { ...base.targets, commands: [cmd1] },
      target: { kind: "menu" },
    });
    const multi = {
      label: "Waiting on 2 subagents and a background task…",
      parts: ["2 subagents", "a background task"],
      startedAtMs: null,
      targets: { threadIds: ["t1", "t2"], harnessSubagentIds: [], bgItemIds: ["b1"] },
      target: { kind: "menu" as const },
    };
    expect(withRunningCommands(multi, [cmd1, cmd2])?.label).toBe(
      "Waiting on 2 subagents, a background task, and 2 commands…",
    );
    const withAndInName = {
      label: "Waiting on Build and test…",
      parts: ["Build and test"],
      startedAtMs: null,
      targets: { threadIds: [], harnessSubagentIds: ["s1"], bgItemIds: [] },
      target: { kind: "harness" as const, subagentId: "s1", name: "Build and test" },
    };
    expect(withRunningCommands(withAndInName, [cmd1])?.label).toBe(
      "Waiting on Build and test and 1 command…",
    );
  });

  it("returns dialog from waitingPopupRole when commands or non-stoppable background tasks are present", () => {
    const stoppable = { ...task("b1", "shell", undefined, "shell"), canStop: true };
    const nonStoppable = { ...task("b2", "wait", undefined, "timer"), canStop: false };
    const cmd = {
      key: "call:c1",
      command: "pnpm test",
      rawCommand: "pnpm test",
      startedAtMs: 1_000,
    };
    expect(waitingPopupRole({ hasThreads: true, tasks: [], stopError: null })).toBe("menu");
    expect(waitingPopupRole({ hasThreads: false, tasks: [stoppable], stopError: null })).toBe(
      "menu",
    );
    expect(waitingPopupRole({ hasThreads: true, tasks: [nonStoppable], stopError: null })).toBe(
      "dialog",
    );
    expect(
      waitingPopupRole({ hasThreads: true, tasks: [stoppable], commands: [cmd], stopError: null }),
    ).toBe("dialog");
    expect(waitingPopupRole({ hasThreads: false, tasks: [], stopError: null })).toBe("dialog");
  });

  it("localizes waiting activity and appended commands consistently without mixing locales", async () => {
    const cmd = {
      key: "call:c1",
      command: "pnpm test",
      rawCommand: "pnpm test",
      startedAtMs: 1_000,
    };
    const watch = task(
      "daemon:change-request-watch:w1:https://github.com/o/r/pull/7",
      "Watch PR",
      "2026-12-14T08:00:00.000Z",
      "monitor",
    );
    const evals = task("bg-1", "Run evals", "2026-12-14T08:30:00.000Z");
    const rootNode = (): SidebarNode => {
      const base = node("p", "ren", "waiting");
      return { ...base, parentId: null, thread: { ...base.thread, waitingOn: 2 }, children: [] };
    };

    const english = resolveWaitingActivity(rootNode(), [], [watch, evals]);
    const englishWithCmd = withRunningCommands(english, [cmd]);
    expect(english?.label).toBe("Waiting on a background task and a PR…");
    expect(englishWithCmd?.label).toBe("Waiting on a background task, a PR, and 1 command…");

    try {
      const switched = await setLocale("en-XA");
      expect(switched.ok).toBe(true);
      const pseudo = resolveWaitingActivity(rootNode(), [], [watch, evals]);
      const pseudoWithCmd = withRunningCommands(pseudo, [cmd]);
      expect(pseudo?.label).not.toBe(english?.label);
      expect(pseudoWithCmd?.label).not.toBe(englishWithCmd?.label);
      expect(pseudo?.label).not.toContain("a background task");
      expect(pseudoWithCmd?.label).not.toContain("a background task");
      expect(pseudoWithCmd?.label).not.toContain("1 command");
    } finally {
      await setLocale("en");
    }
  });
});
