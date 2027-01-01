import {
  flush as flushSync,
  createEffect,
  createRenderEffect,
  createRoot,
  createSignal,
  untrack,
} from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { RenAgent } from "@ren/client";
import type { DaemonConnState } from "../daemon/daemon";
import {
  timelineAtBottom,
  toTimelineItem,
  type RawTimelinePageEntry,
  type RawTimelinePageResult,
  type UserItem,
  type TimelineOptimisticStore,
} from "./timeline";
import { rowText, makeTimelineEntry, makeTimelinePage, makeToolCall } from "../../test/builders";
import { RECONNECT_HOLD_MS, SWITCH_HOLD_MS, SWITCH_LEAVE_MS } from "./timelineSession";
import { applyLiveBatch } from "./timelineState";
import {
  trackCachedTimelineFreshness,
  MAX_CACHED_THREADS,
  readCachedTimeline,
  reconcileCachedTimelines,
} from "./timelineCache";
import { ARRIVAL_AFTER_MS } from "./threadArrival";
import { STAGE_SETTLE_MS } from "./stageSwitch";
import { must } from "../../test/assert";
import { disposers, drain, mount, EPOCH, type FakeAgent } from "../../test/timelineSession";

let threadCounter = 0;
const nextThread = () => `thread-${++threadCounter}`;

const user = (seq: number, text = `prompt ${seq}`): RawTimelinePageEntry =>
  makeTimelineEntry(seq, { type: "user_message", text });
const reply = (seq: number, text: string): RawTimelinePageEntry =>
  makeTimelineEntry(seq, { type: "assistant_message", text });
const users = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => user(from + i));
const turnEntries = (startTurn: number, endTurn: number): RawTimelinePageEntry[] => {
  const out: RawTimelinePageEntry[] = [];
  for (let turn = startTurn; turn <= endTurn; turn++) {
    const base = (turn - 1) * 4 + 1;
    out.push(
      user(base, `prompt ${turn}`),
      makeTimelineEntry(base + 1, { type: "reasoning", text: `think ${turn}` }),
      makeTimelineEntry(base + 2, makeToolCall(`call-${turn}`)),
      reply(base + 3, `reply ${turn}`),
    );
  }
  return out;
};

function page(
  entries: RawTimelinePageEntry[],
  extra: Partial<RawTimelinePageResult<FakeAgent>> = {},
): RawTimelinePageResult<FakeAgent> {
  const first = entries[0]?.seqStart;
  return makeTimelinePage(entries, {
    startCursor: first === undefined ? null : { epoch: EPOCH, seq: first },
    agent: { status: "idle" },
    ...extra,
  });
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
async function loadInitial(
  t: ReturnType<typeof mount>,
  entries: RawTimelinePageEntry[],
  extra = {},
) {
  t.subs.at(-1)!.ready.resolve();
  await settle();
  t.requests.at(-1)!.respond(page(entries, extra));
  await settle();
  t.flushFrames();
}

async function seedMultiPageThread(t: ReturnType<typeof mount>, networkHasOlder = false) {
  await loadInitial(t, turnEntries(21, 30), { hasOlder: true });
  void t.session.loadOlder();
  t.requests.at(-1)!.respond(page(turnEntries(11, 20), { hasOlder: true }));
  await settle();
  void t.session.loadOlder();
  t.requests.at(-1)!.respond(
    page(turnEntries(1, 10), {
      hasOlder: networkHasOlder,
      startCursor: networkHasOlder ? { epoch: EPOCH, seq: 1 } : null,
    }),
  );
  await settle();
}

async function reloadMiddleTurns(t: ReturnType<typeof mount>) {
  const older = t.session.loadOlder();
  const request = must(t.requests.at(-1));
  expect(request.opts).toMatchObject({ direction: "before", cursor: { epoch: EPOCH, seq: 81 } });
  request.respond(page(turnEntries(11, 20), { hasOlder: true }));
  await older;
}

interface SwitchFrame {
  count: number;
  ready: boolean;
  loading: boolean;
  leaving: boolean;
}

function watchFrames(t: ReturnType<typeof mount>) {
  const frames: SwitchFrame[] = [];
  createRoot((dispose) => {
    disposers.push(dispose);
    createEffect(
      () => ({
        count: t.session.items().length,
        ready: t.session.ready(),
        loading: t.session.loading(),
        leaving: t.session.leaving(),
      }),
      (frame) => {
        frames.push(frame);
      },
    );
  });
  return frames;
}

async function startHeldSwitch() {
  vi.useRealTimers();
  const a = nextThread();
  const b = nextThread();
  const t = mount(a);
  await loadInitial(t, [user(1, "from a"), reply(2, "a reply")]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const frames = watchFrames(t);
  t.setThreadId(b);
  t.subs.at(-1)!.ready.resolve();
  await drain();
  const arrive = async (text = "from b") => {
    t.requests.at(-1)!.respond(page([user(1, text)]));
    await drain();
    t.flushFrames();
  };
  return { t, a, b, frames, arrive };
}

const blanked = (frames: SwitchFrame[]) =>
  frames.some((f) => f.count === 0 || !f.ready || f.loading);
const isBehind = (t: ReturnType<typeof mount>) => t.session.behind();
const recovering = (t: ReturnType<typeof mount>) =>
  !timelineAtBottom({
    ready: t.session.ready(),
    failed: t.session.loadError() !== null,
    recovering: isBehind(t),
    searching: false,
    atLatest: true,
  });

describe("thread switch hold and arrival", () => {
  it("settles stream markers and holds the outgoing thread on the first render", async () => {
    const a = nextThread();
    const [status, setStatus] = createSignal<RenAgent["status"]>("running");
    const t = mount(a, { status });
    await loadInitial(t, [user(1)]);
    must(t.subs[0]).emit({ type: "turn_started" });
    t.live(2, { type: "assistant_message", text: "Streaming" });
    t.flushFrames();
    const { session } = t;
    expect(session.streamBusy()).toBe(true);
    expect(session.streamingItemKey()).not.toBeNull();
    const frames: unknown[] = [];
    createRoot((dispose) => {
      disposers.push(dispose);
      createRenderEffect(
        () => [
          status(),
          session.streamBusy(),
          session.streamingItemKey(),
          session.switching(),
          session.renderedThreadId(),
          session.liveTurnStartMs(),
          session.turnFloor(),
        ],
        (frame) => {
          frames.push(frame);
        },
      );
    });
    flushSync();
    frames.length = 0;
    setStatus("idle");
    flushSync();
    expect(frames).toEqual([
      ["idle", false, null, false, a, session.liveTurnStartMs(), session.turnFloor()],
    ]);
    frames.length = 0;
    t.setThreadId(nextThread());
    expect(frames).toEqual([["idle", false, null, true, a, null, null]]);
  });

  it("holds previous thread until SWITCH_HOLD_MS, fades for SWITCH_LEAVE_MS, then clears to loading", async () => {
    const { t, a, b } = await startHeldSwitch();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS - 1);
    expect([
      t.session.switching(),
      t.session.leaving(),
      t.session.renderedThreadId(),
      t.session.ready(),
    ]).toEqual([true, false, a, true]);
    await vi.advanceTimersByTimeAsync(1);
    expect([t.session.leaving(), t.session.renderedThreadId(), t.session.items().length]).toEqual([
      true,
      a,
      2,
    ]);
    await vi.advanceTimersByTimeAsync(SWITCH_LEAVE_MS - 1);
    expect(t.session.items()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect([
      t.session.renderedThreadId(),
      t.session.items(),
      t.session.loading(),
      t.session.ready(),
      t.session.leaving(),
    ]).toEqual([b, [], true, false, false]);
  });

  it.each([150, 500, 740])("swaps directly at %ims without fading or blanking", async (ms) => {
    const { t, b, frames, arrive } = await startHeldSwitch();
    await vi.advanceTimersByTimeAsync(ms);
    await arrive();
    expect([
      t.session.renderedThreadId(),
      t.session.switching(),
      t.texts(),
      blanked(frames),
      frames.some((f) => f.leaving),
    ]).toEqual([b, false, ["1:from b"], false, false]);
    expect(t.readyCalls).not.toContain(null);
  });

  it("recovers a switch landing mid-fade and clears stalled switches to loading until arrival", async () => {
    const mid = await startHeldSwitch();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + 40);
    expect(mid.t.session.leaving()).toBe(true);
    await mid.arrive();
    expect([
      mid.t.session.renderedThreadId(),
      mid.t.session.leaving(),
      blanked(mid.frames),
    ]).toEqual([mid.b, false, false]);

    const stalled = await startHeldSwitch();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS);
    expect([stalled.t.session.loading(), stalled.t.readyCalls.at(-1)]).toEqual([true, null]);
    await stalled.arrive();
    expect([
      stalled.t.session.loading(),
      stalled.t.session.ready(),
      stalled.t.readyCalls.at(-1),
    ]).toEqual([false, true, stalled.b]);
  });

  it("keeps hold timer across reconnect during dim, clears on redirect/reconnect during fade, and waits on resync", async () => {
    const dim = await startHeldSwitch();
    await vi.advanceTimersByTimeAsync(500);
    dim.t.reconnect();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS - 500);
    expect(dim.t.session.leaving()).toBe(true);

    const redir = await startHeldSwitch();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    const c = nextThread();
    redir.t.setThreadId(c);
    expect([
      redir.t.session.renderedThreadId(),
      redir.t.session.items(),
      redir.t.session.loading(),
    ]).toEqual([c, [], true]);

    const fadeRec = await startHeldSwitch();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    fadeRec.t.reconnect();
    expect([fadeRec.t.session.leaving(), fadeRec.t.session.loading()]).toEqual([false, true]);

    const resync = await startHeldSwitch();
    const initial = resync.t.requests.at(-1)!;
    await vi.advanceTimersByTimeAsync(780);
    resync.t.resync();
    await drain();
    const newer = resync.t.requests.at(-1)!;
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS - 780);
    initial.respond(page([user(1, "stale")]));
    await drain();
    expect([resync.t.session.items(), resync.t.session.loading()]).toEqual([[], true]);
    newer.respond(page([user(1, "fresh")]));
    await drain();
    resync.t.flushFrames();
    expect(resync.t.texts()).toEqual(["1:fresh"]);
  });

  it.each([
    [0, false],
    [ARRIVAL_AFTER_MS, false],
    [ARRIVAL_AFTER_MS + 1, true],
    [SWITCH_HOLD_MS + 40, true],
    [SWITCH_HOLD_MS + SWITCH_LEAVE_MS, true],
  ])("at %ims sets arrival reveal=%s", async (ms, expected) => {
    const { t, arrive } = await startHeldSwitch();
    await vi.advanceTimersByTimeAsync(ms);
    await arrive();
    expect(t.reveals.at(-1)).toBe(expected);
  });

  it("handles arrival rules for redirected dim, returning to held thread, pinned sent turn, and cached thread after dim", async () => {
    const { t, a, b, arrive } = await startHeldSwitch();
    await vi.advanceTimersByTimeAsync(400);
    t.setThreadId(a);
    expect(t.reveals.at(-1)).toBe(false);

    t.setThreadId(b);
    t.subs.at(-1)!.ready.resolve();
    await drain();
    await vi.advanceTimersByTimeAsync(500);
    expect(t.session.prepareForSentTurn(a)).toBe(false);
    expect(t.session.prepareForSentTurn(b)).toBe(true);
    await arrive();
    expect([t.session.renderedThreadId(), t.reveals.at(-1)]).toEqual([b, false]);

    t.setThreadId(nextThread());
    t.subs.at(-1)!.ready.resolve();
    await drain();
    await vi.advanceTimersByTimeAsync(400);
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.reveals.at(-1)]).toEqual([a, true]);
  });

  it("keeps leaving monotonic when redirecting to an unsettled cached thread and plays arrival on fast-path cached redirects after dimming", async () => {
    const a = nextThread();
    const b = nextThread();
    const c = nextThread();
    const [cold, setCold] = createSignal<string | null>(null);
    const [status, setStatus] = createSignal<Record<string, RenAgent["status"]>>({});
    const t = mount(b, {
      settled: (id) => id !== cold(),
      status: (id) => (id ? (status()[id] ?? "idle") : null),
    });
    await loadInitial(t, [user(1, "from b")]);
    t.setThreadId(a);
    await loadInitial(t, [user(1, "from a")]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

    t.setThreadId(c);
    await vi.advanceTimersByTimeAsync(ARRIVAL_AFTER_MS + 100);
    t.setThreadId(b);
    expect([t.session.renderedThreadId(), t.reveals.at(-1)]).toEqual([b, true]);
    t.flushFrames();

    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.reveals.at(-1)]).toEqual([a, false]);
    t.flushFrames();

    setCold(b);
    t.setThreadId(nextThread());
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    expect([t.session.switching(), t.session.leaving()]).toEqual([true, true]);

    t.setThreadId(b);
    expect([t.session.switching(), t.session.leaving(), t.session.renderedThreadId()]).toEqual([
      true,
      true,
      a,
    ]);
    setStatus({ [b]: "running" });
    await vi.advanceTimersByTimeAsync(STAGE_SETTLE_MS);
    expect([
      t.session.renderedThreadId(),
      t.session.loading(),
      t.session.switching(),
      t.session.leaving(),
    ]).toEqual([b, true, false, false]);
  });
});

