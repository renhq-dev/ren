import { createRenderEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenAgentQueueItem } from "@ren/client";
import { createOptimisticStore, queueNotFoundError } from "./optimistic";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import type { DaemonConnState } from "../daemon/daemon";
import { createThreadQueue, keyQueueAttachments, type ThreadQueueSource } from "./threadQueue";
import { must } from "../../test/assert";

const item = (id: string, provider?: string, modeId?: string): RenAgentQueueItem => ({
  id,
  seq: 1,
  enqueuedAt: "2026-12-14T00:00:00.000Z",
  text: id,
  sender: { kind: "user" },
  held: false,
  state: "queued",
  ...(provider ? { providerSwitch: { provider, ...(modeId ? { modeId } : {}) } } : {}),
});
let dispose = () => {};
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

function setup() {
  const listeners = new Map<string, (state: { items: RenAgentQueueItem[] }) => void>();
  const subscribes = vi.fn();
  const rpc = { promote: vi.fn(), withdraw: vi.fn() };
  const calls = { onEdit: vi.fn(), onError: vi.fn(), onEngage: vi.fn() };
  const client = fakeRoutedClient({
    agents: {
      ref: (id: string) => ({
        queue: {
          promote: (messageId: string, behavior: string) => rpc.promote(id, messageId, behavior),
          withdraw: (messageId: string) => rpc.withdraw(id, messageId),
          subscribe: (l: (s: { items: RenAgentQueueItem[] }) => void) => (
            subscribes(id),
            listeners.set(id, l),
            () => listeners.delete(id)
          ),
        },
      }),
    },
  });
  const out = createRoot((d) => {
    dispose = d;
    const [clientEpoch, setEpoch] = createSignal(1);
    const [agentId, setAgentId] = createSignal<string | null>("a");
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const [upcoming, setUpcoming] = createSignal<ThreadQueueSource | null>(null);
    const optimistic = createOptimisticStore();
    const queue = createThreadQueue({
      client: () => client,
      clientEpoch,
      connState,
      threadId: agentId,
      upcoming,
      optimistic,
      running: () => false,
      ...calls,
    });
    const frames: [string | null, boolean][] = [];
    createRenderEffect(
      () => [agentId(), queue.animateIn()] as const,
      ([id, animate]) => {
        frames.push([id, animate]);
      },
    );
    const wrap =
      <T>(setter: (v: T) => void) =>
      (v: T) => {
        setter(v);
        flush();
      };
    return {
      queue,
      frames,
      optimistic,
      rpc,
      calls,
      push: (id: string, ...items: RenAgentQueueItem[]) => {
        listeners.get(id)!({ items });
        flush();
      },
      ids: () => queue.items().map((it) => it.id),
      listeners,
      subscribes,
      setEpoch: wrap(setEpoch),
      setAgentId: wrap(setAgentId),
      setConnState: wrap(setConnState),
      load: (threadId: string) => {
        setUpcoming({ threadId, client, clientEpoch: 1 });
        flush();
      },
      land: (id: string) => {
        setAgentId(id);
        setUpcoming(null);
        flush();
      },
    };
  });
  flush();
  return out;
}

