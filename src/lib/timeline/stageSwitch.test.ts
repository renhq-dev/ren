import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonConnState } from "../daemon/daemon";
import { makeTimelineEntry, makeTimelinePage } from "../../test/builders";
import { createStageSwitch, DRAFT_STAGE_SETTLE_MS, STAGE_SETTLE_MS } from "./stageSwitch";
import { cacheTimeline } from "./timelineCache";
import type { RawTimelinePageResult, TimelinePageFetchOptions } from "./timeline";
import { createTimelineSession } from "./timelineSession";

let dispose = () => {};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

function scene(start: string | null = "a") {
  return createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [draftOpen, setDraftOpen] = createSignal(false);
    const [selectedId, setSelectedId] = createSignal<string | null>(start);
    const [pending, setPending] = createSignal<readonly string[]>([]);
    const [sentThreadId, setSentThreadId] = createSignal<string | null>(null);
    const [hasBooted, setHasBooted] = createSignal(true);
    const [offline, setOffline] = createSignal<readonly string[]>([]);
    const [cold, setCold] = createSignal<readonly string[]>([]);
    const [draftReady, setDraftReady] = createSignal(true);
    const [slot, setSlot] = createSignal(start);
    const stage = createStageSwitch({
      newThreadOpen: draftOpen,
      selectedId,
      isPending: (id) => pending().includes(id),
      sentThreadId,
      hasBooted,
      reachable: () => !offline().includes(selectedId() ?? ""),
      settled: () => !cold().includes(selectedId() ?? ""),
      draftReady,
    });
    const shownSlot = stage.createHeld(slot);
    const go = (id: string | null) => {
      setDraftOpen(false);
      setSelectedId(id);
      setSlot(id);
      flushSync();
    };
    const shown = () => {
      const { kind, threadId } = stage.presented();
      return threadId ? `${kind}:${threadId}` : kind;
    };
    const load = (id: string) => {
      const run = vi.fn(() => stage.gate.commit(id));
      stage.gate.whenOpen(run);
      flushSync();
      return run;
    };
    return {
      stage,
      go,
      shown,
      shownSlot,
      load,
      setDraftOpen,
      setSelectedId,
      setPending,
      setSentThreadId,
      setHasBooted,
      setOffline,
      setCold,
      setDraftReady,
    };
  });
}