describe("switches that share the stage", () => {
  async function startStage(
    cold: (id: string) => boolean = () => false,
    sending?: (id: string) => boolean,
  ) {
    const a = nextThread();
    const b = nextThread();
    const t = mount(b, { settled: (id) => !cold(id), sending });
    await loadInitial(t, [user(1, "from b")]);
    t.setThreadId(a);
    await loadInitial(t, [user(1, "from a"), reply(2, "a reply")]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const frames: string[] = [];
    createRoot((dispose) => {
      disposers.push(dispose);
      createEffect(
        () => {
          const { items, ready, renderedThreadId } = t.session;
          return `${t.stage.presented().threadId}/${renderedThreadId()}/${items().length > 0}/${ready()}`;
        },
        (frame) => {
          if (frames.at(-1) !== frame) frames.push(frame);
        },
      );
    });
    const land = async (entries: RawTimelinePageEntry[]) => {
      t.subs.at(-1)!.ready.resolve();
      await drain();
      t.requests.at(-1)!.respond(page(entries));
      await drain();
    };
    return { t, a, b, frames, land };
  }

  it("lands a cached thread in one step with the stage, at once or when its details settle", async () => {
    const warm = await startStage();
    const firstRender: unknown[] = [];
    const { stage, session } = warm.t;
    createRoot((dispose) => {
      disposers.push(dispose);
      createRenderEffect(
        () => [
          stage.target().threadId,
          stage.presented().threadId,
          session.renderedThreadId(),
          session.switching(),
          warm.t.texts()[0],
        ],
        (frame) => {
          firstRender.push(frame);
        },
      );
    });
    flushSync();
    firstRender.length = 0;
    warm.t.setStuck(false);
    warm.t.write.mockClear();
    warm.t.setThreadId(warm.b);
    expect(warm.t.isStuck()).toBe(true);
    expect(warm.t.write).toHaveBeenCalledOnce();
    expect(firstRender).toEqual([[warm.b, warm.b, warm.b, false, "1:from b"]]);
    expect(warm.frames).toEqual([`${warm.a}/${warm.a}/true/true`, `${warm.b}/${warm.b}/true/true`]);

    vi.useRealTimers();
    let cold = "";
    const s = await startStage((id) => id === cold);
    cold = s.b;
    s.t.setStuck(false);
    s.t.write.mockClear();
    s.t.setThreadId(s.b);
    await vi.advanceTimersByTimeAsync(STAGE_SETTLE_MS - 1);
    expect([s.t.session.renderedThreadId(), s.t.session.switching(), s.t.texts()[0]]).toEqual([
      s.a,
      true,
      "1:from a",
    ]);
    expect(s.t.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.t.isStuck()).toBe(true);
    expect(s.t.write).toHaveBeenCalledOnce();
    expect(s.t.texts()).toEqual(["1:from b"]);
    expect(s.frames).toEqual([`${s.a}/${s.a}/true/true`, `${s.b}/${s.b}/true/true`]);
  });

  it("keeps waiting for the requested tail even if a relist revalidates the cache", async () => {
    const a = nextThread();
    const b = nextThread();
    const [settled, setSettled] = createSignal(true);
    const updatedAt = "2026-12-22T08:00:00.000Z";
    const t = mount(b, { settled });
    await loadInitial(t, [user(1)], { agent: { status: "idle", updatedAt } });
    t.setThreadId(a);
    await loadInitial(t, [user(1, "from a")]);
    reconcileCachedTimelines([{ id: b, status: "running", updatedAt }]);
    setSettled(false);
    t.setThreadId(b);
    reconcileCachedTimelines([{ id: b, status: "idle", updatedAt }]);
    setSettled(true);
    flushSync();
    expect(readCachedTimeline(b)?.stale).toBe(false);
    expect([t.stage.presented().threadId, t.session.renderedThreadId()]).toEqual([a, a]);
    await loadInitial(t, [user(1, "fresh")]);
    expect(t.texts()).toEqual(["1:fresh"]);
  });

  it.each(["during hold", "with selection"])(
    "never presents an outdated page when a cached turn ends %s",
    async (timing) => {
      const a = nextThread();
      const b = nextThread();
      const [running, setRunning] = createSignal(false);
      const threads = () => [
        { id: a, status: "idle" as const },
        { id: b, status: running() ? ("running" as const) : ("idle" as const) },
      ];
      createRoot((dispose) => {
        disposers.push(dispose);
        trackCachedTimelineFreshness({ threads, connState: () => "connected" });
      });
      const t = mount(b, {
        settled: () => true,
        status: (id) => threads().find((thread) => thread.id === id)?.status ?? null,
      });
      await loadInitial(t, [user(1, "partial")]);
      t.setThreadId(a);
      await loadInitial(t, [user(1, "reading")]);
      t.setStuck(false);
      t.write.mockClear();
      setRunning(true);
      flushSync();
      if (timing === "with selection") setRunning(false);
      t.setThreadId(b);
      setRunning(false);
      flushSync();
      expect(readCachedTimeline(b)?.stale).toBe(true);
      expect([t.stage.presented().threadId, t.session.renderedThreadId(), t.texts()]).toEqual([
        a,
        a,
        ["1:reading"],
      ]);
      expect(t.isStuck()).toBe(false);
      expect(t.write).not.toHaveBeenCalled();

      await loadInitial(t, [user(1, "complete")]);
      expect([t.stage.presented().threadId, t.session.renderedThreadId(), t.texts()]).toEqual([
        b,
        b,
        ["1:complete"],
      ]);
      expect(t.isStuck()).toBe(true);
      expect(t.write).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["idle", false],
    ["running", false],
    ["idle", true],
    ["running", true],
  ] as const)(
    "keeps cached rows and reading position on reconnect (status %s, delayed inspector %s)",
    async (status, delayed) => {
      const [turn, setTurn] = createSignal<RenAgent["status"]>("idle");
      const [settled, setSettled] = createSignal(true);
      const id = nextThread();
      const t = mount(id, { settled, status: turn });
      await loadInitial(t, [user(1)]);
      t.setThreadId(nextThread());
      await loadInitial(t, [user(1, "other")]);
      setSettled(!delayed);
      t.setThreadId(id);
      expect(t.session.switching()).toBe(delayed);
      setSettled(true);
      flushSync();
      expect(t.session.renderedThreadId()).toBe(id);
      await loadInitial(t, [user(1)]);
      vi.useFakeTimers();
      setTurn(status);
      flushSync();
      const rows = t.session.items();
      t.setStuck(false);
      t.reveals.length = 0;
      t.setRoute(null);
      t.setRoute(t.client);
      expect([t.isStuck(), t.session.switching(), t.reveals]).toEqual([false, false, []]);
      await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS);
      expect(t.session.items()).toBe(rows);
      expect(t.session.ready()).toBe(true);
    },
  );

  it("keeps a loaded page back until the details settle, then flips once", async () => {
    let cold = "";
    const s = await startStage((id) => id === cold);
    cold = nextThread();
    s.t.setThreadId(cold);
    await s.land([user(1, "from c")]);
    expect([s.t.texts()[0], s.t.stage.presented().threadId]).toEqual(["1:from a", s.a]);
    await vi.advanceTimersByTimeAsync(STAGE_SETTLE_MS);
    expect(s.t.texts()).toEqual(["1:from c"]);
    expect(s.frames).toEqual([`${s.a}/${s.a}/true/true`, `${cold}/${cold}/true/true`]);
  });

  it("moves the whole stage to a slow thread when its loading state replaces the rows", async () => {
    const s = await startStage();
    const slow = nextThread();
    s.t.setThreadId(slow);
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS - 1);
    expect(s.t.stage.presented().threadId).toBe(s.a);
    await vi.advanceTimersByTimeAsync(1);
    expect([
      s.t.stage.presented().threadId,
      s.t.session.renderedThreadId(),
      s.t.session.loading(),
    ]).toEqual([slow, slow, true]);
  });

  it("returns to the thread it still shows without touching its rows or scroll", async () => {
    const s = await startStage();
    const [first] = s.t.session.items();
    s.t.setThreadId(nextThread());
    await vi.advanceTimersByTimeAsync(100);
    s.t.write.mockClear();
    s.t.reveals.length = 0;
    s.t.setStuck(false);
    s.t.setThreadId(s.a);
    expect([
      s.t.session.items()[0] === first,
      s.t.session.switching(),
      s.t.session.ready(),
      s.t.isStuck(),
    ]).toEqual([true, false, true, false]);
    expect([s.t.write.mock.calls.length, s.t.reveals, s.frames]).toEqual([
      0,
      [],
      [`${s.a}/${s.a}/true/true`],
    ]);
  });

  it("keeps an empty thread on screen when the reader comes straight back to it", async () => {
    const s = await startStage();
    const empty = nextThread();
    s.t.setThreadId(empty);
    await s.land([]);
    s.t.flushFrames();
    s.t.setThreadId(nextThread());
    await vi.advanceTimersByTimeAsync(100);
    s.t.setThreadId(empty);
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS);
    expect([
      s.t.session.renderedThreadId(),
      s.t.session.ready(),
      s.t.session.loading(),
      s.t.session.switching(),
    ]).toEqual([empty, true, false, false]);
  });

  it("keeps a failed thread's error, with Retry working, when the reader comes straight back to it", async () => {
    const s = await startStage();
    const broken = nextThread();
    s.t.setThreadId(broken);
    s.t.subs.at(-1)!.ready.resolve();
    await drain();
    s.t.requests.at(-1)!.fail(new Error("Couldn't load"));
    await drain();
    s.t.setThreadId(nextThread());
    s.t.setThreadId(nextThread());
    s.t.setThreadId(broken);
    const { session } = s.t;
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS);
    expect([session.loadError(), session.ready(), session.switching(), session.loading()]).toEqual([
      "Couldn't load",
      true,
      false,
      false,
    ]);
    await s.land([user(1, "recovered")]);
    s.t.flushFrames();
    expect([session.loadError(), s.t.texts(), session.ready()]).toEqual([
      null,
      ["1:recovered"],
      true,
    ]);

    s.t.setThreadId(nextThread());
    s.t.setThreadId(broken);
    expect(session.loadError()).toBeNull();
  });

  it.each([
    ["healthy", null],
    ["failed", "a refused"],
  ])(
    "keeps other threads' failures off a held %s empty thread and its return",
    async (_label, own) => {
      const cold = new Set<string>();
      const s = await startStage((id) => cold.has(id));
      const { session } = s.t;
      const held = nextThread();
      s.t.setThreadId(held);
      await s.land([]);
      s.t.flushFrames();
      if (own) s.t.subs.at(-1)!.emit({ type: "error", error: own });
      for (const error of ["b refused", "c refused"]) {
        const next = nextThread();
        cold.add(next);
        s.t.setThreadId(next);
        s.t.subs.at(-1)!.emit({ type: "error", error });
        expect([session.renderedThreadId(), session.loadError()]).toEqual([held, own]);
      }
      s.t.setThreadId(held);
      expect([session.loadError(), session.switching(), session.ready()]).toEqual([
        own,
        false,
        true,
      ]);
      session.reload();
      flushSync();
      await s.land([user(1, "recovered")]);
      s.t.flushFrames();
      expect([session.loadError(), s.t.texts()]).toEqual([null, ["1:recovered"]]);
    },
  );

  it("keeps a held thread's error when the next one waits on a message being sent", async () => {
    const target = nextThread();
    const s = await startStage(
      (id) => id === target,
      (id) => id === target,
    );
    const { session } = s.t;
    s.t.subs.at(-1)!.emit({ type: "error", error: "a refused" });
    s.t.setThreadId(target);
    expect([session.renderedThreadId(), session.loadError()]).toEqual([s.a, "a refused"]);
    s.t.setThreadId(s.a);
    expect([session.loadError(), s.t.texts()[0]]).toEqual(["a refused", "1:from a"]);
  });

  it("keeps an error shown over a message being sent, before the first page, on a return", async () => {
    const sent = nextThread();
    const s = await startStage(undefined, (id) => id === sent);
    const { session } = s.t;
    s.t.setThreadId(sent);
    s.t.subs.at(-1)!.ready.resolve();
    await drain();
    s.t.subs.at(-1)!.emit({ type: "error", error: "a refused" });
    s.t.setThreadId(nextThread());
    s.t.setThreadId(sent);
    expect([session.renderedThreadId(), session.loadError(), session.loading()]).toEqual([
      sent,
      "a refused",
      false,
    ]);
    await s.land([user(1, "sent")]);
    s.t.flushFrames();
    expect([session.loadError(), s.t.texts()]).toEqual([null, ["1:sent"]]);
  });

  it("lands a thread whose live updates failed during the hold on its error, not on loading", async () => {
    const s = await startStage();
    const { session } = s.t;
    const broken = nextThread();
    s.t.setThreadId(broken);
    s.t.subs.at(-1)!.ready.resolve();
    await drain();
    s.t.subs.at(-1)!.emit({ type: "error", error: "b refused" });
    expect(session.loadError()).toBeNull();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS);
    expect([
      session.renderedThreadId(),
      session.loadError(),
      session.loading(),
      session.ready(),
    ]).toEqual([broken, "b refused", false, true]);
  });

  it("holds a slow thread's loading state while the next one loads, up to its own limit", async () => {
    const s = await startStage();
    const slow = nextThread();
    s.t.setThreadId(slow);
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS);
    const quick = nextThread();
    s.t.setThreadId(quick);
    await vi.advanceTimersByTimeAsync(100);
    expect(s.t.stage.presented().threadId).toBe(slow);
    await s.land([user(1, "from quick")]);
    expect([s.t.stage.presented().threadId, s.t.texts(), s.t.session.ready()]).toEqual([
      quick,
      ["1:from quick"],
      true,
    ]);

    const slower = nextThread();
    s.t.setThreadId(slower);
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS + SWITCH_LEAVE_MS);
    const last = nextThread();
    s.t.setThreadId(last);
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    expect([s.t.stage.presented().threadId, s.t.session.loading()]).toEqual([last, true]);
  });

  it("loads a cold thread behind a draft and shows it with the stage, at its tail", async () => {
    const [draftOpen, setDraftOpen] = createSignal(true);
    const cold = nextThread();
    const t = mount(cold, { settled: () => true, draftOpen });
    setDraftOpen(false);
    flushSync();
    expect([t.stage.presented().kind, t.session.loading()]).toEqual(["draft", false]);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    t.setStuck(false);
    t.requests.at(-1)!.respond(page([user(1, "from cold")]));
    await settle();
    expect([t.stage.presented(), t.session.ready(), t.texts()]).toEqual([
      { kind: "thread", threadId: cold },
      true,
      ["1:from cold"],
    ]);
    expect([t.isStuck(), t.write.mock.calls.length]).toEqual([true, 1]);
  });

  it("keeps a rewind that lands during a held switch, and stays behind across switches until it catches up", async () => {
    let cold = "";
    const s = await startStage((id) => id === cold);
    s.t.setThreadId(s.b);
    cold = s.a;
    s.t.setThreadId(s.a);
    expect(s.t.stage.presented().threadId).toBe(s.b);
    s.t.subs.at(-1)!.emit({ type: "rewind", retireFromSeq: 2, seq: 3 });
    await vi.advanceTimersByTimeAsync(STAGE_SETTLE_MS);
    expect([s.t.session.renderedThreadId(), s.t.texts(), isBehind(s.t)]).toEqual([
      s.a,
      ["1:from a"],
      true,
    ]);

    cold = "";
    s.t.setThreadId(s.b);
    s.t.setThreadId(s.a);
    expect([s.t.texts(), isBehind(s.t), recovering(s.t)]).toEqual([["1:from a"], true, true]);
    await s.land([user(1, "from a")]);
    expect([isBehind(s.t), recovering(s.t)]).toEqual([false, false]);
  });

  it("shows a failed load with the stage", async () => {
    const s = await startStage();
    const broken = nextThread();
    s.t.setThreadId(broken);
    s.t.subs.at(-1)!.ready.resolve();
    await drain();
    s.t.requests.at(-1)!.fail(new Error("Couldn't load"));
    await drain();
    expect([
      s.t.stage.presented().threadId,
      s.t.session.renderedThreadId(),
      s.t.session.loadError(),
    ]).toEqual([broken, broken, "Couldn't load"]);
  });
});

