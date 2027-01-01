import { createRenderEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenAgentQueueItem } from "@ren/client";
import { findArrivals, planLiveLanding } from "../timeline/arrivals";
import { imageAttachment, pdfUpload } from "../../test/attachments.fixtures";
import { imagePreviewRefs } from "./images";
import { createOptimisticStore, PROMOTE_HANDOFF_DELAY_MS, queueNotFoundError } from "./optimistic";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import type { DaemonConnState } from "../daemon/daemon";
import { createThreadQueue } from "./threadQueue";
import { toTimelineItem } from "../timeline/timeline";
import { bindTimelineViewportEffects } from "../timeline/timelineEffects";
import { findMatchedOptimisticIds, mergeOptimisticItems } from "../timeline/timelineReconcile";
import { makeThread } from "../../test/builders";
import { must } from "../../test/assert";

const queueItem = (id: string, extra: Partial<RenAgentQueueItem> = {}): RenAgentQueueItem => ({
  id,
  seq: 1,
  enqueuedAt: "2026-12-17T00:00:00.000Z",
  text: id,
  sender: { kind: "user" },
  held: false,
  state: "queued",
  ...extra,
});
const userEcho = (id: string) =>
  toTimelineItem({ type: "user_message", text: id, clientMessageId: id, messageId: id }, "e:1");

describe("optimistic store", () => {
  afterEach(() => vi.useRealTimers());

  it("retires the optimistic start in the render that receives a running thread", () => {
    const frames: unknown[] = [];
    const { store, setThreads, dispose } = createRoot((dispose) => {
      const [threads, setThreads] = createSignal([makeThread("a", { status: "idle" })]);
      const store = createOptimisticStore(threads);
      createRenderEffect(
        () => [threads()[0]?.status, store.isStarting("a")],
        (frame) => {
          frames.push(frame);
        },
      );
      return { store, setThreads, dispose };
    });
    flush();
    store.startSend({ id: "m", threadId: "a", item: userEcho("m"), startWorking: true });
    flush();
    setThreads([makeThread("a", { status: "running" })]);
    flush();
    setThreads([makeThread("a", { status: "idle" })]);
    flush();
    expect(frames).toEqual([
      ["idle", false],
      ["idle", true],
      ["running", false],
      ["idle", false],
    ]);
    expect(store.messagesFor("a")).toHaveLength(1);
    store.dispose();
    dispose();
  });

  it("tracks pending sends, acks, starting state across concurrent sends, and confirm/reject cleanup", () => {
    vi.useFakeTimers();
    const store = createOptimisticStore();
    const send = (id: string, threadId: string, startWorking: boolean) => {
      store.startSend({ id, threadId, item: userEcho(id), startWorking });
      flush();
    };

    send("m1", "a1", true);
    send("m2", "a1", true);
    send("m3", "a2", false);
    expect([
      store.isStarting("a1"),
      store.isStarting("a2"),
      store.lastSend(),
      must(store.messagesFor("a1")[0]).state,
    ]).toEqual([true, false, { threadId: "a2", seq: 3 }, "sending"]);

    store.rejectSend("a1", "m1");
    flush();
    expect(store.isStarting("a1")).toBe(true);
    store.ackSend("a1", "m2");
    flush();
    expect(must(store.messagesFor("a1")[0]).state).toBe("sent");
    vi.advanceTimersByTime(15_000);
    flush();
    expect([store.messagesFor("a1"), store.isStarting("a1")]).toEqual([[], false]);
    store.confirmMessages("a2", ["m3"]);
    flush();
    expect(store.messagesFor("a2")).toEqual([]);
    store.dispose();
  });

  it("drops an acked queue row after its grace time, keeps a harness switch until the queue confirms it, and drops a dismissed row", () => {
    vi.useFakeTimers();
    const store = createOptimisticStore();
    store.startQueue({ id: "q1", threadId: "a1", text: "first" });
    const queuedSwitch = {
      id: "q2",
      threadId: "a1",
      text: "switch",
      providerSwitch: { provider: "claude", model: "claude-opus-5-5" },
    };
    store.startQueue(queuedSwitch);
    store.startQueue({ id: "q3", threadId: "a1", text: "sent directly" });
    store.ackQueue({ threadId: "a1", id: "q1" });
    store.ackQueue(queuedSwitch);
    store.dismissQueue("a1", "q3");
    flush();
    expect(store.queueFor("a1").map((q) => q.id)).toEqual(["q1", "q2"]);
    vi.advanceTimersByTime(1_600);
    flush();
    expect(store.queueFor("a1").map((q) => [q.id, q.providerSwitch?.provider])).toEqual([
      ["q2", "claude"],
    ]);
    store.confirmQueueIds("a1", []);
    flush();
    expect(store.queueFor("a1")).toEqual([]);
    store.dispose();
  });

  it("preserves image previews and file chips through echoes without turning images into chips", () => {
    const store = createOptimisticStore();
    const shot = imageAttachment();
    const pdf = pdfUpload();
    store.startQueue({
      id: "q1",
      threadId: "a1",
      text: "see",
      images: imagePreviewRefs([shot]),
      attachments: [pdf],
    });
    flush();
    expect(must(store.queueFor("a1")[0]).attachments).toEqual([
      expect.objectContaining({ id: "upload_1", role: "image", path: shot.previewUrl }),
      pdf,
    ]);
    store.ackQueue({ threadId: "a1", id: "q1" });
    flush();

    const echo = toTimelineItem(
      {
        type: "user_message",
        text: "see",
        clientMessageId: "q1",
        messageId: "q1",
        images: [shot.uploaded!],
        attachments: [shot.uploaded!, pdf],
      },
      "e:5",
    );
    const [row] = mergeOptimisticItems([echo], [], store.imagePreviewsFor);
    if (row?.type !== "user_message") throw new Error("Missing echo");
    expect(row.images?.map((i) => i.path)).toEqual([shot.previewUrl]);
    expect(row.files?.map((f) => f.fileName)).toEqual(["spec.pdf"]);

    const previewImages = imagePreviewRefs([shot]);
    store.startSend({
      id: "m1",
      threadId: "a1",
      item: { ...echo, ...(previewImages ? { images: previewImages } : {}) },
      startWorking: true,
    });
    store.rejectSend("a1", "m1");
    expect(store.imagePreviewsFor("m1")).toBeUndefined();
    store.dispose();
  });
});