describe("createStageSwitch", () => {
  it("keeps the previous thread and its details until the next one commits, then flips them together", () => {
    const s = scene();
    s.go("b");
    expect([s.stage.target().threadId, s.shown(), s.shownSlot(), s.stage.holding()]).toEqual([
      "b",
      "thread:a",
      "a",
      true,
    ]);
    vi.advanceTimersByTime(1000);
    flushSync();
    expect([s.shown(), s.shownSlot()]).toEqual(["thread:a", "a"]);
    s.load("b");
    expect([s.shown(), s.shownSlot(), s.stage.holding()]).toEqual(["thread:b", "b", false]);
  });

  it("waits for cold details up to the settle limit, counted from the switch and not from the timeline", () => {
    const s = scene();
    s.setCold(["b", "c"]);
    flushSync();
    s.go("b");
    vi.advanceTimersByTime(100);
    flushSync();
    const ready = s.load("b");
    expect([ready.mock.calls.length, s.shown()]).toEqual([0, "thread:a"]);
    vi.advanceTimersByTime(STAGE_SETTLE_MS - 101);
    flushSync();
    expect(s.shown()).toBe("thread:a");
    vi.advanceTimersByTime(1);
    flushSync();
    expect(s.shown()).toBe("thread:b");

    s.go("c");
    vi.advanceTimersByTime(40);
    flushSync();
    s.load("c");
    expect(s.shown()).toBe("thread:b");
    s.setCold([]);
    flushSync();
    expect(s.shown()).toBe("thread:c");
  });

  it("stays on the first thread through a quick second switch and never commits the skipped one", () => {
    const s = scene();
    s.setCold(["b", "c"]);
    flushSync();
    s.go("b");
    const skipped = s.load("b");
    vi.advanceTimersByTime(STAGE_SETTLE_MS - 10);
    flushSync();
    s.go("c");
    s.stage.gate.commit("b");
    s.load("c");
    vi.advanceTimersByTime(STAGE_SETTLE_MS - 1);
    flushSync();
    expect([s.shown(), skipped.mock.calls.length]).toEqual(["thread:a", 0]);
    vi.advanceTimersByTime(1);
    flushSync();
    expect([s.shown(), skipped.mock.calls.length]).toEqual(["thread:c", 0]);
  });

  it("returns to the shown thread without a commit, holding its details while they reload", () => {
    const s = scene();
    s.go("b");
    s.setCold(["a"]);
    flushSync();
    s.go(null);
    expect(s.shown()).toBe("none");

    s.go("a");
    s.go("b");
    s.go("a");
    expect([s.shown(), s.stage.holding(), s.stage.held(), s.shownSlot()]).toEqual([
      "thread:a",
      false,
      true,
      "a",
    ]);
    s.setCold([]);
    flushSync();
    s.setCold(["a"]);
    flushSync();
    expect(s.stage.held()).toBe(false);
  });

  it("flips at once for drafts, launches, an empty stage, boot, and unreachable threads", () => {
    const s = scene();
    s.setDraftOpen(true);
    flushSync();
    expect(s.shown()).toBe("draft");

    s.setPending(["new"]);
    s.setSentThreadId("new");
    s.go("new");

    flushSync();
    expect(s.shown()).toBe("pending:new");
    s.setPending([]);
    flushSync();
    expect([s.shown(), s.stage.holding()]).toEqual(["thread:new", false]);

    s.go("b");
    s.setOffline(["b"]);
    flushSync();
    expect(s.shown()).toBe("thread:b");
    s.go(null);
    s.go("c");
    expect(s.shown()).toBe("thread:c");
    s.setHasBooted(false);
    flushSync();
    s.go("d");
    expect(s.shown()).toBe("thread:d");
  });

  it("follows a launch that lands under another id, but holds a later switch back to it", () => {
    const s = scene();
    s.setPending(["temp"]);
    flushSync();
    s.go("temp");

    s.setSentThreadId("real");
    s.setSelectedId("real");

    flushSync();
    expect(s.shown()).toBe("thread:real");
    s.go("b");
    s.load("b");
    s.go("real");
    expect(s.shown()).toBe("thread:b");
  });

  it("keeps holding when a launch the reader switched away from finishes", () => {
    const s = scene();

    s.setPending(["new"]);
    s.setSentThreadId("new");
    s.go("new");

    flushSync();
    s.go("b");
    s.setPending([]);
    flushSync();
    expect([s.shown(), s.stage.holding()]).toEqual(["pending:new", true]);
    s.go("c");
    expect([s.shown(), s.stage.holding()]).toEqual(["pending:new", true]);
    s.load("c");
    expect(s.shown()).toBe("thread:c");
  });

  it("moves on at once from a launch that was dismissed", () => {
    const s = scene();
    s.setPending(["failed"]);
    flushSync();
    s.go("failed");

    s.setPending([]);
    s.go("b");

    flushSync();
    expect(s.shown()).toBe("thread:b");
  });

  it("holds a draft for a live thread and keeps what a removed thread last showed", () => {
    const s = scene();
    s.setDraftOpen(true);
    flushSync();
    s.go("b");
    expect([s.shown(), s.stage.holding()]).toEqual(["draft", true]);
    s.load("b");
    expect(s.shown()).toBe("thread:b");

    const [name, setName] = createSignal<string | null>("B");
    const kept = createRoot(() => s.stage.createRetained(name));

    setName(null);
    s.go("c");

    flushSync();
    expect(kept()).toBe("B");
    s.load("c");
    expect(kept()).toBeNull();
  });

  it("runs follow-up work once the last switch lands", async () => {
    const s = scene();
    const run = vi.fn();
    s.go("b");
    s.stage.afterSwitch(run);
    s.go("c");
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    s.load("c");
    await Promise.resolve();
    expect(run).toHaveBeenCalledOnce();
  });

  it("defers queued focus through a switch started before the commit microtask", async () => {
    const s = scene();
    const focus = vi.fn();
    s.go("b");
    s.stage.afterSwitch(focus);
    s.load("b");
    s.go("c");
    await Promise.resolve();
    expect(focus).not.toHaveBeenCalled();
    s.load("c");
    await Promise.resolve();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("drops queued work when the stage unmounts after commit", async () => {
    const s = scene();
    const focus = vi.fn();
    s.go("b");
    s.stage.afterSwitch(focus);
    s.load("b");
    dispose();
    await Promise.resolve();
    expect(focus).not.toHaveBeenCalled();
  });

  it("holds independently changing values together until the selected thread opens", () => {
    const s = scene();
    const [alpha, setAlpha] = createSignal("a1");
    const [beta, setBeta] = createSignal(1);
    const held = createRoot(() => ({
      alpha: s.stage.createHeld(alpha),
      beta: s.stage.createHeld(beta),
    }));
    expect([held.alpha(), held.beta()]).toEqual(["a1", 1]);

    setAlpha("b1");
    setBeta(2);
    s.go("b");

    flushSync();
    expect([held.alpha(), held.beta()]).toEqual(["a1", 1]);
    s.load("b");
    expect([held.alpha(), held.beta()]).toEqual(["b1", 2]);
  });

  it("holds thread-to-draft switches until draftReady settles or times out, and flips immediately when ready", () => {
    const s = scene("a");
    s.setDraftReady(false);
    flushSync();

    s.setDraftOpen(true);
    flushSync();
    expect([s.shown(), s.stage.holding()]).toEqual(["thread:a", true]);

    vi.advanceTimersByTime(DRAFT_STAGE_SETTLE_MS - 1);
    flushSync();
    expect([s.shown(), s.stage.holding()]).toEqual(["thread:a", true]);

    s.setDraftReady(true);
    flushSync();
    expect([s.shown(), s.stage.holding()]).toEqual(["draft", false]);

    s.go("b");
    s.load("b");
    expect(s.shown()).toBe("thread:b");

    s.setDraftOpen(true);
    flushSync();
    expect([s.shown(), s.stage.holding()]).toEqual(["draft", false]);

    s.go("b");
    s.load("b");
    s.setDraftReady(false);
    flushSync();
    s.setDraftOpen(true);
    flushSync();
    expect([s.shown(), s.stage.holding()]).toEqual(["thread:b", true]);

    vi.advanceTimersByTime(DRAFT_STAGE_SETTLE_MS);
    flushSync();
    expect([s.shown(), s.stage.holding()]).toEqual(["draft", false]);
  });

  it("prevents cross-thread leakage with timelineSession, honors draft/none exits, keeps behind lock sticky until tail refetch succeeds, and leaks zero subscriptions", async () => {
    const EPOCH = "e-stage";
    type FakeAgent = { status: string };
    const drain = async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    };
    const makePage = (threadId: string, seqBase: number): RawTimelinePageResult<FakeAgent> =>
      makeTimelinePage(
        [
          makeTimelineEntry(seqBase, { type: "user_message", text: `${threadId}:user-${seqBase}` }),
          makeTimelineEntry(seqBase + 1, {
            type: "assistant_message",
            text: `${threadId}:reply-${seqBase + 1}`,
          }),
        ],
        {
          epoch: EPOCH,
          startCursor: { epoch: EPOCH, seq: seqBase },
          hasOlder: seqBase > 10,
          agent: { status: "idle" },
        },
      );

    const subs: Array<{
      threadId: string;
      released: boolean;
      ready: PromiseWithResolvers<void>;
      emit: (event: Record<string, unknown>, meta?: { seq?: number; seqStart?: number }) => void;
    }> = [];
    const requests: Array<{
      threadId: string;
      opts: TimelinePageFetchOptions;
      settled: boolean;
      resolve: (res: RawTimelinePageResult<FakeAgent>) => void;
      reject: (err: Error) => void;
    }> = [];
    const frames: Array<() => void> = [];

    const client = {
      threads: {
        ref: (threadId: string) => ({
          timeline: {
            subscribe: (handler: (ev: unknown) => void) => {
              const ready = Promise.withResolvers<void>();
              ready.promise.catch(() => {});
              const entry = {
                threadId,
                released: false,
                ready,
                emit: (
                  event: Record<string, unknown>,
                  meta: { seq?: number; seqStart?: number } = {},
                ) =>
                  handler({
                    agentId: threadId,
                    event,
                    epoch: EPOCH,
                    timestamp: "2026-12-26T00:00:00.000Z",
                    ...meta,
                  }),
              };
              subs.push(entry);
              return Object.assign(
                () => {
                  entry.released = true;
                },
                { ready: ready.promise },
              );
            },
            refetch: (opts: TimelinePageFetchOptions) => {
              const deferred = Promise.withResolvers<RawTimelinePageResult<FakeAgent>>();
              const req = {
                threadId,
                opts,
                settled: false,
                resolve: (res: RawTimelinePageResult<FakeAgent>) => {
                  if (req.settled) return;
                  req.settled = true;
                  deferred.resolve(res);
                },
                reject: (err: Error) => {
                  if (req.settled) return;
                  req.settled = true;
                  deferred.reject(err);
                },
              };
              requests.push(req);
              return deferred.promise;
            },
          },
        }),
      },
    } as never;

    const [draftOpen, setDraftOpen] = createSignal(false);
    const [selectedId, setSelectedId] = createSignal<string | null>("t1");
    const connState = (): DaemonConnState => "connected";
    const { stage, session, stop } = createRoot((d) => {
      const stage = createStageSwitch({
        newThreadOpen: draftOpen,
        selectedId,
        isPending: () => false,
        sentThreadId: () => null,
        hasBooted: () => true,
        reachable: () => true,
        settled: () => true,
      });
      const session = createTimelineSession({
        client: () => client,
        clientEpoch: () => 1,
        threadId: () => (draftOpen() ? null : selectedId()),
        creating: () => false,
        connState,
        threadStatus: () => "idle",
        refresh: () => null,
        optimistic: () => undefined,
        onTurnStatusChange: () => {},
        onReadyChange: () => {},
        onLiveMessages: () => {},
        stage: stage.gate,
        view: {
          measure: () => Promise.resolve(),
          reveal: (isCurrent, shown) => {
            if (isCurrent()) shown();
          },
          stick: () => {},
          reset: () => {},
          grace: () => {},
          holdOffset: (u) => u(),
          holdReadingAnchor: (u) => u(),
          sync: () => {},
          write: () => {},
          isStuck: () => true,
          requestFrame: (cb) => {
            frames.push(cb);
            return frames.length;
          },
          cancelFrame: () => {},
        },
      });
      return { stage, session, stop: d };
    });

    try {
      await drain();
      subs.forEach((s) => s.ready.resolve());
      await drain();
      requests
        .filter((r) => r.threadId === "t1" && !r.settled)
        .forEach((r) => r.resolve(makePage("t1", 10)));
      await drain();
      expect([
        stage.presented().threadId,
        session.renderedThreadId(),
        session.ready(),
        session.behind(),
      ]).toEqual(["t1", "t1", true, false]);

      const activeSub = subs.find((s) => !s.released && s.threadId === "t1")!;
      activeSub.emit({ type: "subscription_restored" });
      await drain();
      requests
        .filter((r) => r.threadId === "t1" && !r.settled)
        .forEach((r) => r.reject(new Error("tail fail")));
      await drain();
      expect(session.behind()).toBe(true);

      activeSub.emit(
        { type: "timeline", item: { type: "assistant_message", text: "t1:delta" } },
        { seq: 50, seqStart: 50 },
      );
      while (frames.length) frames.shift()?.();
      flushSync();
      await drain();
      expect(session.behind()).toBe(true);

      setSelectedId("t2");
      flushSync();
      await drain();
      subs.forEach((s) => s.ready.resolve());
      await drain();
      requests
        .filter((r) => r.threadId === "t2" && !r.settled)
        .forEach((r) => r.resolve(makePage("t2", 10)));
      await drain();
      expect(session.renderedThreadId()).toBe("t2");
      expect(session.items().every((it) => "text" in it && it.text.startsWith("t2:"))).toBe(true);
      expect(subs.filter((s) => !s.released).length).toBeLessThanOrEqual(1);

      setDraftOpen(true);
      flushSync();
      expect(stage.presented().kind).toBe("draft");
      setDraftOpen(false);
      flushSync();
      setSelectedId(null);
      flushSync();
      expect(stage.presented().kind).toBe("none");

      setSelectedId("t1");
      flushSync();
      await drain();
      expect([session.renderedThreadId(), session.behind()]).toEqual(["t1", true]);
      for (let guard = 0; guard < 4; guard++) {
        subs.forEach((s) => s.ready.resolve());
        await drain();
        requests
          .filter((r) => r.threadId === "t1" && !r.settled)
          .forEach((r) => {
            const seqStart =
              r.opts.direction === "before" && r.opts.cursor
                ? Math.max(1, r.opts.cursor.seq - 10)
                : 20;
            r.resolve(makePage("t1", seqStart));
          });
        await drain();
      }
      expect([
        session.behind(),
        session.items().every((it) => "text" in it && it.text.startsWith("t1:")),
      ]).toEqual([false, true]);
    } finally {
      session.dispose();
      stop();
    }
    expect(subs.every((s) => s.released)).toBe(true);
  });

  it("holds a cached switch instead of fast-pathing when isCachedReady reports cold preloads", () => {
    const id = "stage-cold-preload";
    cacheTimeline(
      id,
      {
        items: [{ type: "assistant_message", key: "e:1", text: "cached" }],
        olderCursor: null,
        hasOlder: false,
        expandedOlder: false,
        confirmedEpoch: "e",
        confirmedMaxSeq: 1,
      },
      true,
    );
    let ready = false;
    const [selectedId, setSelectedId] = createSignal<string | null>("other");
    const stage = createRoot((stop) => {
      dispose = stop;
      return createStageSwitch({
        newThreadOpen: () => false,
        selectedId,
        isPending: () => false,
        sentThreadId: () => null,
        hasBooted: () => true,
        reachable: () => true,
        turnActive: () => false,
        settled: () => true,
        isCachedReady: () => ready,
      });
    });

    setSelectedId(id);
    flushSync();
    expect([stage.holding(), stage.presented().threadId, stage.gate.cached?.()]).toEqual([
      true,
      "other",
      null,
    ]);

    setSelectedId("other");
    flushSync();
    ready = true;
    setSelectedId(id);
    flushSync();
    expect([stage.holding(), stage.presented().threadId, stage.gate.cached?.()?.threadId]).toEqual([
      false,
      id,
      id,
    ]);
  });
});