describe("createTimelineSession streaming & pagination", () => {
  it("subscribes before fetching and applies surviving deltas once across out-of-order refetches", async () => {
    const thread = nextThread();
    const t = mount(thread);
    expect([t.subs.length, t.requests.length]).toEqual([1, 0]);
    t.live(3, { type: "assistant_message", text: "stale" });
    t.live(4, { type: "assistant_message", text: "Hel" });
    must(t.subs[0]).ready.resolve();
    await settle();
    t.resync();
    t.live(5, { type: "assistant_message", text: "lo" });
    must(t.requests[1]).respond(page([user(1), reply(2, "Answer"), user(3, "next")]));
    await settle();
    expect(t.texts()).toEqual(["1:prompt 1", "2:Answer", "3:next", "4:Hello"]);
    t.live(6, { type: "assistant_message", text: " world" });
    must(t.requests[0]).respond(page([user(1)]));
    await settle();
    t.flushFrames();
    expect(t.texts()).toEqual(["1:prompt 1", "2:Answer", "3:next", "4:Hello world"]);
    expect(t.readyCalls.filter((id) => id === thread)).toHaveLength(1);
  });

  it("protects running status from stale refetch, flushes single-burst replies before completion refetch, and tracks streaming key", async () => {
    const t = mount(nextThread());
    await loadInitial(t, [user(1), reply(2, "Done")]);
    t.clearStarting.mockClear();
    t.resync();
    must(t.subs[0]).emit({ type: "turn_started" });
    t.requests.at(-1)!.respond(page([user(1), reply(2, "Done")], { agent: { status: "idle" } }));
    await settle();
    expect([t.statuses, t.session.streamBusy(), t.clearStarting.mock.calls.length]).toEqual([
      ["idle", "running"],
      true,
      1,
    ]);

    t.live(3, { type: "assistant_message", text: "Here is **bold", messageId: "m1" });
    t.live(4, makeToolCall("c1", { name: "shell", status: "running" }));
    t.flushFrames();
    expect(t.session.streamingItemKey()).toBeNull();
    t.live(5, { type: "assistant_message", text: " text**", messageId: "m1" }, 3);
    t.flushFrames();
    expect(t.session.streamingItemKey()).toBe(must(t.session.items()[2]).key);
    t.live(6, { type: "user_message", text: "steer" });
    t.flushFrames();
    expect(t.session.streamingItemKey()).toBeNull();

    t.landed.length = 0;
    t.landedFrom.length = 0;
    t.live(7, { type: "assistant_message", text: "Single burst" });
    must(t.subs[0]).emit({ type: "turn_completed" });
    expect([t.landed, t.landedFrom, t.session.streamBusy()]).toEqual([
      [["assistant_message:Single burst"]],
      ["live"],
      false,
    ]);
  });

  it.each([
    ["reset", [user(1), reply(2, "Answer")], false],
    ["bridged", [reply(2, "Answer")], true],
  ] as const)(
    "keeps streaming key when a %s snapshot replays an already flushed chunk, and clears on queued follow-up",
    async (_, entries, hasOlder) => {
      const t = mount(nextThread());
      await loadInitial(t, [user(1)]);
      must(t.subs[0]).emit({ type: "turn_started" });
      t.live(2, { type: "assistant_message", text: "Answer", messageId: "m1" });
      t.flushFrames();
      t.resync();
      t.live(3, { type: "assistant_message", text: " more", messageId: "m1" });
      t.flushFrames();
      const key = must(t.session.items()[1]).key;
      t.requests.at(-1)!.respond(page([...entries], { hasOlder, agent: { status: "running" } }));
      await settle();
      expect([t.texts(), t.session.streamingItemKey()]).toEqual([
        ["1:prompt 1", "2:Answer more"],
        key,
      ]);

      must(t.subs[0]).emit({ type: "turn_completed", nextTurnPending: true });
      expect([
        t.session.streamingItemKey(),
        t.session.streamBusy(),
        t.session.turnCompletions(),
      ]).toEqual([null, true, 1]);
      expect(t.session.liveTurnStartMs()).not.toBeNull();
    },
  );

  it("prunes rewind deltas before ready and lowers confirmed boundary on live rewind", async () => {
    const pre = mount(nextThread());
    pre.live(4, { type: "assistant_message", text: "kept" });
    pre.live(6, { type: "assistant_message", text: "retired" });
    must(pre.subs[0]).emit({ type: "rewind", retireFromSeq: 5, seq: 7 });
    must(pre.subs[0]).ready.resolve();
    await settle();
    must(pre.requests[0]).respond(page([user(1), reply(2, "a"), user(3)]));
    await settle();
    pre.flushFrames();
    expect(pre.texts()).toEqual(["1:prompt 1", "2:a", "3:prompt 3", "4:kept"]);

    const live = mount(nextThread());
    await loadInitial(live, users(100, 119), { hasOlder: true, window: { maxSeq: 120 } });
    live.live(120, { type: "assistant_message", text: "queued" });
    must(live.subs[0]).emit({ type: "rewind", retireFromSeq: 110, seq: 121 });
    live.flushFrames();
    expect(live.session.promptSource(live.session.items()).items.at(-1)?.seqStart).toBe(109);
    expect(live.texts().some((s) => s.includes("queued"))).toBe(false);
    live.requests.at(-1)!.respond(page(users(121, 140), { hasOlder: true }));
    await settle();
    const bridge = live.requests.at(-1)!;
    expect(bridge.opts).toMatchObject({ direction: "before", cursor: { epoch: EPOCH, seq: 121 } });
    bridge.respond(page(users(100, 109), { hasOlder: true }));
    await settle();
    live.flushFrames();
    expect(live.session.items().map((i) => i.seqStart)).toEqual(
      [...users(100, 109), ...users(121, 140)].map((e) => e.seqStart),
    );
  });

  it.each(["live", "older"])(
    "does not restore rewound rows after %s commits while catch-up is pending",
    async (source) => {
      const a = nextThread();
      const t = mount(a);
      await loadInitial(t, users(21, 40), { hasOlder: true });
      t.live(41, { type: "assistant_message", text: "answer" });
      t.flushFrames();
      expect(t.session.streamingItemKey()).not.toBeNull();
      if (source === "older") void t.session.loadOlder();
      t.subs.at(-1)!.emit({ type: "rewind", retireFromSeq: 35, seq: 42 });
      expect(t.session.streamingItemKey()).toBeNull();
      if (source === "older") {
        t.requests[1]!.respond(page(users(1, 20)));
        await drain();
      } else {
        t.live(43, { type: "user_message", text: "new turn" });
        t.flushFrames();
      }
      t.setThreadId(nextThread());
      t.setThreadId(a);
      expect(t.session.items().some((item) => item.seqStart! >= 35 && item.seqStart! <= 41)).toBe(
        false,
      );
      expect(t.session.items().at(-1)?.seqStart).toBe(source === "older" ? 34 : 43);
    },
  );

  it("drops retired rows from both parts of an older page that arrives after a deep rewind", async () => {
    const t = mount(nextThread());
    await loadInitial(t, users(41, 60), { hasOlder: true });
    const older = t.session.loadOlder();
    t.subs.at(-1)!.emit({ type: "rewind", retireFromSeq: 15, seq: 61 });
    t.requests[1]!.respond(page(users(1, 40), { startCursor: null }));
    await older;
    await t.session.loadOlder();
    expect(t.session.items().map((item) => item.seqStart)).toEqual(
      users(1, 14).map((entry) => entry.seqStart),
    );
  });

  it("releases the session with its owner and tolerates explicit disposal", () => {
    const t = mount(nextThread());
    const subscription = must(t.subs[0]);
    t.unmount();
    expect(subscription.release).toHaveBeenCalledOnce();
    t.session.dispose();
    expect(subscription.release).toHaveBeenCalledOnce();
  });

  it("releases subscriptions once, holds offset & ref stability on loadOlder, and queues search paging behind manual load", async () => {
    const a = nextThread();
    const b = nextThread();
    const t = mount(a);
    must(t.subs[0]).ready.resolve();
    await settle();
    t.setThreadId(b);
    expect(must(t.subs[0]).release).toHaveBeenCalledTimes(1);
    await loadInitial(t, users(100, 119), { hasOlder: true });
    const loaded = t.session.items();

    const lengths: number[] = [];
    t.holdOffset.mockImplementationOnce((update) => {
      lengths.push(t.session.items().length);
      update();
      flushSync();
      lengths.push(t.session.items().length);
    });
    const manual = t.session.loadOlder();
    expect(t.session.loadOlder()).toBe(manual);
    const found = t.session.ensureLoaded({ seq: 70, role: "user", count: 1 }, EPOCH, () => true);
    await settle();
    const before = () => t.requests.filter((r) => r.opts.direction === "before");
    expect(before()).toHaveLength(1);
    must(before()[0]).respond(page(users(80, 99), { hasOlder: true }));
    await settle();
    expect([lengths, t.session.items()[20] === loaded[0], before().length]).toEqual([
      [20, 40],
      true,
      2,
    ]);
    must(before()[1]).respond(page(users(60, 79), { hasOlder: true }));
    await expect(found).resolves.toBe(true);
    expect(must(t.session.items()[0]).seqStart).toBe(60);

    t.subs.at(-1)!.emit({ type: "error", error: "Live updates disconnected" });
    expect([t.subs.at(-1)!.release.mock.calls.length, t.session.loadError()]).toEqual([
      1,
      "Live updates disconnected",
    ]);
    expect(t.readyCalls).not.toContain(a);
  });

  it("lands only live deltas (or refetch-caught deltas), never snapshots, earlier pages, or held switches", async () => {
    const t = mount(nextThread());
    await loadInitial(t, users(100, 119), { hasOlder: true });
    t.live(120, { type: "user_message", text: "queued" });
    t.flushFrames();
    expect([t.landed, t.landedFrom]).toEqual([[["user_message:queued"]], ["live"]]);

    t.resync();
    t.live(121, { type: "user_message", text: "dispatched" });
    t.requests
      .at(-1)!
      .respond(
        page(
          [...users(101, 119), user(120, "queued"), user(121, "dispatched"), user(122, "other")],
          { hasOlder: true },
        ),
      );
    await settle();
    t.flushFrames();
    void t.session.loadOlder();
    t.requests.at(-1)!.respond(page(users(80, 99), { hasOlder: true }));
    await settle();
    t.flushFrames();
    expect(t.landed).toEqual([["user_message:queued"], ["user_message:dispatched"]]);
    expect(t.landedFrom).toEqual(["live", "snapshot"]);

    const held = await startHeldSwitch();
    held.t.live(2, { type: "user_message", text: "early" });
    held.t.flushFrames();
    await held.arrive();
    expect(held.t.landed).toEqual([]);
  });

  it("applies multi-entry live batches", () => {
    const base = [
      toTimelineItem({ type: "user_message", text: "hi", messageId: "u1" }, "e:1"),
      toTimelineItem({ type: "assistant_message", text: "Hello", messageId: "a1" }, "e:2"),
    ];
    const applied = applyLiveBatch(base, [
      {
        item: toTimelineItem({ type: "assistant_message", text: " there", messageId: "a1" }, "e:3"),
        epoch: "e",
        seq: 3,
        allowAppend: true,
      },
      {
        item: toTimelineItem(makeToolCall("c1", { status: "running" }), "e:4"),
        epoch: "e",
        seq: 4,
        allowAppend: true,
      },
    ]);
    expect([
      applied.items.length,
      rowText(must(applied.items[1])),
      must(applied.items[2]).key,
      applied.streamingKey,
    ]).toEqual([3, "Hello there", "call:c1", null]);
    const grown = applyLiveBatch(base, [
      {
        item: toTimelineItem({ type: "assistant_message", text: "Start", messageId: "a2" }, "e:5"),
        epoch: "e",
        seq: 5,
        allowAppend: true,
      },
      {
        item: toTimelineItem({ type: "assistant_message", text: " more", messageId: "a2" }, "e:6"),
        epoch: "e",
        seq: 6,
        allowAppend: true,
      },
    ]);
    expect([rowText(must(grown.items[2])), grown.streamingKey]).toEqual(["Start more", "e:5"]);
  });
});