describe("send now", () => {
  let disposeRoot = () => {};
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    disposeRoot();
    vi.useRealTimers();
  });

  function setup() {
    let listener = (_state: { items: RenAgentQueueItem[] }) => {};
    let serverItems: RenAgentQueueItem[] = [];
    const client = fakeRoutedClient({
      agents: {
        ref: () => ({
          queue: { subscribe: (next: typeof listener) => ((listener = next), () => {}) },
        }),
      },
    });
    const out = createRoot((dispose) => {
      const optimistic = createOptimisticStore();
      disposeRoot = () => (optimistic.dispose(), dispose());
      const [connState] = createSignal<DaemonConnState>("connected");
      const queue = createThreadQueue({
        client: () => client,
        clientEpoch: () => 1,
        connState,
        threadId: () => "t1",
        optimistic,
        running: () => false,
        onEdit: () => {},
        onError: () => {},
        onEngage: () => {},
      });
      return {
        optimistic,
        push: (...items: RenAgentQueueItem[]) => {
          serverItems = items;
          listener({ items });
          flush();
        },
        promote: (item: RenAgentQueueItem, delayMs = PROMOTE_HANDOFF_DELAY_MS) => {
          const handoff = optimistic.startSendNow({
            threadId: "t1",
            item,
            delayMs,
            startWorking: true,
          });
          flush();
          const serverItemState = () => serverItems.find((it) => it.id === item.id)?.state ?? null;
          return {
            accept: (dispatchedIds = [item.id]) => {
              const res = handoff.settle({
                kind: "result",
                result: { promoted: true, dispatchedIds },
                serverItemState: serverItemState(),
              });
              flush();
              return res;
            },
            refuse: (reason: "not_found" | "already_dispatching") => {
              const res = handoff.settle({
                kind: "result",
                result: { promoted: false, reason },
                serverItemState: serverItemState(),
              });
              flush();
              return res;
            },
            fail: (message: string) => {
              const res = handoff.settle({ kind: "error", message });
              flush();
              return res;
            },
          };
        },
        rows: () => queue.items().map((it) => it.id),
        bubbles: () => optimistic.messagesFor("t1").map((m) => [m.id, m.state]),
        land: (id: string, view = { atLatest: true, stuck: false }) => {
          const known = mergeOptimisticItems([], optimistic.messagesFor("t1"));
          const echo = userEcho(id);
          return {
            echo,
            plan: planLiveLanding(findArrivals(known, [echo]), view, (sent) =>
              optimistic.matchPromotedLanding("t1", sent),
            ),
          };
        },
      };
    });
    flush();
    return out;
  }

  it("hides the row at once, mounts the bubble after the handoff delay, and drops it when no echo follows the receipt", () => {
    const { optimistic, push, promote, rows, bubbles } = setup();
    const shot = imageAttachment();
    const pdf = pdfUpload();
    optimistic.startQueue({
      id: "m1",
      threadId: "t1",
      text: "ship it",
      images: imagePreviewRefs([shot]),
      attachments: [pdf],
    });
    const m1 = queueItem("m1", { text: "ship it", attachments: [shot.uploaded!, pdf] });
    push(m1);
    const handoff = promote(m1);
    expect([rows(), bubbles()]).toEqual([[], []]);
    expect(handoff.accept()).toEqual({ kind: "accepted" });
    vi.advanceTimersByTime(PROMOTE_HANDOFF_DELAY_MS);
    flush();
    expect([bubbles(), optimistic.isStarting("t1")]).toEqual([[["m1", "sent"]], true]);
    const { item } = must(optimistic.messagesFor("t1")[0]);
    expect([
      item.key,
      item.text,
      item.images?.map((i) => i.path),
      item.files?.map((f) => f.fileName),
    ]).toEqual(["user:m1", "ship it", [shot.previewUrl], ["spec.pdf"]]);
    expect(optimistic.takeFreshSend("user:m1")).toBe(true);
    const echo = { ...userEcho("m1"), images: [shot.uploaded!] };
    expect(
      mergeOptimisticItems([echo], optimistic.messagesFor("t1"), optimistic.imagePreviewsFor),
    ).toMatchObject([{ key: "user:m1", images: [{ path: shot.previewUrl }] }]);

    vi.advanceTimersByTime(11_900);
    flush();
    expect(bubbles()).toHaveLength(1);
    vi.advanceTimersByTime(200);
    flush();
    expect([rows(), bubbles()]).toEqual([[], []]);
    push();
    push(m1);
    expect(rows()).toEqual(["m1"]);
  });

  it("counts the time limit from the receipt when the bubble is already up", () => {
    const { push, promote, bubbles } = setup();
    push(queueItem("m1"));
    const handoff = promote(queueItem("m1"), 0);
    expect(bubbles()).toEqual([["m1", "sending"]]);
    vi.advanceTimersByTime(30_000);
    expect(bubbles()).toEqual([["m1", "sending"]]);
    handoff.accept();
    expect(bubbles()).toEqual([["m1", "sent"]]);
    vi.advanceTimersByTime(12_100);
    flush();
    expect(bubbles()).toEqual([]);
  });

  const runEarlyEcho = (deliver: (ctx: ReturnType<typeof setup>) => void) => {
    const ctx = setup();
    ctx.push(queueItem("m1"));
    const handoff = ctx.promote(queueItem("m1"));
    deliver(ctx);
    vi.advanceTimersByTime(PROMOTE_HANDOFF_DELAY_MS * 2);
    const duringHandoff = [ctx.rows(), ctx.bubbles()];
    const accept = handoff.accept();
    ctx.push();
    ctx.push(queueItem("m1"));
    return { duringHandoff, accept, afterAccept: ctx.rows() };
  };

  it("mounts no bubble when a live echo arrives before the handoff delay ends", () => {
    const result = runEarlyEcho(({ land }) => {
      const { echo, plan } = land("m1", { atLatest: false, stuck: false });
      expect(plan).toEqual({ kind: "scroll", item: echo });
    });
    expect(result).toEqual({
      duringHandoff: [[], []],
      accept: { kind: "accepted" },
      afterAccept: ["m1"],
    });
  });

  it("mounts no bubble when a snapshot echo arrives before the handoff delay ends", () => {
    const result = runEarlyEcho(({ optimistic }) => {
      optimistic.confirmPromotedItems("t1", [userEcho("m1")]);
    });
    expect(result).toEqual({
      duringHandoff: [[], []],
      accept: { kind: "accepted" },
      afterAccept: ["m1"],
    });
  });

  it("swaps a mounted bubble for its echo without a second landing, and keeps other messages apart", () => {
    const { optimistic, push, promote, bubbles, land } = setup();
    push(queueItem("m1"), queueItem("m2"));
    promote(queueItem("m1"), 0).accept(["m1"]);
    promote(queueItem("m2"), 0).accept(["m2"]);
    const pending = optimistic.messagesFor("t1");
    expect(findMatchedOptimisticIds([userEcho("m1")], pending)).toEqual(["m1"]);
    expect(mergeOptimisticItems([userEcho("m1")], pending).map((it) => it.key)).toEqual([
      "user:m1",
      "user:m2",
    ]);
    expect(land("m1").plan).toEqual({ kind: "follow" });
    expect(optimistic.matchPromotedLanding("t1", [userEcho("m1")])).toEqual({
      landed: null,
      replacedKeys: new Set(["user:m1"]),
    });
    flush();
    expect(bubbles()).toEqual([["m2", "sent"]]);
    optimistic.confirmMessages("t1", ["m2"]);
    flush();
    expect(bubbles()).toEqual([]);
  });

  it("hands the message back when the daemon returns it to the queue, and ignores the late receipt", () => {
    const { push, promote, rows, bubbles } = setup();
    for (const delayMs of [PROMOTE_HANDOFF_DELAY_MS, 0]) {
      push(queueItem("m1"));
      const handoff = promote(queueItem("m1"), delayMs);
      push(queueItem("m1", { state: "dispatching" }));
      expect(rows()).toEqual([]);
      push(queueItem("m1", { held: true }));
      expect([rows(), bubbles()]).toEqual([["m1"], []]);
      expect(handoff.accept()).toEqual({ kind: "ignored" });
      vi.advanceTimersByTime(PROMOTE_HANDOFF_DELAY_MS * 2);
      expect([rows(), bubbles()]).toEqual([["m1"], []]);
      push();
    }

    push(queueItem("m1", { held: true }));
    promote(queueItem("m1", { held: true }));
    push(queueItem("m1", { held: true }));
    expect(rows()).toEqual([]);
  });

  it("rolls back a message that is gone, failed, or stayed queued, and accepts one that is already dispatching", () => {
    const { push, promote, rows, bubbles } = setup();
    push(queueItem("m1"));
    expect(promote(queueItem("m1")).refuse("not_found")).toEqual({
      kind: "rolledBack",
      error: queueNotFoundError(),
    });
    expect(promote(queueItem("m1"), 0).fail("offline")).toEqual({
      kind: "rolledBack",
      error: "offline",
    });
    expect(promote(queueItem("m1")).accept(["other"])).toEqual({
      kind: "rolledBack",
    });
    vi.advanceTimersByTime(PROMOTE_HANDOFF_DELAY_MS * 2);
    expect([rows(), bubbles()]).toEqual([["m1"], []]);

    const dispatching = promote(queueItem("m1"));
    push(queueItem("m1", { state: "dispatching" }));
    expect(dispatching.refuse("already_dispatching")).toEqual({
      kind: "accepted",
    });
    vi.advanceTimersByTime(PROMOTE_HANDOFF_DELAY_MS);
    flush();
    expect([rows(), bubbles()]).toEqual([[], [["m1", "sent"]]]);
  });

  it("keeps a newer attempt when an older one settles late", () => {
    const { push, promote, rows, bubbles } = setup();
    push(queueItem("m1"));
    const first = promote(queueItem("m1"));
    push(queueItem("m1", { state: "dispatching" }));
    push(queueItem("m1", { held: true }));
    vi.advanceTimersByTime(PROMOTE_HANDOFF_DELAY_MS - 5);
    const second = promote(queueItem("m1", { held: true }));
    expect(first.fail("stale")).toEqual({ kind: "ignored" });
    vi.advanceTimersByTime(10);
    expect([rows(), bubbles()]).toEqual([[], []]);
    vi.advanceTimersByTime(PROMOTE_HANDOFF_DELAY_MS);
    flush();
    expect(bubbles()).toEqual([["m1", "sending"]]);
    expect(second.accept()).toEqual({ kind: "accepted" });
    expect(bubbles()).toEqual([["m1", "sent"]]);
  });

  it("only hides the row of an agent message until it leaves the queue", () => {
    const { optimistic, push, promote, rows, bubbles } = setup();
    const note = queueItem("n1", {
      sender: { kind: "agent_notification", agentId: "sub-1", event: "finished", title: "Worker" },
    });
    push(note);
    const handoff = promote(note, 0);
    expect([rows(), bubbles(), optimistic.isStarting("t1")]).toEqual([[], [], false]);
    expect(handoff.accept().kind).toBe("accepted");
    push({ ...note, state: "dispatching" });
    expect(rows()).toEqual([]);
    push();
    expect(optimistic.sendingNowMaskFor("t1").has("n1")).toBe(false);
    push(note);
    expect(rows()).toEqual(["n1"]);
  });

  it("tracks confirmed timeline and queue message ids per thread and clears them on dispose", () => {
    const { optimistic } = setup();
    expect(optimistic.confirmedIdsFor("t1").size).toBe(0);
    optimistic.recordConfirmedIds("t1", ["m1", "m2"]);
    flush();
    const firstSet = optimistic.confirmedIdsFor("t1");
    expect([...firstSet]).toEqual(["m1", "m2"]);
    optimistic.recordConfirmedIds("t1", ["m1"]);
    flush();
    expect(optimistic.confirmedIdsFor("t1")).toBe(firstSet);
    optimistic.confirmQueueIds("t1", ["q1"]);
    flush();
    expect(optimistic.confirmedIdsFor("t1").has("q1")).toBe(true);
    expect(optimistic.confirmedIdsFor("t2").size).toBe(0);
    optimistic.dispose();
    flush();
    expect(optimistic.confirmedIdsFor("t1").size).toBe(0);
  });

  it("bounds confirmations while keeping recent sends and queue receipts across timeline replays", () => {
    const { optimistic } = setup();
    for (let i = 0; i < 100; i++) optimistic.recordConfirmedIds(String(i), ["old"]);
    expect(optimistic.confirmedIdsFor("0").size).toBe(0);
    expect(optimistic.confirmedIdsFor("99").has("old")).toBe(true);
    const ids = Array.from({ length: 800 }, (_, i) => String(i));
    for (const id of ids) optimistic.recordConfirmedIds("t1", [id]);
    optimistic.confirmQueueIds("t1", ["queued"]);
    const recent = optimistic.confirmedIdsFor("t1");
    expect(recent.size).toBeLessThanOrEqual(400);
    expect(recent.has("0")).toBe(false);
    optimistic.recordConfirmedIds("t1", ids);
    expect(optimistic.confirmedIdsFor("t1")).toBe(recent);
    for (const id of ["queued", "799"]) optimistic.startQueue({ threadId: "t1", id, text: "late" });
    expect(optimistic.queueFor("t1")).toEqual([]);
  });

  it("drops and refuses ghost optimistic queue rows for ids already confirmed on the timeline", () => {
    const { optimistic } = setup();
    optimistic.startQueue({ id: "q-live", threadId: "t1", text: "already echoed" });
    flush();
    expect(optimistic.queueFor("t1").map((q) => q.id)).toEqual(["q-live"]);
    optimistic.recordConfirmedIds("t1", ["q-live"]);
    flush();
    expect(optimistic.queueFor("t1")).toEqual([]);

    optimistic.recordConfirmedIds("t1", ["m-late"]);
    const queuedSwitch = {
      id: "m-late",
      threadId: "t1",
      text: "late queued receipt",
      providerSwitch: { provider: "codex" },
    };
    optimistic.startQueue(queuedSwitch);
    optimistic.ackQueue(queuedSwitch);
    flush();
    expect(optimistic.queueFor("t1")).toEqual([]);
  });

  it("keeps a landed send-now item masked when a late promote receipt fails or returns not_found until the queue snapshot drops it", () => {
    const { optimistic, push, promote, rows } = setup();
    push(queueItem("m1"));
    const handoff = promote(queueItem("m1"));
    optimistic.confirmPromotedItems("t1", [userEcho("m1")]);
    expect(handoff.refuse("not_found")).toEqual({ kind: "ignored" });
    expect(rows()).toEqual([]);
    expect(optimistic.sendingNowMaskFor("t1").has("m1")).toBe(true);
    push();
    expect(optimistic.sendingNowMaskFor("t1")).toBe(optimistic.sendingNowMaskFor(null));

    push(queueItem("m2"));
    const handoff2 = promote(queueItem("m2"));
    optimistic.confirmPromotedItems("t1", [userEcho("m2")]);
    expect(handoff2.fail("offline")).toEqual({ kind: "ignored" });
    expect(rows()).toEqual([]);
    push();
    expect(optimistic.sendingNowMaskFor("t1").has("m2")).toBe(false);
  });
});