describe("createThreadQueue", () => {
  it("resets animation on the first frame of a switch and reuses empty queues", () => {
    const { queue, frames, push, setAgentId, optimistic } = setup();
    const empty = queue.items();
    push("a");
    push("a", item("first"));
    expect(queue.animateIn()).toBe(true);
    frames.length = 0;
    setAgentId("b");
    expect(frames).toEqual([["b", false]]);
    expect(queue.items()).toBe(empty);
    optimistic.dispose();
  });

  it("tracks queued switches across optimistic send/ack/echo/remove, isolates per thread, and stabilizes row references", async () => {
    const { queue, optimistic, push, ids, setAgentId, setConnState, listeners, rpc } = setup();
    push("a", item("s1", "codex", "auto"));
    const firstRow = queue.items()[0];
    optimistic.startQueue({
      id: "s2",
      threadId: "a",
      text: "go",
      providerSwitch: { provider: "claude", modeId: "default" },
    });
    flush();
    expect([queue.queuedSwitch(), queue.isPending("s2")]).toEqual([
      { provider: "claude", modeId: "default" },
      true,
    ]);

    push("a", item("s1", "codex", "auto"), item("s2", "claude", "plan"));
    expect([queue.items()[0] === firstRow, queue.queuedSwitch(), queue.isPending("s2")]).toEqual([
      true,
      { provider: "claude", modeId: "plan" },
      false,
    ]);

    setAgentId("b");
    expect([ids(), queue.queuedSwitch()]).toEqual([[], null]);
    setAgentId("a");
    expect(ids()).toEqual(["s1", "s2"]);

    rpc.withdraw.mockResolvedValue({ withdrawn: true, item: item("s2") });
    await queue.withdraw("s2");
    flush();
    setConnState("reconnecting");
    expect([listeners.size, ids(), queue.queuedSwitch()]).toEqual([
      1,
      ["s1"],
      { provider: "codex", modeId: "auto" },
    ]);
    optimistic.dispose();
  });

  it("loads the next thread's queue behind the shown one and hands it over without resubscribing or animating", () => {
    const { queue, optimistic, push, ids, load, land, subscribes, listeners } = setup();
    push("a", item("a1"));
    load("b");
    expect([[...listeners.keys()], ids()]).toEqual([["b"], ["a1"]]);
    push("b");
    push("b", item("b1"));
    expect([ids(), queue.animateIn()]).toEqual([["a1"], false]);
    land("b");
    expect([ids(), subscribes.mock.calls.flat(), queue.animateIn()]).toEqual([
      ["b1"],
      ["a", "b"],
      false,
    ]);
    optimistic.dispose();
  });

  it("holds direct-switch receipt until queue confirms or clears, and masks items being sent now across dispatching echoes", () => {
    vi.useFakeTimers();
    const { queue, optimistic, push, ids, setAgentId } = setup();
    push("a", item("m1"));
    const queuedSwitch = {
      id: "s1",
      threadId: "a",
      text: "go",
      providerSwitch: { provider: "codex", modeId: "auto" },
    };
    optimistic.startQueue(queuedSwitch);
    optimistic.ackQueue(queuedSwitch);
    setAgentId("b");
    vi.advanceTimersByTime(60_000);
    setAgentId("a");
    expect(queue.queuedSwitch()).toEqual({ provider: "codex", modeId: "auto" });
    push("a", item("m1"), item("s1", "codex", "auto"));
    expect(queue.isPending("s1")).toBe(false);

    const handoff = optimistic.startSendNow({
      threadId: "a",
      item: item("m1"),
      delayMs: 0,
      startWorking: false,
    });
    handoff.settle({
      kind: "result",
      result: { promoted: true, dispatchedIds: ["m1"] },
      serverItemState: "queued",
    });
    flush();
    push("a", { ...item("m1"), state: "dispatching" });
    expect([ids(), optimistic.messagesFor("a").length]).toEqual([[], 1]);
    push("a", { ...item("m1"), state: "queued", held: true });
    expect([ids(), must(queue.items()[0]).held, optimistic.messagesFor("a").length]).toEqual([
      ["m1"],
      true,
      0,
    ]);
    optimistic.dispose();
  });

  it("sends a queued message now, engages its thread, and hands the row back with the error when it is gone", async () => {
    const { queue, optimistic, push, ids, rpc, calls } = setup();
    push("a", item("m1"));
    const sent = Promise.withResolvers<unknown>();
    rpc.promote.mockReturnValueOnce(sent.promise);
    const sending = queue.sendNow(must(queue.items()[0]));
    flush();
    void queue.sendNow(item("m1"));
    void queue.withdraw("m1");
    expect([rpc.promote.mock.calls, rpc.withdraw.mock.calls]).toEqual([[["a", "m1", "steer"]], []]);
    expect([
      ids(),
      queue.actionFor("m1"),
      queue.intents.get("m1"),
      calls.onEngage.mock.calls,
    ]).toEqual([[], "sendNow", "launch", [["a"]]]);

    sent.resolve({ promoted: false, reason: "not_found" });
    await sending;
    flush();
    expect([ids(), queue.actionFor("m1"), queue.intents.size]).toEqual([["m1"], null, 0]);
    expect(calls.onError.mock.calls).toEqual([["a", queueNotFoundError()]]);

    rpc.promote.mockRejectedValueOnce(new Error("offline"));
    await queue.sendNow(must(queue.items()[0]));
    flush();
    expect([ids(), calls.onError.mock.lastCall]).toEqual([["m1"], ["a", "offline"]]);
    optimistic.dispose();
  });

  it("returns an edited message to the thread it came from, and drops a removed one", async () => {
    const { queue, optimistic, push, ids, rpc, calls, setAgentId } = setup();
    push("a", item("m1"), item("m2"), item("s1", "codex"));
    await queue.editItem(must(queue.items()[2]));
    expect(rpc.withdraw).not.toHaveBeenCalled();

    const withdrawn = Promise.withResolvers<unknown>();
    rpc.withdraw.mockReturnValueOnce(withdrawn.promise);
    const editing = queue.editItem(must(queue.items()[0]));
    flush();
    expect([queue.actionFor("m1"), queue.intents.get("m1")]).toEqual(["edit", "withdraw"]);
    setAgentId("b");
    expect(queue.actionFor("m1")).toBeNull();
    withdrawn.resolve({ withdrawn: true, item: item("m1") });
    await editing;
    flush();
    expect(calls.onEdit.mock.calls).toEqual([["a", item("m1")]]);
    setAgentId("a");
    expect(ids()).toEqual(["m2", "s1"]);

    rpc.withdraw.mockResolvedValueOnce({ withdrawn: true, item: item("m2") });
    await queue.withdraw("m2");
    flush();
    expect([ids(), calls.onEdit.mock.calls.length]).toEqual([["s1"], 1]);
    optimistic.dispose();
  });

  it("rejects stale actions after dispatch, removal or a switch and ignores unconfirmed rows", async () => {
    const { queue, optimistic, rpc, push, load, land } = setup();
    const row = item("m1");
    const act = async () => {
      await queue.editItem(row);
      await queue.withdraw(row.id);
      await queue.sendNow(row);
    };
    push("a", { ...row, state: "dispatching" });
    await act();
    push("a");
    await act();
    optimistic.startQueue({ id: row.id, threadId: "a", text: row.text });
    await act();
    push("a", row);
    load("b");
    await act();
    land("b");
    await act();
    expect(rpc.withdraw).not.toHaveBeenCalled();
    expect(rpc.promote).not.toHaveBeenCalled();
    optimistic.dispose();
  });

  it("keeps a withdrawal locked across navigation and reconnect until its receipt arrives", async () => {
    const { queue, optimistic, rpc, calls, push, setAgentId, setEpoch } = setup();
    const row = item("m1");
    push("a", row);
    const result = Promise.withResolvers<unknown>();
    rpc.withdraw.mockReturnValueOnce(result.promise);
    const editing = queue.editItem(row);
    flush();
    setAgentId("b");
    expect(queue.actionFor(row.id)).toBeNull();
    setAgentId("a");
    setEpoch(2);
    push("a", row);
    await queue.withdraw(row.id);
    await queue.sendNow(row);
    expect(queue.actionFor(row.id)).toBe("edit");
    expect(rpc.withdraw).toHaveBeenCalledOnce();
    expect(rpc.promote).not.toHaveBeenCalled();
    result.resolve({ withdrawn: true, item: row });
    await editing;
    flush();
    expect(calls.onEdit.mock.calls).toEqual([["a", row]]);
    expect(queue.actionFor(row.id)).toBeNull();
    optimistic.dispose();
  });

  it("keeps the row and says why when a withdrawal fails, and does nothing while disconnected", async () => {
    const { queue, optimistic, push, ids, rpc, calls, setConnState } = setup();
    push("a", item("m1"));
    rpc.withdraw
      .mockResolvedValueOnce({ withdrawn: false, reason: "already_dispatching" })
      .mockResolvedValueOnce({ withdrawn: false, reason: "not_found" })
      .mockRejectedValueOnce(new Error("offline"));
    await queue.withdraw("m1");
    await queue.editItem(must(queue.items()[0]));
    await queue.withdraw("m1");
    expect(calls.onError.mock.calls).toEqual([
      ["a", "Queued message is already sending."],
      ["a", queueNotFoundError()],
      ["a", "offline"],
    ]);
    expect([ids(), queue.intents.size, queue.actionFor("m1"), calls.onEdit.mock.calls]).toEqual([
      ["m1"],
      0,
      null,
      [],
    ]);

    setConnState("reconnecting");
    await queue.withdraw("m1");
    await queue.sendNow(must(queue.items()[0]));
    expect([
      rpc.withdraw.mock.calls.length,
      rpc.promote.mock.calls.length,
      calls.onEngage.mock.calls,
    ]).toEqual([3, 0, []]);
    optimistic.dispose();
  });

  it("keys upload attachments consistently and disambiguates duplicates", () => {
    const u = {
      type: "uploaded_file",
      id: "u1",
      path: "/a",
      fileName: "a.png",
      mimeType: "image/png",
      size: 0,
      role: "image",
    } as const;
    expect(
      keyQueueAttachments([{ type: "text", mimeType: "text/plain", text: "n" }, u, u]).map(
        (e) => e.key,
      ),
    ).toEqual(["text:0", "file:u1", "file:u1:1"]);
    expect(keyQueueAttachments(undefined)).toEqual([]);
  });

  it("keeps the queue subscription open across brief reconnects and renews on error via subscribeWithRenewal", () => {
    const statusListeners = new Set<(state: { status: string }) => void>();
    const activeSubs: Array<{
      push: (items: RenAgentQueueItem[]) => void;
      fail: (err: unknown) => void;
      closed: boolean;
    }> = [];
    const client = fakeRoutedClient({
      admin: {
        subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
      },
      agents: {
        ref: () => ({
          queue: {
            promote: vi.fn(),
            withdraw: vi.fn(),
            subscribe: (
              listener: (s: { items: RenAgentQueueItem[] }) => void,
              options?: { onError?: (err: unknown) => void },
            ) => {
              const entry = {
                push: (items: RenAgentQueueItem[]) => listener({ items }),
                fail: (err: unknown) => options?.onError?.(err),
                closed: false,
              };
              activeSubs.push(entry);
              return () => {
                entry.closed = true;
              };
            },
          },
        }),
      },
    });

    const result = createRoot((d) => {
      dispose = d;
      const [connState, setConnState] = createSignal<DaemonConnState>("connected");
      const optimistic = createOptimisticStore();
      const queue = createThreadQueue({
        client: () => client,
        clientEpoch: () => 1,
        connState,
        threadId: () => "a",
        optimistic,
        running: () => false,
        onEdit: vi.fn(),
        onError: vi.fn(),
        onEngage: vi.fn(),
      });
      return {
        queue,
        optimistic,
        setConnState: (v: DaemonConnState) => {
          setConnState(v);
          flush();
        },
      };
    });
    flush();

    must(activeSubs[0]).push([item("m1")]);
    flush();
    expect(result.queue.items().map((it) => it.id)).toEqual(["m1"]);

    result.setConnState("reconnecting");
    expect([activeSubs.length, must(activeSubs[0]).closed]).toEqual([1, false]);
    expect(result.queue.items().map((it) => it.id)).toEqual(["m1"]);

    must(activeSubs[0]).fail(new Error("dropped"));
    for (const listener of statusListeners) listener({ status: "connected" });
    flush();
    expect([activeSubs.length, must(activeSubs[0]).closed]).toEqual([2, true]);
    must(activeSubs[1]).push([item("m1"), item("m2")]);
    flush();
    expect(result.queue.items().map((it) => it.id)).toEqual(["m1", "m2"]);
    result.optimistic.dispose();
  });
});