describe("timeline recovery", () => {
  it.each(["pending", "failed"])("retries a %s first page when the peer returns", async (state) => {
    const t = mount(`mini:${nextThread()}`);
    const { session } = t;
    must(t.subs[0]).ready.resolve();
    await drain();
    expect(session.loading()).toBe(true);
    if (state === "failed") {
      must(t.requests[0]).fail(new Error("Disconnected"));
      await drain();
    }
    expect(session.loadError()).toBe(state === "failed" ? "Disconnected" : null);
    t.setRoute(null);
    expect(session.loading()).toBe(false);
    t.setRoute(t.client);
    expect([session.loading(), session.ready(), session.loadError()]).toEqual([true, false, null]);
    await loadInitial(t, [user(1)]);
    expect([session.ready(), t.texts()]).toEqual([true, ["1:prompt 1"]]);
  });

  it("keeps the peer's page and reading position through route loss and refreshes in place", async () => {
    const id = `mini:${nextThread()}`;
    const t = mount(id);
    const { session } = t;
    await loadInitial(t, users(21, 40), { hasOlder: true });
    expect(t.texts()).toHaveLength(20);
    t.setStuck(false);
    const rows = session.items();
    const frames = watchFrames(t);
    t.subs[0]!.emit({ type: "turn_started" });
    t.setRoute(null);
    expect(t.subs[0]!.release).toHaveBeenCalledOnce();
    expect(session.items()).toBe(rows);
    expect([session.renderedThreadId(), session.hasOlder(), session.streamBusy()]).toEqual([
      id,
      true,
      false,
    ]);
    await session.loadOlder();
    expect(t.requests).toHaveLength(1);
    t.setRoute(t.client);
    expect(session.items()[0]).toBe(rows[0]);
    await loadInitial(t, users(21, 41), { hasOlder: true });
    expect(t.texts().at(-1)).toBe("41:prompt 41");
    expect(t.isStuck()).toBe(false);
    expect(blanked(frames)).toBe(false);
    expect(t.readyCalls).toEqual([id]);

    t.setRoute(null);
    t.setThreadId(`gpu:${nextThread()}`);
    expect([session.renderedThreadId(), session.items(), session.hasOlder()]).toEqual([
      null,
      [],
      false,
    ]);
    expect(t.readyCalls.at(-1)).toBeNull();
  });

  it.each(["stale failure first", "fresh success first"])(
    "keeps newer snapshot when first fails late (%s), and fails when newest fails",
    async (order) => {
      const t = mount(nextThread());
      must(t.subs[0]).ready.resolve();
      await settle();
      must(t.subs[0]).emit({ type: "turn_completed" });
      let midLoadError: string | null = null;
      if (order === "stale failure first") {
        must(t.requests[0]).fail(new Error("Timed out"));
        await settle();
        midLoadError = t.session.loadError();
        must(t.requests[1]).respond(page([user(1), reply(2, "fresh")]));
      } else {
        must(t.requests[1]).respond(page([user(1), reply(2, "fresh")]));
        await settle();
        midLoadError = t.session.loadError();
        must(t.requests[0]).fail(new Error("Timed out"));
      }
      expect(midLoadError).toBeNull();
      await settle();
      t.flushFrames();
      expect([t.texts(), t.session.loadError(), isBehind(t)]).toEqual([
        ["1:prompt 1", "2:fresh"],
        null,
        false,
      ]);

      const t2 = mount(nextThread());
      must(t2.subs[0]).ready.resolve();
      await settle();
      must(t2.subs[0]).emit({ type: "turn_completed" });
      must(t2.requests[0]).respond(page([user(1)]));
      await settle();
      must(t2.requests[1]).fail(new Error("Timed out"));
      await settle();
      expect([t2.session.loadError(), isBehind(t2)]).toEqual(["Timed out", true]);
    },
  );

  it.each(["subscription_restored", "replacement", "rewind"] as const)(
    "holds auto-read on %s catch-up across switches and when catch-up fails",
    async (type) => {
      const a = nextThread();
      const b = nextThread();
      const t = mount(a);
      await loadInitial(t, [user(1, "from a")]);
      must(t.subs[0]).emit({ type, epoch: EPOCH, seq: 2, retireFromSeq: 2 });
      const catchUp = t.requests.at(-1)!;
      expect([isBehind(t), t.session.loadError()]).toEqual([true, null]);

      t.setThreadId(b);
      await loadInitial(t, [user(1, "from b")]);
      expect(recovering(t)).toBe(false);

      t.setThreadId(a);
      await settle();
      t.flushFrames();
      expect(recovering(t)).toBe(true);
      catchUp.fail(new Error("Disconnected"));
      t.subs.at(-1)!.ready.resolve();
      await settle();
      t.requests.at(-1)!.respond(page([user(1, "from a"), reply(2, "ok")]));
      await settle();
      t.flushFrames();
      expect([isBehind(t), recovering(t)]).toEqual([false, false]);
    },
  );

  it.each(["turn_completed", "turn_failed", "turn_canceled"] as const)(
    "refreshes once on %s and stays quiet if the current thread is already up to date",
    async (type) => {
      const t = mount(nextThread());
      await loadInitial(t, [user(1, "kept")]);
      t.live(2, { type: "assistant_message", text: "response" });
      expect(t.requests).toHaveLength(1);
      must(t.subs[0]).emit({ type });
      expect(t.requests).toHaveLength(2);
      t.requests.at(-1)!.fail(new Error("Timed out"));
      await settle();
      expect([t.session.loadError(), isBehind(t), t.texts()]).toEqual([
        null,
        false,
        ["1:kept", "2:response"],
      ]);

      t.resync();
      expect(isBehind(t)).toBe(true);
      t.requests.at(-1)!.fail(new Error("Timed out"));
      await settle();
      expect([t.session.loadError(), isBehind(t)]).toEqual(["Timed out", true]);
    },
  );

  it("keeps failed hold on subscription error despite late snapshot, re-surfaces same-message retry failures, and handles cold-fail detach", async () => {
    const thread = nextThread();
    const t = mount(thread);
    await loadInitial(t, [user(1, "kept")]);
    must(t.subs[0]).emit({ type: "subscription_restored" });
    const catchUp = t.requests.at(-1)!;
    must(t.subs[0]).emit({ type: "error", error: "Disconnected" });
    catchUp.respond(page([user(1, "kept"), reply(2, "late")]));
    await settle();
    expect([t.session.loadError(), isBehind(t), recovering(t)]).toEqual([
      "Disconnected",
      true,
      true,
    ]);

    t.session.reload();
    flushSync();
    expect([t.session.loadError(), recovering(t)]).toEqual([null, true]);
    t.subs.at(-1)!.ready.reject(new Error("Disconnected"));
    await settle();
    expect([t.session.loadError(), isBehind(t)]).toEqual(["Disconnected", true]);

    const cold = nextThread();
    const tc = mount(cold);
    must(tc.subs[0]).ready.resolve();
    await settle();
    must(tc.requests[0]).fail(new Error("Timed out"));
    await settle();
    expect(isBehind(tc)).toBe(true);
    tc.setThreadId(nextThread());
    await loadInitial(tc, [user(1, "other")]);
    expect(isBehind(tc)).toBe(false);
    tc.setThreadId(cold);
    await loadInitial(tc, [user(1, "warm")]);
    expect([isBehind(tc), tc.session.loadError()]).toEqual([false, null]);
  });

  it("isolates recovery across concurrent mounts, protects active thread from eviction, and clears evicted failed records", async () => {
    const shared = nextThread();
    const stage = mount(shared);
    await loadInitial(stage, [user(1, "v1")]);
    const peek = mount(shared);
    await loadInitial(peek, [user(1, "v1")]);
    peek.subs.at(-1)!.emit({ type: "subscription_restored" });
    const peekCatchUp = peek.requests.at(-1)!;
    stage.session.reload();
    flushSync();
    await loadInitial(stage, [user(1, "v1"), reply(2, "fresh")]);
    expect([stage, peek].map((t) => [isBehind(t), t.session.loadError()])).toEqual([
      [false, null],
      [true, null],
    ]);
    peekCatchUp.fail(new Error("Disconnected"));
    await settle();
    expect([isBehind(peek), peek.session.loadError()]).toEqual([true, "Disconnected"]);

    const evicted = nextThread();
    const ev = mount(evicted);
    await loadInitial(ev, [user(1, "evicted")]);
    must(ev.subs[0]).emit({ type: "subscription_restored" });
    ev.requests.at(-1)!.fail(new Error("Disconnected"));
    await settle();
    for (let i = 0; i < MAX_CACHED_THREADS + 1; i++) {
      ev.setThreadId(nextThread());
      ev.subs.at(-1)!.ready.resolve();
      await drain();
      ev.requests.at(-1)!.respond(page([user(1, `other ${i}`)]));
      await drain();
      ev.flushFrames();
    }
    expect(readCachedTimeline(evicted)).toBeUndefined();
    ev.setThreadId(evicted);
    await loadInitial(ev, [user(1, "evicted")]);
    ev.subs.at(-1)!.emit({ type: "turn_completed" });
    ev.requests.at(-1)!.fail(new Error("Timed out"));
    await settle();
    expect([isBehind(ev), ev.session.loadError()]).toEqual([false, null]);
    expect([isBehind(peek), peek.session.loadError()]).toEqual([true, "Disconnected"]);
  });

  it("keeps cursor on older error and drops older failure after replacement or switch", async () => {
    const t = mount(nextThread());
    await loadInitial(t, users(100, 119), { hasOlder: true });
    void t.session.loadOlder();
    t.requests.at(-1)!.fail(new Error("Timed out"));
    await settle();
    expect(t.session.olderError()).toBe("Timed out");

    void t.session.loadOlder();
    const retry = t.requests.at(-1)!;
    expect(retry.opts.cursor).toEqual({ epoch: EPOCH, seq: 100 });
    must(t.subs[0]).emit({ type: "replacement", epoch: EPOCH });
    t.requests.at(-1)!.respond(page(users(110, 129), { hasOlder: true }));
    await settle();
    retry.fail(new Error("Timed out"));
    await settle();
    expect(t.session.olderError()).toBeNull();
  });

  it("finalizes held switch on subscription error when initial fetch later rejects", async () => {
    const a = nextThread();
    const b = nextThread();
    const t = mount(a);
    await loadInitial(t, [user(1, "from a")]);
    t.setThreadId(b);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    const initial = t.requests.at(-1)!;
    t.subs.at(-1)!.emit({ type: "error", error: "Live updates disconnected" });
    initial.fail(new Error("Timed out"));
    await settle();
    expect([
      t.session.renderedThreadId(),
      t.session.switching(),
      t.session.ready(),
      t.session.loadError(),
    ]).toEqual([b, false, true, "Live updates disconnected"]);
    expect(isBehind(t)).toBe(true);
  });
});