describe("timeline viewport send effects", () => {
  it("glides on active-thread sends and creating launches without re-firing on thread switches or background sends", async () => {
    const optimistic = createOptimisticStore();
    const grace = vi.fn();
    const glide = vi.fn();
    const cancelArrival = vi.fn();
    const prepareForSentTurn = vi.fn(() => true);
    const send = (id: string, threadId: string) =>
      optimistic.startSend({ id, threadId, item: userEcho(id), startWorking: true });
    const flushMicrotasks = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };

    let dispose = () => {};
    const { setThreadId, setCreating } = createRoot((d) => {
      dispose = d;
      const [threadId, setThreadId] = createSignal<string | null>("a");
      const [creating, setCreating] = createSignal(false);
      bindTimelineViewportEffects({
        session: {
          ready: () => true,
          loadError: () => null,
          behind: () => false,
          prepareForSentTurn,
        },
        anchor: { grace, arrive: vi.fn(), sync: vi.fn(), glide },
        threadArrival: { cancel: cancelArrival },
        atLatest: () => true,
        threadId,
        creating,
        optimistic: () => optimistic,
        bottomInset: () => 0,
        promptOpen: () => false,
        searchOpen: () => false,
        onAtBottomChange: () => {},
      });
      return { setThreadId, setCreating };
    });
    flush();

    try {
      send("m1", "a");
      await flushMicrotasks();
      send("m2", "a");
      await flushMicrotasks();
      expect(cancelArrival).toHaveBeenCalledTimes(2);
      expect(grace).toHaveBeenCalledTimes(2);
      expect(glide).toHaveBeenCalledTimes(2);
      expect(prepareForSentTurn.mock.calls).toEqual([["a"], ["a"]]);

      setThreadId("b");
      setThreadId("a");
      await flushMicrotasks();
      expect(glide).toHaveBeenCalledTimes(2);

      send("bg1", "b");
      setThreadId("b");
      await flushMicrotasks();
      expect(glide).toHaveBeenCalledTimes(2);

      send("m3", "b");
      await flushMicrotasks();
      expect(glide).toHaveBeenCalledTimes(3);
      expect(prepareForSentTurn).toHaveBeenLastCalledWith("b");

      send("n1", "new-1");
      setCreating(true);
      setThreadId("new-1");
      await flushMicrotasks();
      expect(glide).toHaveBeenCalledTimes(4);
      expect(prepareForSentTurn).toHaveBeenLastCalledWith("new-1");

      setThreadId("a");
      setThreadId("new-1");
      setCreating(false);
      await flushMicrotasks();
      expect(glide).toHaveBeenCalledTimes(4);
    } finally {
      dispose();
      optimistic.dispose();
    }
  });
});
