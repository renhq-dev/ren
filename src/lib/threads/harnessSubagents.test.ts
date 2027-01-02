import { fakeRoutedClient } from "../../test/fakeDaemon";
import { createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../daemon/domain";
import { selectRunningHarnessSubagents } from "./activeWork";
import type { HarnessSubagentInfo, DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { createSubagentTimeline } from "./subagentTimeline";
import {
  createHarnessSubagentStore,
  createHarnessSubagentTracker,
  findInvokedSubagent,
  formatCompactSubagentModelLabel,
  formatHarnessSubagentModelLabel,
  matchInvokedSubagent,
  selectHarnessSubagents,
  selectThreadIdsWithRunningSubagents,
  sortHarnessSubagents,
  type HarnessSubagentsByThread,
} from "./harnessSubagents";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { buildSidebarSections } from "../sidebar/sidebar";
import { makeThread } from "../../test/builders";
import { must } from "../../test/assert";

const sub = (id: string, status: HarnessSubagentInfo["status"]): HarnessSubagentInfo => ({
  id,
  harnessId: "claude",
  model: null,
  title: id,
  subtitle: null,
  status,
  cwd: null,
  createdAt: "2026-12-14T06:00:00.000Z",
});
type Lifecycle = NonNullable<Parameters<RoutedRenDaemonClient["subscribeHarnessSubagents"]>[2]>;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setupTracker(initial: HarnessSubagentsByThread = new Map()) {
  let current = initial;
  const requests: string[] = [];
  const settle = new Map<
    string,
    { resolve: (subs: HarnessSubagentInfo[]) => void; reject: (err: Error) => void }
  >();
  const tracker = createHarnessSubagentTracker({
    initial,
    list: (agentId) => (
      requests.push(agentId),
      new Promise((resolve, reject) => settle.set(agentId, { resolve, reject }))
    ),
    onChange: (next) => {
      current = next;
    },
  });
  const statuses = (threads: Thread[]) =>
    Object.fromEntries(
      buildSidebarSections(threads, [], DEFAULT_SIDEBAR_STATE, {
        waitingThreadIds: selectThreadIdsWithRunningSubagents(threads, current),
      }).inbox.map((n) => [n.thread.id, n.effectiveStatus]),
    );
  return { tracker, requests, settle, statuses, current: () => current };
}

describe("harnessSubagentTracker & selection", () => {
  it("tracks running subagents into sidebar status, keeps needs_input/error/closed precedence, and replays in-flight completions", async () => {
    const { tracker, settle, requests, statuses, current } = setupTracker();
    const threads = [
      makeThread("idle"),
      makeThread("unread", { requiresAttention: true, attentionReason: "finished" }),
      makeThread("blocked", { requiresAttention: true, attentionReason: "permission" }),
      makeThread("failed", { status: "error" }),
      makeThread("closed", { status: "closed" }),
    ];
    tracker.sync(["idle", "unread"]);
    tracker.sync(["idle"]);
    tracker.apply({ kind: "upsert", parentThreadId: "idle", subagent: sub("s1", "completed") });
    settle.get("idle")!.resolve([sub("s1", "running")]);
    settle.get("unread")!.resolve([sub("s2", "running")]);
    await flush();
    expect(requests).toEqual(["idle", "unread"]);
    expect(current().get("idle")).toEqual([sub("s1", "completed")]);

    for (const id of ["blocked", "failed", "closed"])
      tracker.apply({ kind: "upsert", parentThreadId: id, subagent: sub("s", "running") });
    expect(statuses(threads)).toEqual({
      idle: "idle",
      unread: "waiting",
      blocked: "needs_input",
      failed: "failed",
      closed: "idle",
    });
    tracker.apply({ kind: "remove", parentThreadId: "unread", subagentId: "s2" });
    expect(statuses(threads).unread).toBe("finished");
  });

  it("forgets removed parents, ignores their late snapshots and reloads them on return", async () => {
    const { tracker, requests, settle, current } = setupTracker(
      new Map([
        ["gone", [sub("a", "running")]],
        ["closed", [sub("b", "completed")]],
      ]),
    );
    tracker.sync(["gone"]);
    const first = must(settle.get("gone"));
    tracker.retain(new Map([["closed", makeThread("closed", { status: "closed" })]]));
    expect([...current().keys()]).toEqual(["closed"]);
    first.resolve([sub("stale", "running")]);
    await flush();
    expect(current().has("gone")).toBe(false);
    tracker.sync(["gone"]);
    expect(requests).toEqual(["gone", "gone"]);
    must(settle.get("gone")).resolve([sub("fresh", "completed")]);
    await flush();
    expect(current().get("gone")).toEqual([sub("fresh", "completed")]);
  });

  it("retries failed snapshots, sorts running before settled newest-first, and hides running state on closed threads", async () => {
    const stale = new Map([
      ["ended", [sub("s1", "running")]],
      ["unknown", [sub("s2", "running")]],
    ]);
    const { tracker, settle, requests, current } = setupTracker(stale);
    tracker.sync(["ended", "unknown"]);
    settle.get("ended")!.resolve([sub("s1", "completed")]);
    settle.get("unknown")!.reject(new Error("offline"));
    await flush();
    tracker.sync(["ended", "unknown"]);
    expect(requests).toEqual(["ended", "unknown", "unknown"]);
    settle.get("unknown")!.resolve([]);
    await flush();
    expect(current().has("unknown")).toBe(false);

    const byThread = new Map([["p", [sub("stuck", "running"), sub("done", "completed")]]]);
    expect(
      selectHarnessSubagents(makeThread("p", { status: "closed" }), byThread).map((s) => s.id),
    ).toEqual(["done"]);
    expect(selectRunningHarnessSubagents([sub("done", "completed")])).toEqual([]);
    const at = (id: string, status: HarnessSubagentInfo["status"], m: number) => ({
      ...sub(id, status),
      createdAt: `2026-12-14T06:0${m}:00.000Z`,
    });
    expect(
      sortHarnessSubagents([
        at("old", "completed", 1),
        at("r1", "running", 2),
        at("r2", "running", 4),
      ]).map((s) => s.id),
    ).toEqual(["r2", "r1", "old"]);
    expect(
      sortHarnessSubagents([
        at("r1", "running", 2),
        at("r2", "failed", 4),
        at("tie-b", "running", 3),
        at("tie-a", "failed", 3),
      ]).map((s) => s.id),
    ).toEqual(["r2", "tie-a", "tie-b", "r1"]);
  });
});

describe("createHarnessSubagentStore", () => {
  it("loads closed threads on open, surfaces subscription failures in timeline inspector, and recovers on retry", async () => {
    const readies: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    let lifecycle!: Lifecycle;
    const fetched = vi.fn(async () => ({
      requestId: "r",
      parentAgentId: "a",
      subagentId: "a-done",
      provider: "claude",
      direction: "tail",
      epoch: "e1",
      startCursor: null,
      endCursor: null,
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
      hasOlder: false,
      hasNewer: false,
      rows: [],
      error: null,
    }));
    const client = fakeRoutedClient({
      listHarnessSubagents: async (id: string) => [sub(`${id}-done`, "completed")],
      subscribeHarnessSubagents: (_apply: unknown, _timeline: unknown, events: Lifecycle) => (
        (lifecycle = events),
        {
          ready: new Promise<void>((resolve, reject) => readies.push({ resolve, reject })),
          release: () => {},
        }
      ),
      fetchHarnessSubagentTimeline: fetched,
    });
    const reconnect = vi.fn();

    await createRoot(async (dispose) => {
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const [activeId, setActiveId] = createSignal("a");
      const [extraId, setExtraId] = createSignal<string | null>(null);
      const store = createHarnessSubagentStore({
        client: () => client,
        clientEpoch: () => 1,
        connState,
        threads: () => [
          makeThread("a"),
          makeThread("shut", { status: "closed" }),
          makeThread("peeked", { status: "closed" }),
        ],
        activeThreadId: activeId,
        extraThreadId: extraId,
        reconnect,
      });
      await flush();
      must(readies[0]).resolve();
      setActiveId("shut");
      setExtraId("peeked");
      await flush();
      expect(store.forThread("shut").map((s) => s.id)).toEqual(["shut-done"]);
      expect(store.forThread("peeked").map((s) => s.id)).toEqual(["peeked-done"]);

      lifecycle.onFailed(null);
      const { timeline, disposeTimeline } = createRoot((disposeTimeline) => ({
        disposeTimeline,
        timeline: createSubagentTimeline({
          client: () => client,
          subscription: () => store.subscription("a"),
          recover: store.recover,
          parentThreadId: () => "a",
          subagentId: () => "a-done",
          onTimeline: store.onTimeline,
        }),
      }));
      await flush();
      expect(timeline()!.state().error).toBe("Couldn't load this subagent.");
      timeline()!.refresh();
      await flush();
      must(readies[1]).resolve();
      await flush();
      expect([fetched.mock.calls.length, timeline()!.state().loaded]).toEqual([1, true]);
      setConnState("error");
      await flush();
      timeline()!.refresh();
      expect(reconnect).toHaveBeenCalledOnce();
      disposeTimeline();
      dispose();
    });
  });

  it("keeps one subscription and its subagents through a reconnect, and relists each host once it is restored", async () => {
    let lifecycle!: Lifecycle;
    let status: HarnessSubagentInfo["status"] = "running";
    const release = vi.fn();
    const subscribe = vi.fn((_apply: unknown, _timeline: unknown, events: Lifecycle) => {
      lifecycle = events;
      return { ready: Promise.resolve(), release };
    });
    const list = vi.fn(async (id: string) => [sub(`${id}-s`, status)]);
    const client = fakeRoutedClient({
      listHarnessSubagents: list,
      subscribeHarnessSubagents: subscribe,
    });
    await createRoot(async (dispose) => {
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const store = createHarnessSubagentStore({
        client: () => client,
        clientEpoch: () => 1,
        connState,
        threads: () => [makeThread("a"), makeThread("srv_gpu:b")],
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      });
      const refreshed: string[] = [];
      store.onTimeline((event) => refreshed.push(event.subagentId));
      await flush();
      expect([...store.runningThreadIds()]).toEqual(["a", "srv_gpu:b"]);

      setConnState("reconnecting");
      await flush();
      expect([[...store.runningThreadIds()], store.subscription("a")]).toEqual([
        ["a", "srv_gpu:b"],
        "pending",
      ]);
      status = "completed";
      list.mockClear();
      setConnState("connected");
      lifecycle.onRestored(null);
      await flush();
      expect([store.subscription("a"), store.subscription("srv_gpu:b")]).toEqual([
        "ready",
        "pending",
      ]);
      await flush();
      expect([list.mock.calls, [...store.runningThreadIds()]]).toEqual([[["a"]], ["srv_gpu:b"]]);
      lifecycle.onRestored("srv_gpu");
      await flush();
      expect([store.subscription("srv_gpu:b"), store.runningThreadIds().size]).toEqual([
        "ready",
        0,
      ]);
      expect(refreshed).toEqual([]);

      lifecycle.onRestored("srv_gpu");
      expect(refreshed).toEqual(["srv_gpu:b-s"]);
      expect([subscribe.mock.calls.length, release.mock.calls.length]).toEqual([1, 0]);

      lifecycle.onFailed("srv_gpu");
      await flush();
      expect([store.subscription("a"), store.subscription("srv_gpu:b")]).toEqual([
        "ready",
        "failed",
      ]);
      list.mockClear();
      lifecycle.onRestored("srv_gpu");
      await flush();
      expect([store.subscription("srv_gpu:b"), list.mock.calls]).toEqual([
        "ready",
        [["srv_gpu:b"]],
      ]);
      lifecycle.onFailed(null);
      await flush();
      expect([store.subscription("a"), store.subscription("srv_gpu:b")]).toEqual([
        "failed",
        "failed",
      ]);
      lifecycle.onRestored(null);
      await flush();
      expect([store.subscription("a"), store.subscription("srv_gpu:b")]).toEqual([
        "ready",
        "ready",
      ]);
      expect([subscribe.mock.calls.length, release.mock.calls.length]).toEqual([1, 0]);
      dispose();
    });
  });

  it("recovers without a retry when the first subscription failed and a later connection restores it", async () => {
    let lifecycle!: Lifecycle;
    const client = fakeRoutedClient({
      listHarnessSubagents: async (id: string) => [sub(`${id}-s`, "running")],
      subscribeHarnessSubagents: (_apply: unknown, _timeline: unknown, events: Lifecycle) => (
        (lifecycle = events),
        { ready: Promise.reject(new Error("timed out")), release: () => {} }
      ),
    });
    await createRoot(async (dispose) => {
      const store = createHarnessSubagentStore({
        client: () => client,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads: () => [makeThread("a")],
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      });
      await flush();
      expect(store.subscription("a")).toBe("failed");
      lifecycle.onRestored(null);
      await flush();
      expect([store.subscription("a"), [...store.runningThreadIds()]]).toEqual(["ready", ["a"]]);
      dispose();
    });
  });

  it("matches native Antigravity subsessions by child session, then tool call, and nothing else", () => {
    const native = (detail: Record<string, unknown>, callId: string) =>
      ({
        key: "k",
        type: "tool_call",
        name: "invoke_subagent",
        status: "running",
        callId,
        detail: { type: "sub_agent", log: "", ...detail },
      }) satisfies Parameters<typeof matchInvokedSubagent>[0];
    const subs = [
      { ...sub("conv-1", "running"), title: "Check hello.txt", toolCallId: "call_inv_1" },
      { ...sub("conv-2", "completed"), title: "Check hello.txt", toolCallId: null },
      { ...sub("disk-3", "running"), title: "Auditor", toolCallId: null },
    ];
    expect(
      matchInvokedSubagent(
        native(
          { subAgentType: "Code Scout", description: "Check hello.txt", childSessionId: "conv-2" },
          "call_inv_1",
        ),
        subs,
      ),
    ).toBe("conv-2");
    expect(
      matchInvokedSubagent(
        native(
          {
            subAgentType: "Code Scout",
            description: "Check hello.txt",
            childSessionId: "conv-missing",
          },
          "call_inv_1",
        ),
        subs,
      ),
    ).toBe("conv-1");
    expect(
      matchInvokedSubagent(native({ description: "Check hello.txt" }, "call_unknown"), subs),
    ).toBeNull();
    const agentCall = (callId: string, detail: Record<string, unknown> = {}) =>
      ({
        key: "k",
        type: "tool_call",
        name: "Agent",
        status: "running",
        callId,
        detail: {
          type: "sub_agent",
          subAgentType: "Explore",
          description: "Audit lanes",
          ...detail,
        },
      }) satisfies Parameters<typeof matchInvokedSubagent>[0];
    expect(matchInvokedSubagent(agentCall("call_inv_1"), subs)).toBe("conv-1");
    expect(matchInvokedSubagent(agentCall("toolu_x", { childSessionId: "conv-2" }), subs)).toBe(
      "conv-2",
    );
    expect(matchInvokedSubagent(agentCall("toolu_x"), subs)).toBeNull();
    const plain = {
      key: "k",
      type: "tool_call",
      name: "invoke_subagent",
      status: "completed",
      callId: "call_unknown",
      detail: { type: "plain_text", label: "Auditor", text: "Role: Auditor\n\nAudit lanes" },
    } satisfies Parameters<typeof matchInvokedSubagent>[0];
    expect(matchInvokedSubagent(plain, subs)).toBeNull();
    expect(matchInvokedSubagent({ ...plain, callId: "call_inv_1" }, subs)).toBe("conv-1");
    expect(
      matchInvokedSubagent({ ...plain, name: "Agent", callId: "call_inv_1" }, subs),
    ).toBeNull();
    expect(
      findInvokedSubagent(agentCall("call_inv_1"), [
        { ...must(subs[0]), harnessId: "claude", model: "claude-haiku-4-5" },
      ]),
    ).toMatchObject({ id: "conv-1", harnessId: "claude", model: "claude-haiku-4-5" });
  });

  it("formats native subagent model labels from catalog, parent account fallback, and raw model fallback", () => {
    const catalog = [
      {
        harnessId: "claude",
        label: "Claude Code",
        models: [{ id: "claude-haiku-4-5", label: "Haiku 4.5", reasoningOptions: [] }],
        permissions: [],
      },
      {
        harnessId: "antigravity",
        label: "Antigravity",
        models: [{ id: "gemini-4-neon", label: "Gemini Neon", reasoningOptions: [] }],
        permissions: [],
      },
    ];
    const parents = new Map([["claude-work", "claude"]]);
    expect(
      formatHarnessSubagentModelLabel({ harnessId: "claude", model: "claude-haiku-4-5" }, catalog),
    ).toBe("Haiku 4.5");
    expect(
      formatHarnessSubagentModelLabel(
        { harnessId: "claude-work", model: "claude-haiku-4-5" },
        catalog,
        parents,
      ),
    ).toBe("Haiku 4.5");
    expect(
      formatHarnessSubagentModelLabel(
        { harnessId: "antigravity", model: "gemini-4-neon-high" },
        catalog,
      ),
    ).toBe("Gemini Neon");
    expect(
      formatHarnessSubagentModelLabel(
        { harnessId: "omp", model: "anthropic/claude-sonnet-4-5" },
        catalog,
      ),
    ).toBe("claude-sonnet-4-5");
    expect(
      formatHarnessSubagentModelLabel({ harnessId: "claude", model: null }, catalog),
    ).toBeNull();
  });

  it("compacts raw Claude slugs and brand-prefixed labels for narrow sidebar rows", () => {
    expect(formatCompactSubagentModelLabel("claude-opus-4-6")).toBe("Opus 4.6");
    expect(formatCompactSubagentModelLabel("claude-opus-4-6-extended-context-preview")).toBe(
      "Opus 4.6",
    );
    expect(formatCompactSubagentModelLabel("claude-sonnet-4-5-20250929")).toBe("Sonnet 4.5");
    expect(formatCompactSubagentModelLabel("claude-sonnet-4-20250514")).toBe("Sonnet 4");
    expect(formatCompactSubagentModelLabel("claude-opus-4-20250514")).toBe("Opus 4");
    expect(formatCompactSubagentModelLabel("Claude Sonnet 4.6")).toBe("Sonnet 4.6");
    expect(formatCompactSubagentModelLabel("GPT-5.4")).toBe("GPT-5.4");
  });
});