describe("stale cached thread switch", () => {
  async function awayFromCachedThread(
    seedA: (t: ReturnType<typeof mount>) => Promise<void> = (t) =>
      loadInitial(t, [user(1, "from a"), reply(2, "partial")]),
  ) {
    const a = nextThread();
    const b = nextThread();
    const statusById = new Map<string, RenAgent["status"]>();
    const [threads, setThreads] = createSignal<{ id: string; status: RenAgent["status"] }[]>([
      { id: a, status: "idle" },
      { id: b, status: "idle" },
    ]);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const t = mount(a, { status: (id) => (id ? (statusById.get(id) ?? null) : null), connState });
    createRoot((dispose) => {
      disposers.push(dispose);
      trackCachedTimelineFreshness({ threads, connState });
    });
    await seedA(t);
    t.setThreadId(b);
    await loadInitial(t, [user(1, "from b")]);
    const shownA: string[] = [];
    createRoot((dispose) => {
      disposers.push(dispose);
      createEffect(
        () => (t.session.renderedThreadId() === a ? t.texts().join(" ") : null),
        (value) => {
          if (value !== null) shownA.push(value);
        },
      );
    });
    return { t, a, b, statusById, setThreads, setConnState, shownA };
  }
  const freshA = ["1:from a", "2:partial done", "3:final"];

  it("still paints an unchanged cached thread on the first frame", async () => {
    const { t, a } = await awayFromCachedThread();
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.texts()]).toEqual([a, ["1:from a", "2:partial"]]);
  });

  it("still paints a thread on the first frame after its turn finishes while it is open", async () => {
    const { t, a, b, setThreads } = await awayFromCachedThread();
    t.setThreadId(a);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    t.requests.at(-1)!.respond(page([user(1, "from a"), reply(2, "partial")]));
    await settle();
    t.flushFrames();
    setThreads([
      { id: a, status: "running" },
      { id: b, status: "idle" },
    ]);
    flushSync();
    setThreads([
      { id: a, status: "idle" },
      { id: b, status: "idle" },
    ]);
    flushSync();
    await settle();
    t.setThreadId(b);
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([a, false]);
  });

  it.each([
    [
      "running when opened",
      (s: Awaited<ReturnType<typeof awayFromCachedThread>>) => s.statusById.set(s.a, "running"),
    ],
    [
      "finished in the background",
      (s: Awaited<ReturnType<typeof awayFromCachedThread>>) => {
        s.setThreads([
          { id: s.a, status: "running" },
          { id: s.b, status: "idle" },
        ]);
        flushSync();
        s.setThreads([
          { id: s.a, status: "idle" },
          { id: s.b, status: "idle" },
        ]);
        flushSync();
      },
    ],
    [
      "cached before a reconnect",
      (s: Awaited<ReturnType<typeof awayFromCachedThread>>) => {
        s.setConnState("reconnecting");
        flushSync();
        s.setConnState("connected");
        flushSync();
      },
    ],
    [
      "back from an offline host",
      (s: Awaited<ReturnType<typeof awayFromCachedThread>>) => {
        s.setThreads([{ id: s.b, status: "idle" }]);
        flushSync();
        s.setThreads([
          { id: s.a, status: "idle" },
          { id: s.b, status: "idle" },
        ]);
        flushSync();
      },
    ],
  ])(
    "holds a thread %s and reveals its fresh tail once without painting the stale cache",
    async (_label, makeStale) => {
      const s = await awayFromCachedThread();
      const { t, a, b } = s;
      makeStale(s);
      await settle();
      t.setThreadId(a);
      expect([t.session.renderedThreadId(), t.session.switching(), t.texts()]).toEqual([
        b,
        true,
        ["1:from b"],
      ]);
      const revealsBefore = t.reveals.length;
      t.subs.at(-1)!.ready.resolve();
      await settle();
      t.requests
        .at(-1)!
        .respond(page([user(1, "from a"), reply(2, "partial done"), reply(3, "final")]));
      await settle();
      t.flushFrames();
      expect([t.session.renderedThreadId(), t.session.switching(), t.texts()]).toEqual([
        a,
        false,
        freshA,
      ]);
      expect([s.shownA, t.reveals.length - revealsBefore]).toEqual([[freshA.join(" ")], 1]);
    },
  );

  it("keeps holding across a reload and paints the stale cache only when the hold expires", async () => {
    const { t, a, b, statusById } = await awayFromCachedThread();
    statusById.set(a, "running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    t.setThreadId(a);
    await vi.advanceTimersByTimeAsync(300);
    t.reconnect();
    t.subs.at(-1)!.ready.resolve();
    await drain();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS - 301);
    expect(t.session.renderedThreadId()).toBe(b);
    await vi.advanceTimersByTimeAsync(1);
    expect([t.session.renderedThreadId(), t.texts()]).toEqual([a, ["1:from a", "2:partial"]]);
    t.requests
      .at(-1)!
      .respond(page([user(1, "from a"), reply(2, "partial done"), reply(3, "final")]));
    await drain();
    t.flushFrames();
    expect(t.texts()).toEqual(freshA);
  });

  it("fetches one tail for a stale thread whose hold expires before its subscription is ready", async () => {
    const { t, a, statusById } = await awayFromCachedThread();
    statusById.set(a, "running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const before = t.requests.length;
    t.setThreadId(a);
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    expect(t.texts()).toEqual(["1:from a", "2:partial"]);
    t.subs.at(-1)!.ready.resolve();
    await drain();
    t.requests.at(-1)!.respond(page(users(100, 160), { hasOlder: true }));
    await drain();
    t.flushFrames();
    expect(t.requests.slice(before).map((r) => r.opts.direction)).toEqual(["tail"]);
    expect([must(t.session.items()[0]).seqStart, t.session.items().length]).toEqual([141, 20]);
  });

  it("keeps holding for a second page when the first arrived in time, then falls back if it never lands", async () => {
    const { t, a, b, statusById } = await awayFromCachedThread();
    statusById.set(a, "running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const holdForSecondPage = async () => {
      t.setThreadId(a);
      t.subs.at(-1)!.ready.resolve();
      await drain();
      t.requests.at(-1)!.respond(page(turnEntries(30, 31), { hasOlder: true }));
      await drain();
      expect(t.requests.at(-1)!.opts.direction).toBe("before");
      await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
      expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([b, true]);
    };
    await holdForSecondPage();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    expect(t.texts()).toEqual(["1:from a", "2:partial"]);

    t.setThreadId(b);
    t.subs.at(-1)!.ready.resolve();
    await drain();
    t.requests.at(-1)!.respond(page([user(1, "from b")]));
    await drain();
    t.flushFrames();
    await holdForSecondPage();
    t.requests.at(-1)!.respond(page(turnEntries(10, 29)));
    await drain();
    t.flushFrames();
    expect([t.session.renderedThreadId(), rowText(t.session.items().at(-1)!)]).toEqual([
      a,
      "reply 31",
    ]);
  });

  it("extends a hold once at most, however many pages arrive while a turn finishes", async () => {
    const { t, a, b, statusById } = await awayFromCachedThread();
    statusById.set(a, "running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    t.setThreadId(a);
    t.subs.at(-1)!.ready.resolve();
    await drain();
    const firstPage = t.requests.at(-1)!;
    t.subs.at(-1)!.emit({ type: "turn_completed" });
    await drain();
    firstPage.respond(page([user(1, "superseded")]));
    await drain();
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([b, true]);
    t.requests.at(-1)!.respond(page(turnEntries(30, 31), { hasOlder: true }));
    await drain();
    expect(t.requests.at(-1)!.opts.direction).toBe("before");
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    expect([t.session.renderedThreadId(), t.texts()]).toEqual([a, ["1:from a", "2:partial"]]);
  });

  it("keeps the rows a reader scrolled to in a stale fallback when the fresh tail continues them", async () => {
    const { t, a, statusById } = await awayFromCachedThread(seedMultiPageThread);
    statusById.set(a, "running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    t.setThreadId(a);
    t.subs.at(-1)!.ready.resolve();
    await drain();
    const tail = t.requests.at(-1)!;
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    t.flushFrames();
    t.setStuck(false);
    await reloadMiddleTurns(t);
    const readingFrom = must(t.session.items()[0]).seqStart;
    tail.respond(page(turnEntries(20, 31), { hasOlder: true }));
    await drain();
    t.flushFrames();
    expect([must(t.session.items()[0]).seqStart, t.session.items().at(-1)!.seqStart]).toEqual([
      readingFrom,
      124,
    ]);
  });

  it.each([
    [
      "a freshly mounted timeline",
      (s: Awaited<ReturnType<typeof awayFromCachedThread>>) =>
        Promise.resolve(mount(s.a, { status: () => "running" })),
    ],
    [
      "another thread's empty error",
      async (s: Awaited<ReturnType<typeof awayFromCachedThread>>) => {
        s.t.setThreadId(nextThread());
        s.t.subs.at(-1)!.ready.resolve();
        await drain();
        s.t.requests.at(-1)!.fail(new Error("Thread not found"));
        await drain();
        s.t.setThreadId(s.a);
        return s.t;
      },
    ],
    [
      "a cold switch fading out",
      async (s: Awaited<ReturnType<typeof awayFromCachedThread>>) => {
        s.t.setThreadId(nextThread());
        await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
        s.t.setThreadId(s.a);
        return s.t;
      },
    ],
  ])(
    "paints a running thread's cache when the hold expires after opening it from %s",
    async (_label, open) => {
      const s = await awayFromCachedThread();
      s.statusById.set(s.a, "running");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      const t = await open(s);
      await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS - 1);
      expect([t.session.renderedThreadId(), t.texts(), t.session.loading()]).toEqual([
        s.a,
        [],
        true,
      ]);
      await vi.advanceTimersByTimeAsync(1);
      expect([t.session.renderedThreadId(), t.texts(), t.session.loading()]).toEqual([
        s.a,
        ["1:from a", "2:partial"],
        false,
      ]);
    },
  );

  it.each([
    [
      "its tail fails",
      async (t: ReturnType<typeof mount>) => {
        t.subs.at(-1)!.ready.resolve();
        await settle();
        t.requests.at(-1)!.fail(new Error("Thread not found"));
      },
    ],
    [
      "its subscription fails",
      async (t: ReturnType<typeof mount>) => {
        t.subs.at(-1)!.ready.reject(new Error("Thread not found"));
      },
    ],
  ])(
    "keeps a held stale thread's cached rows under the error when %s before the hold expires",
    async (_label, fail) => {
      const { t, a, statusById } = await awayFromCachedThread();
      statusById.set(a, "running");
      t.setThreadId(a);
      await fail(t);
      await settle();
      t.flushFrames();
      expect([t.session.renderedThreadId(), t.texts(), t.session.loadError()]).toEqual([
        a,
        ["1:from a", "2:partial"],
        "Thread not found",
      ]);
    },
  );

  it("keeps a held stale thread's cached rows when a send lands during the hold", async () => {
    const { t, a, statusById } = await awayFromCachedThread();
    statusById.set(a, "running");
    t.setThreadId(a);
    t.session.prepareForSentTurn(a);
    flushSync();
    expect([t.session.renderedThreadId(), t.session.switching(), t.texts()]).toEqual([
      a,
      false,
      ["1:from a", "2:partial"],
    ]);
  });

  it("defers a closed thread's refresh until selection after a rewind", async () => {
    const { t, a, b, statusById, setThreads } = await awayFromCachedThread();
    statusById.set(a, "running");
    setThreads([
      { id: a, status: "running" },
      { id: b, status: "idle" },
    ]);
    flushSync();
    await settle();
    t.setThreadId(a);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    t.subs.at(-1)!.emit({ type: "rewind", retireFromSeq: 5, seq: 7 });
    t.setThreadId(b);
    await settle();
    const before = t.requests.length;
    statusById.set(a, "idle");
    setThreads([
      { id: a, status: "idle" },
      { id: b, status: "idle" },
    ]);
    flushSync();
    await settle();
    expect(t.requests).toHaveLength(before);
    t.setThreadId(a);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    expect(t.requests.slice(before).map((r) => r.threadId)).toEqual([a]);
  });

  it("keeps history contiguous when a stale fallback's fresh tail lands while an older page loads", async () => {
    const { t, a, statusById } = await awayFromCachedThread((seed) =>
      loadInitial(seed, users(101, 120), { hasOlder: true }),
    );
    statusById.set(a, "running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    t.setThreadId(a);
    t.subs.at(-1)!.ready.resolve();
    await drain();
    const tail = t.requests.at(-1)!;
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    t.flushFrames();
    const older = t.session.loadOlder();
    await drain();
    const olderPage = t.requests.at(-1)!;
    tail.respond(page(users(105, 130), { hasOlder: true }));
    await drain();
    t.flushFrames();
    olderPage.respond(page(users(81, 100), { hasOlder: true }));
    await older;
    await drain();
    expect(t.session.items().map((item) => item.seqStart)).toEqual(
      Array.from({ length: 50 }, (_, i) => 81 + i),
    );
  });

  it("measures every row it mounts when the reader pages older while a fallback's fresh tail is measuring", async () => {
    const a = nextThread();
    const b = nextThread();
    const statusById = new Map<string, RenAgent["status"]>();
    const gate = Promise.withResolvers<void>();
    let gated = false;
    const t = mount(a, {
      status: (id) => (id ? (statusById.get(id) ?? null) : null),
      measure: () => {
        if (!gated) return Promise.resolve();
        gated = false;
        return gate.promise;
      },
    });
    await loadInitial(t, users(101, 120), { hasOlder: true });
    t.setThreadId(b);
    await loadInitial(t, [user(1, "from b")]);
    statusById.set(a, "running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    t.setThreadId(a);
    t.subs.at(-1)!.ready.resolve();
    await drain();
    const tail = t.requests.at(-1)!;
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    t.flushFrames();
    gated = true;
    const measuredBefore = t.measured.length;
    tail.respond(page(users(105, 254), { hasOlder: true }));
    await drain();
    void t.session.loadOlder();
    await drain();
    gate.resolve();
    await drain();
    t.flushFrames();
    const measuredSeqs = new Set(
      t.measured
        .slice(measuredBefore)
        .flat()
        .map((item) => item.seqStart),
    );
    const unmeasured = t.session
      .items()
      .filter((item) => (item.seqStart ?? 0) > 120 && !measuredSeqs.has(item.seqStart));
    expect([t.session.items().at(-1)!.seqStart, unmeasured.length]).toEqual([254, 0]);
  });

  it("keeps a stale fallback stale when the reader drains its older rows before the fresh tail lands", async () => {
    const { t, a, b, setThreads } = await awayFromCachedThread(seedMultiPageThread);
    setThreads([{ id: b, status: "idle" }]);
    flushSync();
    setThreads([
      { id: a, status: "idle" },
      { id: b, status: "idle" },
    ]);
    flushSync();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    t.setThreadId(a);
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    t.flushFrames();
    t.setStuck(false);
    await reloadMiddleTurns(t);
    t.setThreadId(b);
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([b, true]);
  });

  it("keeps a held thread stale when its turn finishes before the switch is abandoned", async () => {
    const { t, a, b, statusById, setThreads } = await awayFromCachedThread();
    statusById.set(a, "running");
    setThreads([
      { id: a, status: "running" },
      { id: b, status: "idle" },
    ]);
    flushSync();
    await settle();
    t.setThreadId(a);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    statusById.set(a, "idle");
    setThreads([
      { id: a, status: "idle" },
      { id: b, status: "idle" },
    ]);
    flushSync();
    await settle();
    t.setThreadId(b);
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([b, true]);
  });

  it("marks an open thread stale on reconnect so leaving before its catch-up lands holds it next time", async () => {
    const a = nextThread();
    const b = nextThread();
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const t = mount(a, { connState });
    createRoot((dispose) => {
      disposers.push(dispose);
      trackCachedTimelineFreshness({
        threads: () => [
          { id: a, status: "idle" },
          { id: b, status: "idle" },
        ],
        connState,
      });
    });
    await loadInitial(t, [user(1, "from a"), reply(2, "partial")]);
    setConnState("reconnecting");
    flushSync();
    setConnState("connected");
    flushSync();
    await settle();
    t.setThreadId(b);
    await loadInitial(t, [user(1, "from b")]);
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([b, true]);
  });

  it("paints saved rows at once after a reconnect only when their own host lists the thread unchanged", async () => {
    const seenAt = "2026-12-22T08:00:00.000Z";
    const { t, a, b, setThreads, setConnState } = await awayFromCachedThread((mounted) =>
      loadInitial(mounted, [user(1, "from a"), reply(2, "partial")], {
        agent: { status: "idle", updatedAt: seenAt },
      }),
    );
    const idle = (id: string, updatedAt = seenAt) => ({ id, status: "idle" as const, updatedAt });
    const opensAtOnce = async () => {
      t.setThreadId(a);
      const shown = t.session.renderedThreadId() === a;
      t.setThreadId(b);
      await loadInitial(t, [user(1, "from b")]);
      expect(t.session.renderedThreadId()).toBe(b);
      return shown;
    };
    const drop = () => {
      setConnState("reconnecting");
      flushSync();
      setConnState("connected");
      flushSync();
    };
    drop();
    expect(await opensAtOnce()).toBe(false);
    reconcileCachedTimelines([idle(b)]);
    setThreads([
      { id: a, status: "idle" },
      { id: b, status: "idle" },
    ]);
    flushSync();
    expect(await opensAtOnce()).toBe(false);
    reconcileCachedTimelines([{ ...idle(a), status: "running" }]);
    expect(await opensAtOnce()).toBe(false);
    reconcileCachedTimelines([idle(a)]);
    expect(await opensAtOnce()).toBe(true);
    reconcileCachedTimelines([idle(a, "2026-12-22T08:00:00.001Z")]);
    expect(await opensAtOnce()).toBe(false);
  });

  it("holds a thread tapped just after a drop, and paints its saved rows at once in a longer outage", async () => {
    const { t, a, b, setConnState } = await awayFromCachedThread();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    setConnState("reconnecting");
    flushSync();
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([b, true]);
    t.setThreadId(b);
    await vi.advanceTimersByTimeAsync(RECONNECT_HOLD_MS + 1);
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.texts()]).toEqual([a, ["1:from a", "2:partial"]]);
  });

  it("holds the thread that was open at the drop when the reader leaves it and comes straight back", async () => {
    const a = nextThread();
    const b = nextThread();
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const t = mount(b, { connState });
    createRoot((dispose) => {
      disposers.push(dispose);
      trackCachedTimelineFreshness({
        threads: () => [
          { id: a, status: "idle" },
          { id: b, status: "idle" },
        ],
        connState,
      });
    });
    await loadInitial(t, [user(1, "from b")]);
    t.setThreadId(a);
    await loadInitial(t, [user(1, "from a"), reply(2, "partial")]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    setConnState("reconnecting");
    flushSync();
    t.setThreadId(b);
    await vi.advanceTimersByTimeAsync(SWITCH_HOLD_MS);
    expect(t.session.renderedThreadId()).toBe(b);
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([b, true]);
  });

  it("holds a stale thread on a connected host after a thread whose own host was offline", async () => {
    const { t, a, b, statusById, setConnState } = await awayFromCachedThread();
    statusById.set(a, "running");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    setConnState("reconnecting");
    flushSync();
    await vi.advanceTimersByTimeAsync(RECONNECT_HOLD_MS + 1);

    setConnState("connected");
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([b, true]);
  });

  it("paints saved rows at once in a timeline that opened partway through an outage", async () => {
    const seeded = await awayFromCachedThread();
    seeded.setConnState("reconnecting");
    flushSync();
    seeded.t.unmount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const t = mount(seeded.b, { connState: () => "reconnecting" });
    await vi.advanceTimersByTimeAsync(RECONNECT_HOLD_MS + 1);
    t.setThreadId(seeded.a);
    expect([t.session.renderedThreadId(), t.texts()]).toEqual([
      seeded.a,
      ["1:from a", "2:partial"],
    ]);
  });

  it("changes the prompt connection key when the same client reconnects", async () => {
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const t = mount(nextThread(), { connState });
    await loadInitial(t, users(100, 119), { hasOlder: true });
    const source = () => t.session.promptSource(t.session.items());
    const before = source();
    setConnState("reconnecting");
    flushSync();
    expect(source().client).toBeNull();
    setConnState("connected");
    flushSync();
    expect(source().client).toBe(before.client);
    expect(source().connection).not.toBe(before.connection);
  });

  it("keeps a reader in place when a second drop fails the catch-up after a reconnect", async () => {
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const t = mount(nextThread(), { connState });
    const rows = [user(1), reply(2, "read"), user(3), reply(4, "latest")];
    await loadInitial(t, rows);
    t.setStuck(false);
    setConnState("reconnecting");
    flushSync();
    setConnState("connected");
    flushSync();
    t.subs.at(-1)!.emit({ type: "subscription_restored" });
    await settle();
    setConnState("reconnecting");
    flushSync();
    for (const request of t.requests.slice(1)) request.fail(new Error("Connection lost"));
    await settle();
    setConnState("connected");
    flushSync();
    await settle();
    t.subs.at(-1)!.ready.resolve();
    await settle();
    t.requests.at(-1)!.respond(page(rows));
    await settle();
    t.flushFrames();
    expect([t.isStuck(), t.texts().length, t.session.loadError()]).toEqual([false, 4, null]);
  });

  it("asks for the first page again right away when the connection returns before the subscription answered", async () => {
    const { t, a, setConnState } = await awayFromCachedThread();
    setConnState("reconnecting");
    flushSync();
    const before = t.requests.length;
    t.setThreadId(a);
    await drain();
    t.requests.at(-1)!.fail(new Error("Not connected"));
    await drain();
    setConnState("connected");
    flushSync();
    await drain();
    expect(t.requests.length - before).toBe(2);
    t.requests
      .at(-1)!
      .respond(page([user(1, "from a"), reply(2, "partial done"), user(3, "final")]));
    t.subs.at(-1)!.ready.resolve();
    await settle();
    t.flushFrames();
    expect([t.requests.length - before, t.texts()]).toEqual([2, freshA]);
  });

  it("retries a failed first page when the initial reconnect succeeds", async () => {
    const [connState, setConnState] = createSignal<DaemonConnState>("reconnecting");
    const t = mount(nextThread(), { connState });
    await drain();
    must(t.requests[0]).fail(new Error("Not connected"));
    await drain();
    expect(t.requests).toHaveLength(1);
    setConnState("connected");
    await drain();
    expect(t.requests).toHaveLength(2);
    await loadInitial(t, [user(1)]);
    expect(t.texts()).toEqual(["1:prompt 1"]);
  });

  it("keeps a first page queued while connecting instead of asking twice when the connection opens", async () => {
    const [connState, setConnState] = createSignal<DaemonConnState>("reconnecting");
    const t = mount(nextThread(), { connState });
    await drain();
    setConnState("connecting");
    flushSync();
    setConnState("connected");
    flushSync();
    await drain();
    expect(t.requests.length).toBe(1);
    must(t.requests[0]).respond(page([user(1)]));
    must(t.subs[0]).ready.resolve();
    await settle();
    expect([t.requests.length, t.texts()]).toEqual([1, ["1:prompt 1"]]);
  });

  it("keeps an open thread stale when its refresh commits during a disconnect", async () => {
    const a = nextThread();
    const b = nextThread();
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const gate = Promise.withResolvers<void>();
    let gated = false;
    const t = mount(a, { connState, measure: () => (gated ? gate.promise : Promise.resolve()) });
    createRoot((dispose) => {
      disposers.push(dispose);
      trackCachedTimelineFreshness({
        threads: () => [
          { id: a, status: "idle" },
          { id: b, status: "idle" },
        ],
        connState,
      });
    });
    await loadInitial(t, [user(1, "from a"), reply(2, "partial")]);
    gated = true;
    t.resync();
    await settle();
    t.requests.at(-1)!.respond(page([user(1, "from a"), reply(2, "partial")]));
    await settle();
    setConnState("reconnecting");
    flushSync();
    gated = false;
    gate.resolve();
    await settle();
    setConnState("connected");
    flushSync();
    await settle();
    t.setThreadId(b);
    await loadInitial(t, [user(1, "from b")]);
    t.setThreadId(a);
    expect([t.session.renderedThreadId(), t.session.switching()]).toEqual([b, true]);
  });
});

describe("first page behind the subscribe", () => {
  it("asks for the first page before the subscription answers and lands it without a second request", async () => {
    const t = mount(nextThread());
    await drain();
    expect(t.requests.map((r) => r.opts)).toEqual([
      { direction: "tail", limit: 150, wholeTurns: true },
    ]);
    must(t.requests[0]).respond(page([user(1), reply(2, "Answer")]));
    await settle();
    expect(t.texts()).toEqual([]);
    t.live(3, { type: "assistant_message", text: " late" });
    must(t.subs[0]).ready.resolve();
    await settle();
    expect([t.requests.length, t.texts()]).toEqual([1, ["1:prompt 1", "2:Answer late"]]);
  });

  it("keeps the load running when the host list its client reads refreshes", async () => {
    const t = mount(nextThread());
    await drain();
    t.relistHosts();
    await drain();
    expect([t.subs.length, t.requests.length]).toEqual([1, 1]);
  });

  it("asks again once subscribed when the early request failed first", async () => {
    const t = mount(nextThread());
    await drain();
    must(t.requests[0]).fail(new Error("Not connected"));
    await settle();
    expect(t.session.loadError()).toBeNull();
    must(t.subs[0]).ready.resolve();
    await settle();
    expect(t.requests.length).toBe(2);
    must(t.requests[1]).respond(page([user(1)]));
    await settle();
    expect([t.session.loadError(), t.texts()]).toEqual([null, ["1:prompt 1"]]);
  });

  it("shows a failure of the early request once the subscription has answered", async () => {
    const t = mount(nextThread());
    must(t.subs[0]).ready.resolve();
    await settle();
    must(t.requests[0]).fail(new Error("Thread not found"));
    await settle();
    expect([t.requests.length, t.session.loadError()]).toEqual([1, "Thread not found"]);
  });

  it("keeps a turn that started after the early request running when its idle page lands", async () => {
    const t = mount(nextThread());
    await drain();
    must(t.subs[0]).emit({ type: "turn_started" });
    must(t.subs[0]).ready.resolve();
    must(t.requests[0]).respond(page([user(1)]));
    await settle();
    expect([t.statuses, t.session.streamBusy()]).toEqual([["running"], true]);
  });

  it("replaces an early page that a rewind overtook before the subscription answered", async () => {
    const t = mount(nextThread());
    await drain();
    must(t.subs[0]).emit({ type: "rewind", retireFromSeq: 3, seq: 5 });
    must(t.requests[0]).respond(page([user(1), reply(2, "kept"), user(3, "rewound")]));
    must(t.subs[0]).ready.resolve();
    await settle();
    expect([t.requests.length, t.texts()]).toEqual([2, []]);
    must(t.requests[1]).respond(page([user(1), reply(2, "kept")]));
    await settle();
    expect(t.texts()).toEqual(["1:prompt 1", "2:kept"]);
  });

  it("asks for one early page per burst when threads are skipped before their subscriptions answer", async () => {
    const [a, b, c, d] = [nextThread(), nextThread(), nextThread(), nextThread()];
    const t = mount(a);
    await loadInitial(t, [user(1)]);
    const before = t.requests.length;
    for (const id of [b, c, d]) {
      t.setThreadId(id);
      await drain();
    }
    expect(t.requests.slice(before).map((r) => r.threadId)).toEqual([b]);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    expect(t.requests.slice(before).map((r) => r.threadId)).toEqual([b, d]);
  });
});

describe("initial load retry", () => {
  it.each([
    ["cold", false],
    ["cached", true],
  ])(
    "refetches a failed %s first load once when live events show the thread is reachable",
    async (_label, cachedFirst) => {
      const id = nextThread();
      const other = nextThread();
      const t = mount(cachedFirst ? id : other);
      if (cachedFirst) {
        await loadInitial(t, [user(1, "from id")]);
        t.setThreadId(other);
      }
      await loadInitial(t, [user(1, "other")]);
      t.setThreadId(id);
      t.subs.at(-1)!.ready.resolve();
      await settle();
      t.requests.at(-1)!.fail(new Error("Thread not found"));
      await settle();
      expect(t.session.loadError()).toBe("Thread not found");

      const before = t.requests.length;
      t.live(2, { type: "assistant_message", text: "working" });
      t.live(3, { type: "user_message", text: "next" });
      expect(t.requests.length).toBe(before + 1);
      t.requests.at(-1)!.respond(page([user(1, "from id"), reply(2, "working")]));
      await settle();
      t.flushFrames();
      expect([t.session.loadError(), t.texts()]).toEqual([
        null,
        ["1:from id", "2:working", "3:next"],
      ]);
    },
  );

  it("retries the latest failed load while an older request is still in flight", async () => {
    const t = mount(nextThread());
    must(t.subs[0]).ready.resolve();
    await settle();
    t.resync();
    must(t.requests[1]).fail(new Error("Disconnected"));
    await settle();
    t.live(2, { type: "assistant_message", text: "Hel" });
    const retry = must(t.requests[2]);
    must(t.requests[0]).fail(new Error("Late failure"));
    await settle();
    expect(t.session.loadError()).toBe("Disconnected");
    t.live(3, { type: "assistant_message", text: "lo" });
    retry.respond(page([user(1)]));
    await settle();
    t.flushFrames();
    expect(t.texts()).toEqual(["1:prompt 1", "2:Hello"]);
    expect(t.session.loadError()).toBeNull();
  });

  it("does not retry a first load again after its live-event retry fails", async () => {
    const t = mount(nextThread());
    must(t.subs[0]).ready.resolve();
    await settle();
    must(t.requests[0]).fail(new Error("Thread not found"));
    await settle();
    t.live(2, { type: "assistant_message", text: "working" });
    must(t.requests[1]).fail(new Error("Thread not found"));
    await settle();
    t.live(3, { type: "assistant_message", text: "still working" });
    expect([t.requests.length, t.session.loadError()]).toEqual([2, "Thread not found"]);
  });

  it("reveals the recovered thread at its tail when the retry lands on an empty error", async () => {
    const a = nextThread();
    const b = nextThread();
    const t = mount(a);
    await loadInitial(t, [user(1, "from a"), reply(2, "a reply")]);
    t.setStuck(false);
    t.setThreadId(b);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    t.requests.at(-1)!.fail(new Error("Thread not found"));
    await settle();
    expect([t.session.renderedThreadId(), t.texts()]).toEqual([b, []]);
    const revealsBefore = t.reveals.length;
    t.live(61, { type: "user_message", text: "next" });
    t.requests.at(-1)!.respond(page(users(1, 60), { hasOlder: true }));
    await settle();
    t.flushFrames();
    expect([t.reveals.length - revealsBefore, t.session.items().length, t.texts().at(-1)]).toEqual([
      1,
      20,
      "61:next",
    ]);
  });

  it("keeps a reader in place when a reload lands on a thread that was empty without failing", async () => {
    const t = mount(nextThread());
    await loadInitial(t, []);
    t.setStuck(false);
    const revealsBefore = t.reveals.length;
    t.reconnect();
    t.subs.at(-1)!.ready.resolve();
    await settle();
    t.requests.at(-1)!.respond(page([user(1, "first")]));
    await settle();
    t.flushFrames();
    expect([
      t.reveals.length - revealsBefore,
      t.holdReadingAnchor.mock.calls.length,
      t.texts(),
    ]).toEqual([0, 1, ["1:first"]]);
  });

  it("retries a failed first load on a live event while a superseded fetch is still measuring", async () => {
    const gate = Promise.withResolvers<void>();
    let gated = true;
    const t = mount(nextThread(), { measure: () => (gated ? gate.promise : Promise.resolve()) });
    must(t.subs[0]).ready.resolve();
    await settle();
    must(t.requests[0]).respond(page([user(1, "first")]));
    await settle();
    gated = false;
    t.resync();
    await settle();
    must(t.requests[1]).fail(new Error("Thread not found"));
    await settle();
    expect(t.session.loadError()).toBe("Thread not found");
    t.live(2, { type: "assistant_message", text: "working" });
    expect(t.requests.length).toBe(3);
    gate.resolve();
    must(t.requests[2]).respond(page([user(1, "first"), reply(2, "working")]));
    await settle();
    t.flushFrames();
    expect([t.session.loadError(), t.texts()]).toEqual([null, ["1:first", "2:working"]]);
  });
});

describe("bounded cached timeline return", () => {
  it("measures and mounts only the tail of a cold multi-page load and drains the rest from memory first", async () => {
    const t = mount(nextThread());
    await loadInitial(t, users(1, 60), { hasOlder: true, startCursor: { epoch: EPOCH, seq: 1 } });
    expect([
      must(t.session.items()[0]).seqStart,
      t.session.items().length,
      t.session.hasOlder(),
    ]).toEqual([41, 20, true]);
    const before = t.requests.length;
    await t.session.loadOlder();
    expect([t.requests.length, must(t.session.items()[0]).seqStart]).toEqual([before, 21]);
    expect(t.measured.map((batch) => [must(batch[0]).seqStart, batch.length])).toEqual([
      [41, 20],
      [21, 20],
    ]);
  });

  it("keeps the visible head across completion, explicit paging and recovery while reading", async () => {
    const t = mount(nextThread());
    await loadInitial(t, users(101, 250), { hasOlder: true });
    const head = t.session.items()[0];
    t.subs.at(-1)!.emit({ type: "turn_completed" });
    t.requests.at(-1)!.respond(page(users(102, 251), { hasOlder: true }));
    await drain();
    expect(t.session.items()[0]).toBe(head);
    expect(t.session.items().at(-1)?.seqEnd).toBe(251);
    const requests = t.requests.length;
    await t.session.loadOlder();
    expect(t.requests).toHaveLength(requests);
    expect(t.session.items()[0]?.seqStart).toBe(211);

    t.setStuck(false);
    t.subs.at(-1)!.emit({ type: "subscription_restored" });
    t.requests.at(-1)!.respond(page(users(103, 252), { hasOlder: true }));
    await drain();
    expect(t.session.items().map((item) => item.seqStart)).toEqual(
      users(211, 252).map((entry) => entry.seqStart),
    );
    const source = t.session.promptSource(t.session.items());
    expect(source.items.map((item) => item.seqStart)).toEqual(
      users(101, 252).map((entry) => entry.seqStart),
    );
    expect(source.beforeSeq).toBe(101);
    expect(t.isStuck()).toBe(false);
  });

  it("keeps complete snapshots sliced through completion, restoration and a deep rewind", async () => {
    const id = nextThread();
    const t = mount(id);
    const complete = { hasOlder: false, startCursor: null };
    await loadInitial(t, users(1, 160), complete);
    const head = t.session.items()[0];
    expect(head?.seqStart).toBe(141);
    for (const type of ["turn_completed", "subscription_restored"]) {
      t.subs.at(-1)!.emit({ type });
      t.requests.at(-1)!.respond(page(users(1, 161), complete));
      await drain();
      expect(t.session.items()[0]).toBe(head);
      expect(t.session.items().at(-1)?.seqEnd).toBe(161);
      expect(t.session.hasOlder()).toBe(true);
    }

    t.subs.at(-1)!.emit({ type: "rewind", seq: 162, retireFromSeq: 101 });
    t.requests.at(-1)!.respond(page(users(1, 100), complete));
    await drain();
    expect(t.session.items().map((item) => item.seqStart)).toEqual(
      users(81, 100).map((entry) => entry.seqStart),
    );
    expect(readCachedTimeline(id)?.expandedOlder).toBe(true);
    const requests = t.requests.length;
    await t.session.loadOlder();
    expect(t.requests).toHaveLength(requests);
    expect(t.session.items()[0]?.seqStart).toBe(61);
  });

  it("discards the old expansion when a complete refresh changes epoch", async () => {
    const id = nextThread();
    const t = mount(id);
    await loadInitial(t, users(1, 160));
    t.resync();
    t.requests.at(-1)!.respond(page(users(1, 30), { epoch: "e2", startCursor: null }));
    await drain();
    expect(t.session.items()).toHaveLength(30);
    expect(t.session.hasOlder()).toBe(false);
    expect(readCachedTimeline(id)?.expandedOlder).toBe(false);
  });

  it("keeps expanded rows through a cancelled switch and trims them after the last reader leaves", async () => {
    const id = nextThread();
    const t = mount(id);
    await seedMultiPageThread(t);
    const first = t.session.items()[0];
    t.setStuck(false);
    t.setThreadId(nextThread());
    t.setThreadId(id);
    expect(t.session.items()[0]).toBe(first);
    expect(t.isStuck()).toBe(false);
    expect(readCachedTimeline(id)?.items).toHaveLength(120);
    t.unmount();
    expect(readCachedTimeline(id)?.items).toHaveLength(40);
    expect(readCachedTimeline(id)?.olderCursor).toEqual({ epoch: EPOCH, seq: 81 });
  });

  it("keeps only the warm tail on switch and restores older turns once with stable rows", async () => {
    const a = nextThread();
    const b = nextThread();
    const t = mount(a);
    await seedMultiPageThread(t, true);
    expect(t.session.items()).toHaveLength(120);
    const tail = t.session.items().slice(-40);
    t.setThreadId(b);
    await loadInitial(t, [user(1, "other")]);
    expect(readCachedTimeline(a)?.items).toHaveLength(40);
    t.setThreadId(a);
    expect([t.session.items().length, t.session.hasOlder()]).toEqual([40, true]);
    expect(t.session.items()[0]).toBe(tail[0]);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    t.requests.at(-1)!.respond(page(turnEntries(21, 30), { hasOlder: true }));
    await settle();

    const tailBefore = t.session.items();
    const source = t.session.promptSource(tailBefore);
    expect(source.items.filter((item) => item.type === "user_message")).toHaveLength(10);
    expect(source.beforeSeq).toBe(81);
    expect(t.session.items()).toHaveLength(40);
    t.holdOffset.mockClear();
    t.measured.length = 0;
    const reqs = t.requests.length;
    await reloadMiddleTurns(t);
    expect([
      t.requests.length,
      t.measured.length,
      t.holdOffset.mock.calls.length,
      t.session.items().length,
    ]).toEqual([reqs + 1, 1, 1, 80]);
    t.session
      .items()
      .slice(40)
      .forEach((item, i) => expect(item).toBe(tailBefore[i]));
    const last = t.session.loadOlder();
    expect(t.requests.at(-1)!.opts.cursor).toEqual({ epoch: EPOCH, seq: 41 });
    t.requests.at(-1)!.respond(page(turnEntries(1, 10), { hasOlder: false, startCursor: null }));
    await last;
    expect(t.session.items().map((item) => item.seqStart)).toEqual(
      turnEntries(1, 30).map((entry) => entry.seqStart),
    );
    expect(t.session.hasOlder()).toBe(false);
  });

  it("handles rewind retirement persistence, colliding live tool call key stripping, and steered fragment draining", async () => {
    const a = nextThread();
    const b = nextThread();
    const t = mount(a);
    await seedMultiPageThread(t, false);
    t.setThreadId(b);
    await loadInitial(t, [user(1, "other")]);

    t.setThreadId(a);
    await loadInitial(t, turnEntries(21, 30), { hasOlder: true });
    t.live(121, makeToolCall("call-15", { name: "retry", status: "running" }));
    t.flushFrames();
    const live = t.session.items().find((it) => it.key === "call:call-15");
    const history = t.session.loadOlder();
    t.requests.at(-1)!.respond(page(turnEntries(1, 20), { hasOlder: false, startCursor: null }));
    await history;
    await t.session.loadOlder();
    const matches = t.session
      .items()
      .filter((it) => it.type === "tool_call" && it.callId === "call-15");
    expect([matches.length, matches[0] === live]).toEqual([1, true]);

    t.subs.at(-1)!.emit({ type: "rewind", retireFromSeq: 41, seq: 125 });
    t.requests.at(-1)!.fail(new Error("Disconnected"));
    await settle();
    t.setThreadId(b);
    t.setThreadId(a);
    expect([
      t.session.items().every((it) => (it.seqStart ?? 0) <= 40),
      t.session.hasOlder(),
    ]).toEqual([true, false]);

    const s = nextThread();
    const ts = mount(s);
    const steered: RawTimelinePageEntry[] = [
      user(1, "init"),
      makeTimelineEntry(
        2,
        { type: "assistant_message", text: "first needle second tail", messageId: "st-1" },
        4,
      ),
      user(3, "steer"),
      ...Array.from({ length: 22 }, (_, i) => reply(5 + i, `f ${i}`)),
    ];
    await loadInitial(ts, steered.slice(2), {
      hasOlder: true,
      startCursor: { epoch: EPOCH, seq: 3 },
    });
    void ts.session.loadOlder();
    ts.requests.at(-1)!.respond(page(steered.slice(0, 2), { hasOlder: false, startCursor: null }));
    await settle();
    ts.setThreadId(b);
    ts.setThreadId(s);
    const found = ts.session.ensureLoaded(
      { seq: 2, role: "assistant", count: 1 },
      EPOCH,
      () => true,
    );
    await drain();
    expect(ts.requests.at(-1)!.opts.cursor).toEqual({ epoch: EPOCH, seq: 3 });
    ts.requests.at(-1)!.respond(page(steered.slice(0, 2), { hasOlder: false, startCursor: null }));
    await expect(found).resolves.toBe(true);
    expect(
      ts.session
        .items()
        .some((it) => it.seqStart === 2 && rowText(it) === "first needle second tail"),
    ).toBe(true);
  });

  it("guards in-memory loadOlder against switch/reset during measure, snaps cached reopen only when stuck, and respects single-page slicing thresholds", async () => {
    const a = nextThread();
    const b = nextThread();
    let gate: PromiseWithResolvers<void> | null = null;
    const t = mount(a, { measure: () => (gate ? gate.promise : Promise.resolve()) });
    await seedMultiPageThread(t, false);
    t.setThreadId(b);
    await loadInitial(t, [user(1, "other")]);
    t.setThreadId(a);
    await loadInitial(t, turnEntries(11, 30), { hasOlder: true });

    gate = Promise.withResolvers<void>();
    const pending = t.session.loadOlder();
    t.setThreadId(b);
    gate.resolve();
    await pending;
    expect([t.session.renderedThreadId(), t.session.items().length]).toEqual([b, 1]);
    gate = null;

    t.setThreadId(a);
    t.setStuck(false);
    t.grace.mockClear();
    t.sync.mockClear();
    await loadInitial(t, turnEntries(21, 30), { hasOlder: true });
    expect([t.grace.mock.calls.length, t.sync.mock.calls.length]).toEqual([0, 0]);

    const single = nextThread();
    t.setThreadId(single);
    await loadInitial(t, users(1, 150), { hasOlder: false, startCursor: null });
    t.setThreadId(b);
    t.setThreadId(single);
    expect(t.session.items()).toHaveLength(150);
    await loadInitial(t, users(1, 150), { hasOlder: false, startCursor: null });
    t.live(151, { type: "user_message", text: "live 151" });
    t.flushFrames();
    t.setThreadId(b);
    t.setThreadId(single);
    expect([t.session.items().length < 151, t.session.hasOlder()]).toEqual([true, true]);
  });

  it("clears buffered older turns on replacement, gapReset, and full-history reset", async () => {
    const a = nextThread();
    const b = nextThread();
    const t = mount(a);
    await seedMultiPageThread(t, false);
    t.setThreadId(b);
    await loadInitial(t, [user(1, "other")]);
    t.setThreadId(a);
    await loadInitial(t, turnEntries(21, 30), { hasOlder: true });
    t.subs.at(-1)!.emit({ type: "replacement", epoch: "e2" });
    expect(t.session.hasOlder()).toBe(false);
    t.requests.at(-1)!.respond(
      page([user(1, "fresh e2")], {
        epoch: "e2",
        reset: true,
        hasOlder: false,
        startCursor: null,
      }),
    );
    await settle();
    expect([t.session.items().length, t.session.hasOlder()]).toEqual([1, false]);

    const g = nextThread();
    const tGap = mount(g);
    await seedMultiPageThread(tGap, false);
    tGap.unmount();
    const tGapReturn = mount(g);
    expect([tGapReturn.session.items().length, tGapReturn.session.hasOlder()]).toEqual([40, true]);
    must(tGapReturn.subs[0]).ready.resolve();
    await settle();
    for (let i = 0; i < 12; i++) {
      const start = 5000 - i * 100;
      tGapReturn.requests.at(-1)!.respond(
        page(users(start, start + 19), {
          hasOlder: true,
          startCursor: { epoch: EPOCH, seq: start },
        }),
      );
      await settle();
    }
    const reqsBefore = tGapReturn.requests.length;
    void tGapReturn.session.loadOlder();
    expect(tGapReturn.requests).toHaveLength(reqsBefore + 1);
    expect(tGapReturn.requests.at(-1)!.opts.cursor).toEqual({ epoch: EPOCH, seq: 3900 });

    const f = nextThread();
    const tFull = mount(f);
    await seedMultiPageThread(tFull, false);
    tFull.unmount();
    const tFullReturn = mount(f);
    must(tFullReturn.subs[0]).ready.resolve();
    await settle();
    must(tFullReturn.requests[0]).respond(
      page(turnEntries(26, 30), { hasOlder: false, startCursor: null }),
    );
    await settle();
    expect([tFullReturn.session.items().length, tFullReturn.session.hasOlder()]).toEqual([
      20,
      false,
    ]);
  });

  it("keeps mounted rows visible when the reader scrolls up before an initial cached refetch arrives with 20 new messages", async () => {
    const a = nextThread();
    const b = nextThread();
    const t = mount(a);
    await loadInitial(t, users(1, 250), { hasOlder: true, startCursor: { epoch: EPOCH, seq: 1 } });
    t.setThreadId(b);
    await loadInitial(t, [user(1, "other")]);
    t.setThreadId(a);
    await settle();
    t.flushFrames();
    expect(t.session.items().map((it) => it.seqStart)).toEqual(
      users(231, 250).map((e) => e.seqStart),
    );
    expect(t.session.hasOlder()).toBe(true);

    t.setStuck(false);
    t.subs.at(-1)!.ready.resolve();
    await settle();
    t.requests
      .at(-1)!
      .respond(page(users(231, 270), { hasOlder: true, startCursor: { epoch: EPOCH, seq: 231 } }));
    await settle();
    expect([
      must(t.session.items()[0]).seqStart,
      t.session.items().at(-1)?.seqStart,
      t.session.items().length,
      t.session.hasOlder(),
    ]).toEqual([231, 270, 40, true]);
  });

  it("wraps turn_completed and fetchTail settle commits in holdReadingAnchor only while scrolled up", async () => {
    const id = nextThread();
    const t = mount(id);
    await loadInitial(t, [user(1, "go"), reply(2, "partial")], { agent: { status: "running" } });
    expect(t.holdReadingAnchor).not.toHaveBeenCalled();

    t.setStuck(false);
    must(t.subs[0]).emit({ type: "turn_completed" });
    expect(t.holdReadingAnchor).toHaveBeenCalledTimes(1);
    await settle();
    t.requests
      .at(-1)!
      .respond(page([user(1, "go"), reply(2, "final")], { agent: { status: "idle" } }));
    await settle();
    expect(t.holdReadingAnchor).toHaveBeenCalledTimes(2);

    t.setStuck(true);
    must(t.subs[0]).emit({ type: "turn_completed" });
    await settle();
    t.requests
      .at(-1)!
      .respond(page([user(1, "go"), reply(2, "final")], { agent: { status: "idle" } }));
    await settle();
    expect(t.holdReadingAnchor).toHaveBeenCalledTimes(2);
  });

  it("advances turnFloor across turn_canceled, turn_completed, turn_started, and resets on replacement or rewind", async () => {
    const id = nextThread();
    const t = mount(id);
    await loadInitial(
      t,
      [user(1, "run 30"), makeTimelineEntry(2, makeToolCall("c1", { status: "running" }))],
      { agent: { status: "running" } },
    );
    expect(t.session.turnFloor()).toBeNull();

    must(t.subs[0]).emit({ type: "turn_canceled" });
    expect(t.session.turnFloor()).toEqual({ epoch: EPOCH, seq: 2 });

    t.live(3, { type: "user_message", text: "hi" });
    must(t.subs[0]).emit({ type: "turn_started" });
    expect(t.session.turnFloor()).toEqual({ epoch: EPOCH, seq: 3 });

    t.live(4, { type: "assistant_message", text: "hello" });
    must(t.subs[0]).emit({ type: "turn_completed" });
    expect(t.session.turnFloor()).toEqual({ epoch: EPOCH, seq: 4 });

    must(t.subs[0]).emit({ type: "rewind", retireFromSeq: 3, seq: 5 });
    expect(t.session.turnFloor()).toEqual({ epoch: EPOCH, seq: 2 });

    must(t.subs[0]).emit({ type: "replacement" });
    expect(t.session.turnFloor()).toBeNull();
  });

  it.each(["memory", "network"])(
    "cancels a %s prepend during measurement without consuming it",
    async (source) => {
      const gate = Promise.withResolvers<void>();
      const id = nextThread();
      const t = mount(id, {
        measure: (rows) => (rows[0]?.seqStart === 1 ? gate.promise : Promise.resolve()),
      });
      const network = source === "network";
      await loadInitial(t, users(network ? 21 : 1, 40), { hasOlder: true });
      const before = t.session.items();
      expect(before[0]?.seqStart).toBe(21);
      const cached = readCachedTimeline(id);
      t.holdOffset.mockClear();
      let wanted = true;
      const pending = t.session.loadOlder(undefined, () => wanted);
      if (network) t.requests.at(-1)!.respond(page(users(1, 20)));
      await drain();
      expect(t.measured.at(-1)?.[0]?.seqStart).toBe(1);
      wanted = false;
      gate.resolve();
      await pending;
      expect(t.holdOffset).not.toHaveBeenCalled();
      expect(t.session.items()).toBe(before);
      expect(readCachedTimeline(id)).toEqual(cached);
      expect(t.session.loadingOlder()).toBe(false);
      const retry = t.session.loadOlder();
      if (network) t.requests.at(-1)!.respond(page(users(1, 20)));
      await retry;
      expect(t.session.items()).toHaveLength(40);
    },
  );

  it("continues one load through a short buffer and a network page with a replaced key", async () => {
    const t = mount(nextThread());
    await loadInitial(t, users(21, 60), { hasOlder: true });
    t.live(61, makeToolCall("call-2", { name: "retry", status: "running" }));
    t.flushFrames();
    const live = t.session.items().at(-1);
    t.holdOffset.mockClear();
    const pending = t.session.loadOlder(1);
    await drain();
    expect(t.requests.at(-1)?.opts.cursor).toEqual({ epoch: EPOCH, seq: 21 });
    expect(t.session.items()[0]?.seqStart).toBe(21);
    expect(t.session.loadOlder()).toBe(pending);
    t.requests.at(-1)!.respond(page(turnEntries(1, 5)));
    await pending;
    expect(t.holdOffset).toHaveBeenCalledTimes(2);
    expect(t.session.items()[0]?.seqStart).toBe(1);
    expect(
      t.session.items().filter((row) => row.type === "tool_call" && row.callId === "call-2"),
    ).toEqual([live]);
    expect(t.session.hasOlder()).toBe(false);
  });

  it.each(["reset", "staleCursor"])("refetches the tail on an empty older %s", async (flag) => {
    const t = mount(nextThread());
    await loadInitial(t, users(21, 40), { hasOlder: true });
    t.holdOffset.mockClear();
    const pending = t.session.loadOlder();
    t.requests.at(-1)!.respond(page([], { [flag]: true }));
    await pending;
    expect(t.holdOffset).not.toHaveBeenCalled();
    expect(t.requests.at(-1)?.opts.direction).toBe("tail");
    t.requests.at(-1)!.respond(page([user(1, "replacement")], { reset: true }));
    await drain();
    expect(t.session.items().map(rowText)).toEqual(["replacement"]);
  });

  it("bounds large network history prepends via peelBufferedOlder and drains the remainder from memory", async () => {
    const t = mount(nextThread());
    await loadInitial(t, turnEntries(31, 40), {
      hasOlder: true,
      startCursor: { epoch: EPOCH, seq: 121 },
    });
    const tailBefore = t.session.items();
    t.measured.length = 0;
    t.holdOffset.mockClear();
    const reqsBefore = t.requests.length;

    const first = t.session.loadOlder();
    expect(t.requests).toHaveLength(reqsBefore + 1);
    t.requests.at(-1)!.respond(page(turnEntries(1, 30), { hasOlder: false, startCursor: null }));
    await first;

    expect([
      t.measured.map((b) => [must(b[0]).seqStart, b.length]),
      t.holdOffset.mock.calls.length,
      must(t.session.items()[0]).seqStart,
      t.session.items().length,
      t.session.hasOlder(),
    ]).toEqual([[[81, 40]], 1, 81, 80, true]);
    t.session
      .items()
      .slice(40)
      .forEach((item, i) => expect(item).toBe(tailBefore[i]));

    await t.session.loadOlder();
    expect([
      t.requests.length,
      t.measured.map((b) => [must(b[0]).seqStart, b.length]),
      must(t.session.items()[0]).seqStart,
      t.session.items().length,
      t.session.hasOlder(),
    ]).toEqual([
      reqsBefore + 1,
      [
        [81, 40],
        [41, 40],
      ],
      41,
      120,
      true,
    ]);

    await t.session.loadOlder();
    expect([
      t.requests.length,
      t.measured.map((b) => [must(b[0]).seqStart, b.length]),
      must(t.session.items()[0]).seqStart,
      t.session.items().length,
      t.session.hasOlder(),
    ]).toEqual([
      reqsBefore + 1,
      [
        [81, 40],
        [41, 40],
        [1, 40],
      ],
      1,
      160,
      false,
    ]);
  });

  it("peels across chunks to reach untilSeq in one anchored commit and buffers still-older items", async () => {
    const t = mount(nextThread());
    await loadInitial(t, turnEntries(31, 40), {
      hasOlder: true,
      startCursor: { epoch: EPOCH, seq: 121 },
    });
    t.measured.length = 0;
    t.holdOffset.mockClear();
    const reqsBefore = t.requests.length;

    const found = t.session.ensureLoaded({ seq: 49, role: "user", count: 1 }, EPOCH, () => true);
    await settle();
    expect(t.requests).toHaveLength(reqsBefore + 1);
    t.requests.at(-1)!.respond(page(turnEntries(1, 30), { hasOlder: false, startCursor: null }));
    await expect(found).resolves.toBe(true);

    expect([
      t.measured.map((b) => [must(b[0]).seqStart, b.length]),
      t.holdOffset.mock.calls.length,
      must(t.session.items()[0]).seqStart,
      t.session.items().length,
      t.session.hasOlder(),
    ]).toEqual([[[41, 80]], 1, 41, 120, true]);

    await t.session.loadOlder();
    expect([
      t.requests.length,
      must(t.session.items()[0]).seqStart,
      t.session.items().length,
      t.session.hasOlder(),
    ]).toEqual([reqsBefore + 1, 1, 160, false]);
  });

  it("restores a trimmed buffer without duplicating replaced keys after a partial network peel", async () => {
    const a = nextThread();
    const b = nextThread();
    const t = mount(a);
    await loadInitial(t, turnEntries(31, 40), {
      hasOlder: true,
      startCursor: { epoch: EPOCH, seq: 121 },
    });
    t.live(161, makeToolCall("call-25", { name: "retry", status: "running" }));
    t.live(162, makeToolCall("call-5", { name: "retry", status: "running" }));
    t.flushFrames();

    const older = t.session.loadOlder();
    t.requests
      .at(-1)!
      .respond(page(turnEntries(1, 30), { hasOlder: true, startCursor: { epoch: EPOCH, seq: 1 } }));
    await older;

    const cached = readCachedTimeline(a);
    expect([
      cached?.items.length,
      cached?.hasOlder,
      cached?.olderCursor,
      cached?.expandedOlder,
    ]).toEqual([160, true, { epoch: EPOCH, seq: 1 }, true]);
    expect(
      t.session.items().filter((it) => it.type === "tool_call" && it.callId === "call-25"),
    ).toHaveLength(1);

    t.setThreadId(b);
    await loadInitial(t, [user(1, "other")]);
    t.setThreadId(a);
    expect([t.session.items().length, t.session.hasOlder()]).toEqual([42, true]);
    await loadInitial(
      t,
      [
        ...turnEntries(31, 40),
        makeTimelineEntry(161, makeToolCall("call-25", { name: "retry", status: "running" })),
        makeTimelineEntry(162, makeToolCall("call-5", { name: "retry", status: "running" })),
      ],
      { hasOlder: true, startCursor: { epoch: EPOCH, seq: 121 } },
    );

    const reqsBefore = t.requests.length;
    const reloaded = t.session.loadOlder();
    expect(t.requests.at(-1)!.opts.cursor).toEqual({ epoch: EPOCH, seq: 121 });
    t.requests.at(-1)!.respond(page(turnEntries(1, 30), { hasOlder: true }));
    await reloaded;
    await t.session.loadOlder();
    await t.session.loadOlder();
    expect([
      t.requests.length,
      must(t.session.items()[0]).seqStart,
      t.session.items().length,
      t.session.hasOlder(),
      t.session.items().filter((it) => it.type === "tool_call" && it.callId === "call-25").length,
      t.session.items().filter((it) => it.type === "tool_call" && it.callId === "call-5").length,
    ]).toEqual([reqsBefore + 1, 1, 160, true, 1, 1]);

    const nextNet = t.session.loadOlder();
    expect(t.requests).toHaveLength(reqsBefore + 2);
    expect(t.requests.at(-1)!.opts.cursor).toEqual({ epoch: EPOCH, seq: 1 });
    t.requests.at(-1)!.respond(page([], { hasOlder: false, startCursor: null }));
    await nextNet;
    expect(t.session.hasOlder()).toBe(false);
  });

  it("preserves reused tool_call callIds across a provider_switch inside either peeled chunk or buffered remainder", async () => {
    const providerSwitch = (seq: number): RawTimelinePageEntry =>
      makeTimelineEntry(seq, {
        type: "provider_switch",
        fromProvider: "claude",
        toProvider: "codex",
        fromModel: "claude-opus-4-7",
        toModel: "gpt-6.3-astra",
        context: { includedItems: 2, truncated: false, charCount: 100, budgetChars: 1000 },
      });

    for (const switchAfterTurn of [25, 5]) {
      const id = nextThread();
      const t = mount(id);
      await loadInitial(
        t,
        [
          ...turnEntries(31, 40),
          makeTimelineEntry(161, makeToolCall(`call-${switchAfterTurn}`, { status: "completed" })),
        ],
        { hasOlder: true, startCursor: { epoch: EPOCH, seq: 121 } },
      );

      const olderEntries = turnEntries(1, 30);
      const insertAt = switchAfterTurn * 4;
      const switchSeq = must(olderEntries[insertAt - 1]).seqEnd;
      olderEntries.splice(insertAt, 0, providerSwitch(switchSeq));

      const first = t.session.loadOlder();
      t.requests.at(-1)!.respond(page(olderEntries, { hasOlder: false, startCursor: null }));
      await first;

      expect(readCachedTimeline(id)?.items).toHaveLength(162);

      await t.session.loadOlder();
      await t.session.loadOlder();
      expect([
        t.session.items().length,
        t.session
          .items()
          .filter((it) => it.type === "tool_call" && it.callId === `call-${switchAfterTurn}`)
          .length,
        t.session.hasOlder(),
      ]).toEqual([162, 2, false]);
    }
  });

  it("confirms late send-now mask and optimistic messages against already-committed timeline echoes", async () => {
    const id = nextThread();
    const [pending, setPending] = createSignal<
      Array<{ id: string; item: UserItem; state: "sending" | "sent" }>
    >([]);
    const [masked, setMasked] = createSignal<ReadonlySet<string>>(new Set());
    const promoted: Array<{ threadId: string; count: number }> = [];
    const confirmed: string[][] = [];
    const optimistic: TimelineOptimisticStore = {
      messagesFor: (tid) => (tid === id ? pending() : []),
      sendingNowMaskFor: (tid) => (tid === id ? masked() : new Set()),
      clearStarting: vi.fn(),
      confirmPromotedItems: (tid, serverItems) => {
        promoted.push({ threadId: tid, count: serverItems.length });
      },
      recordConfirmedIds: vi.fn(),
      confirmMessages: (_tid, ids) => {
        confirmed.push([...ids]);
      },
    };
    const t = mount(id, { optimistic });
    await loadInitial(t, [
      makeTimelineEntry(1, {
        type: "user_message",
        text: "queued follow-up",
        clientMessageId: "q-1",
      }),
    ]);

    promoted.length = 0;
    confirmed.length = 0;
    setMasked(new Set(["q-1"]));
    flushSync();
    expect(promoted).toEqual([{ threadId: id, count: 1 }]);

    setPending([
      {
        id: "q-1",
        item: {
          key: "user:q-1",
          type: "user_message",
          clientMessageId: "q-1",
          text: "queued follow-up",
        },
        state: "sending",
      },
    ]);
    flushSync();
    expect(confirmed).toEqual([["q-1"]]);
  });

  it("holds cached switches when preloads went cold online, but allows cached fallback while offline", async () => {
    vi.useFakeTimers();
    const first = nextThread();
    const second = nextThread();
    let warm = true;
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const t = mount(first, {
      connState,
      settled: () => true,
      isWarm: (_items, id) => (id === first ? warm : true),
    });

    t.subs.at(-1)!.ready.resolve();
    await drain();
    t.requests.at(-1)!.respond(page([user(1, "first"), reply(2, "visual")]));
    await drain();
    t.flushFrames();

    t.setThreadId(second);
    t.subs.at(-1)!.ready.resolve();
    await drain();
    t.requests.at(-1)!.respond(page([user(1, "second")]));
    await drain();
    t.flushFrames();

    warm = false;
    t.setThreadId(first);
    await drain();
    expect([t.session.renderedThreadId(), t.session.switching(), t.stage.holding()]).toEqual([
      second,
      true,
      true,
    ]);

    t.subs.at(-1)!.ready.resolve();
    await drain();
    t.requests.at(-1)!.respond(page([user(1, "first"), reply(2, "visual")]));
    await drain();
    t.flushFrames();
    expect([t.session.renderedThreadId(), t.session.switching(), t.stage.holding()]).toEqual([
      first,
      false,
      false,
    ]);

    t.setThreadId(second);
    await drain();
    t.flushFrames();
    setConnState("reconnecting");
    flushSync();
    vi.advanceTimersByTime(RECONNECT_HOLD_MS + 10);
    t.setThreadId(first);
    await drain();
    t.flushFrames();
    expect(t.session.renderedThreadId()).toBe(first);
  });

  it("never resets the viewport on same-thread reload, clientEpoch reconnect, or returning to a shown thread", async () => {
    const first = nextThread();
    const second = nextThread();
    const t = mount(first);
    await loadInitial(t, turnEntries(1, 30), { hasOlder: true });
    expect(t.session.hasOlder()).toBe(true);
    t.reset.mockClear();

    t.session.reload();
    flushSync();
    expect(t.reset).not.toHaveBeenCalled();
    await loadInitial(t, turnEntries(1, 30), { hasOlder: true });
    expect(t.session.hasOlder()).toBe(true);

    t.reconnect();
    expect(t.reset).not.toHaveBeenCalled();
    await loadInitial(t, turnEntries(1, 30), { hasOlder: true });

    t.setThreadId(second);
    await drain();
    expect(t.session.renderedThreadId()).toBe(first);
    t.reset.mockClear();
    t.setThreadId(first);
    await drain();
    expect(t.reset).not.toHaveBeenCalled();
    expect(t.session.renderedThreadId()).toBe(first);
  });

  it("wraps reading-mode live batches, rewinds, and empty or failing older loads in holdReadingAnchor", async () => {
    const id = nextThread();
    const t = mount(id);
    await loadInitial(t, users(11, 30), { hasOlder: true });
    expect(t.session.hasOlder()).toBe(true);
    t.holdReadingAnchor.mockClear();

    t.setStuck(true);
    t.live(31, { type: "assistant_message", text: " live" });
    t.flushFrames();
    expect(t.holdReadingAnchor).not.toHaveBeenCalled();

    t.setStuck(false);
    t.live(32, { type: "assistant_message", text: " more" });
    t.flushFrames();
    expect(t.holdReadingAnchor).toHaveBeenCalledTimes(1);

    must(t.subs[0]).emit({ type: "rewind", seq: 33, retireFromSeq: 32 });
    expect(t.holdReadingAnchor).toHaveBeenCalledTimes(2);

    const failOlder = t.session.loadOlder();
    t.requests.at(-1)!.fail(new Error("offline"));
    await failOlder;
    expect(t.holdReadingAnchor).toHaveBeenCalledTimes(3);

    const emptyOlder = t.session.loadOlder();
    expect(t.holdReadingAnchor).toHaveBeenCalledTimes(4);
    t.requests.at(-1)!.respond(page([], { hasOlder: false, startCursor: null }));
    await emptyOlder;
    expect(t.holdReadingAnchor).toHaveBeenCalledTimes(5);
    expect(t.session.hasOlder()).toBe(false);
  });

  it("runs view.beforeWrite outside tracked and owned effect diagnostics when it reads and writes signals", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const [outerEl, setOuterEl] = createSignal<{ connected: boolean }>({ connected: false });
      const [height, setHeight] = createSignal(108);
      setOuterEl({ connected: true });
      const t = mount(nextThread(), {
        beforeWrite: () => {
          if (outerEl().connected) setHeight((h) => h + 12);
        },
      });
      await loadInitial(t, [user(1, "hello")]);
      expect(untrack(height)).toBe(120);
      const messages = [...warn.mock.calls, ...error.mock.calls].flat().map(String);
      expect(
        messages.filter(
          (msg) =>
            msg.includes("STRICT_READ_UNTRACKED") || msg.includes("REACTIVE_WRITE_IN_OWNED_SCOPE"),
        ),
      ).toEqual([]);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });
});
