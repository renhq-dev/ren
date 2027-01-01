import { flush as flushSync, createRoot, createSignal, untrack } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../daemon/domain";
import { isTurnActive } from "../daemon/threads";
import type { DaemonConnState } from "../daemon/daemon";
import { makeTimelineEntry, makeTimelinePage } from "../../test/builders";
import { runSeeded } from "../../test/prng";
import { createStageSwitch, STAGE_SETTLE_MS } from "./stageSwitch";
import type { RawTimelinePageResult, TimelinePageFetchOptions } from "./timeline";
import { reconcileCachedTimelines, bindTimelineCache } from "./timelineCache";
import { createTimelineSession } from "./timelineSession";
import { RECONNECT_HOLD_MS, SWITCH_HOLD_MS } from "./timelineSwitchController";

type FakeAgent = { status: string };

const REFRESH_EVENTS = ["turn_completed", "turn_failed", "turn_canceled", "subscription_restored"];
const UPDATED_AT = "2026-12-26T00:00:00.000Z";
const EPOCH = "e-fuzz";
const SEEDS = Array.from({ length: 10 }, (_, i) => 0x71ae_0001 + i * 65537);

const drain = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`Stage/Timeline fuzz invariant failed (${context}): ${detail}`);
  }
}

interface FakeSub {
  threadId: string;
  released: boolean;
  readySettled: boolean;
  ready: PromiseWithResolvers<void>;
  emit: (event: Record<string, unknown>, meta?: { seq?: number; seqStart?: number }) => void;
}

interface FakeRequest {
  threadId: string;
  opts: TimelinePageFetchOptions;
  settled: boolean;
  resolve: (res: RawTimelinePageResult<FakeAgent>) => void;
  reject: (err: Error) => void;
}

function makeThreadPage(threadId: string, seqBase: number): RawTimelinePageResult<FakeAgent> {
  const entries = [
    makeTimelineEntry(seqBase, { type: "user_message", text: `${threadId}:user-${seqBase}` }),
    makeTimelineEntry(seqBase + 1, {
      type: "assistant_message",
      text: `${threadId}:reply-${seqBase + 1}`,
    }),
  ];
  return makeTimelinePage(entries, {
    epoch: EPOCH,
    startCursor: { epoch: EPOCH, seq: seqBase },
    hasOlder: seqBase > 10,
    agent: { status: "idle" },
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("stageSwitch + timelineSession state-machine fuzz", () => {
  it("prevents cross-thread leakage, honors draft/none exits, preserves behind lock, and converges across seeded switch storms", async () => {
    vi.useFakeTimers();
    let totalSteps = 0;

    for (const seed of SEEDS) {
      await runSeeded("stageTimeline", seed, async (rng) => {
        const threads = [`s${seed}-a`, `s${seed}-b`, `s${seed}-c`, `s${seed}-d`] as const;
        const subs: FakeSub[] = [];
        const requests: FakeRequest[] = [];
        const frames = new Map<number, () => void>();
        let frameSeq = 0;
        const seqByThread = new Map<string, number>(threads.map((tid) => [tid, 160 + rng.int(40)]));
        const complete = seed % 2 === 0;
        const history = (id: string, reset = false) => {
          const end = seqByThread.get(id)!;
          const start = complete ? 1 : Math.max(1, end - 99);
          const entries = Array.from({ length: end - start + 1 }, (_, index) => {
            const seq = start + index;
            return makeTimelineEntry(seq, { type: "user_message", text: `${id}:user-${seq}` });
          });
          return makeTimelinePage(entries, {
            epoch: EPOCH,
            reset,
            startCursor: start > 1 ? { epoch: EPOCH, seq: start } : null,
            hasOlder: start > 1,
            agent: { status: "idle", updatedAt: UPDATED_AT },
          });
        };

        const client = {
          threads: {
            ref: (threadId: string) => ({
              timeline: {
                subscribe: (handler: (ev: unknown) => void) => {
                  const ready = Promise.withResolvers<void>();
                  ready.promise.catch(() => {});
                  const entry: FakeSub = {
                    threadId,
                    released: false,
                    readySettled: false,
                    ready,
                    emit: (event, meta = {}) =>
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
                  const req: FakeRequest = {
                    threadId,
                    opts,
                    settled: false,
                    resolve: (res) => {
                      if (req.settled) return;
                      req.settled = true;
                      deferred.resolve(res);
                    },
                    reject: (err) => {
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
        const [selectedId, setSelectedId] = createSignal<string | null>(threads[0]);
        const [connState, setConnState] = createSignal<DaemonConnState>("connected");
        const [clientEpoch, setClientEpoch] = createSignal(1);
        const [coldSet, setColdSet] = createSignal<ReadonlySet<string>>(new Set());
        const [statusByThread, setStatusByThread] = createSignal<Record<string, Thread["status"]>>(
          {},
        );

        const threadStatus = () => {
          const id = selectedId();
          return id ? (statusByThread()[id] ?? "idle") : null;
        };
        let stuck = true;
        let resetCalls = 0;
        const landings: string[] = [];
        const { stage, session, dispose } = createRoot((d) => {
          bindTimelineCache({
            threads: () => threads.map((id) => ({ id, status: statusByThread()[id] ?? "idle" })),
            connState,
          });
          const stage = createStageSwitch({
            newThreadOpen: draftOpen,
            selectedId,
            isPending: () => false,
            sentThreadId: () => null,
            hasBooted: () => true,
            reachable: () => connState() !== "error",
            turnActive: () => isTurnActive(threadStatus()),
            settled: () => !coldSet().has(selectedId() ?? ""),
          });
          const session = createTimelineSession({
            client: () => client,
            clientEpoch,
            threadId: () => (draftOpen() ? null : selectedId()),
            creating: () => false,
            connState,
            threadStatus,
            refresh: () => null,
            optimistic: () => undefined,
            onTurnStatusChange: (status) => {
              const id = selectedId();
              if (id) setStatusByThread((prev) => ({ ...prev, [id]: status }));
            },
            onReadyChange: () => {},
            onLiveMessages: () => {},
            stage: stage.gate,
            view: {
              measure: () => Promise.resolve(),
              reveal: (isCurrent, shown) => {
                if (!isCurrent()) return;
                landings.push(`reveal:${untrack(selectedId)}`);
                shown();
              },
              stick: () => {
                stuck = true;
                landings.push(`stick:${untrack(selectedId)}`);
              },
              reset: () => {
                resetCalls++;
              },
              grace: () => {},
              holdOffset: (update) => update(),
              holdReadingAnchor: (update) => update(),
              sync: () => {},
              write: () => {
                if (stuck) landings.push(`write:${untrack(session.renderedThreadId)}`);
              },
              isStuck: () => stuck,
              requestFrame: (cb) => {
                const id = ++frameSeq;
                frames.set(id, cb);
                return id;
              },
              cancelFrame: (id) => {
                frames.delete(id);
              },
            },
          });
          return { stage, session, dispose: d };
        });

        const flushFrames = () => {
          const pending = [...frames.values()];
          frames.clear();
          for (const cb of pending) cb();
        };

        let heldTarget: string | null = null;
        let previousThread: string | null = null;
        let previousHead: string | undefined;
        let previousSub: FakeSub | undefined;
        let previousSwitchingLeaving = false;
        let previousResets = 0;
        const checkInvariants = (ctx: string, allowPrepend = false) => {
          untrack(() => {
            const rendered = session.renderedThreadId();
            const head = session.items()[0]?.key;
            const unreleased = subs.filter((s) => !s.released);
            const sub = unreleased[0];
            const switchingNow = session.switching();
            const leavingNow = session.leaving();
            if (
              previousThread !== null &&
              previousHead !== undefined &&
              rendered === previousThread &&
              head !== undefined &&
              selectedId() === previousThread &&
              !draftOpen()
            ) {
              assertInvariant(
                resetCalls === previousResets,
                ctx,
                `view.reset() fired while ${rendered} stayed mounted on screen`,
              );
            }
            previousResets = resetCalls;
            if (previousSwitchingLeaving && switchingNow && rendered === previousThread) {
              assertInvariant(leavingNow, ctx, `leaving rewound back to switching on ${rendered}`);
            }
            previousSwitchingLeaving = switchingNow && leavingNow;
            if (heldTarget) {
              assertInvariant(
                stage.presented().threadId !== heldTarget && rendered !== heldTarget,
                ctx,
                `promoted stale ${heldTarget} before the fresh tail arrived`,
              );
            }
            if (head && rendered !== previousThread) {
              assertInvariant(
                landings.includes(`write:${rendered}`),
                ctx,
                `swap ${previousThread} -> ${rendered} without a pinned write: ${landings.join(",")}`,
              );
            }
            if (
              !allowPrepend &&
              previousHead &&
              previousThread === rendered &&
              sub === previousSub
            ) {
              assertInvariant(
                !session.items().some((item, index) => index > 0 && item.key === previousHead),
                ctx,
                `visible head expanded from ${previousHead} to ${head}`,
              );
            }
            previousThread = rendered;
            previousHead = head;
            previousSub = sub;
            landings.length = 0;
            if (rendered !== null) {
              for (const item of session.items()) {
                const text = "text" in item ? item.text : "";
                assertInvariant(
                  text.startsWith(`${rendered}:`),
                  ctx,
                  `cross-thread leakage: rendered=${rendered} saw item=${JSON.stringify(item)}`,
                );
              }
            }
            if (draftOpen()) {
              assertInvariant(
                stage.presented().kind === "draft",
                ctx,
                `draftOpen=true but presented=${JSON.stringify(stage.presented())}`,
              );
            } else if (selectedId() === null) {
              assertInvariant(
                stage.presented().kind === "none",
                ctx,
                `selectedId=null but presented=${JSON.stringify(stage.presented())}`,
              );
            }
            assertInvariant(
              unreleased.length <= 1,
              ctx,
              `leaked active subscriptions: ${unreleased.map((s) => s.threadId).join(",")}`,
            );
          });
        };

        const trace: string[] = [];

        const checkpoint = async (action: string, allowPrepend = false) => {
          trace.push(action);
          await drain();
          checkInvariants(`seed=${seed} trace=${trace.slice(-8).join(",")}`, allowPrepend);
        };
        const resolveTail = async (reset = false) => {
          const sub = subs.at(-1)!;
          if (!sub.readySettled) {
            sub.readySettled = true;
            sub.ready.resolve();
            await checkpoint("ready");
          }
          const req = requests.at(-1)!;
          const id = sub.threadId;
          assertInvariant(
            !req.settled && req.threadId === id && req.opts.direction === "tail",
            trace.join(","),
            `expected a pending tail for ${id}`,
          );
          heldTarget = null;
          req.resolve(history(id, reset));
          await checkpoint(`tail(${id})`, reset);
          expect(session.items().at(-1)?.seqEnd).toBe(seqByThread.get(id));
        };

        try {
          const [a, b] = threads;
          await checkpoint("mount");
          await resolveTail();
          expect(session.items()).toHaveLength(20);
          const events = [...REFRESH_EVENTS];
          const pageAt = 1 + rng.int(events.length - 1);
          while (events.length) {
            if (events.length === pageAt) {
              const head = session.items()[0]!.seqStart!;
              await session.loadOlder();
              await checkpoint("loadOlder", true);
              assertInvariant(
                session.items()[0]!.seqStart! < head,
                trace.join(","),
                "loadOlder did not expose buffered history",
              );
              stuck = rng.bool();
            }
            const type = events.splice(rng.int(events.length), 1)[0]!;
            const sub = subs.at(-1)!;
            if (type !== "subscription_restored") {
              sub.emit({ type: "turn_started" });
              await checkpoint("turn_started");
            }
            seqByThread.set(a, seqByThread.get(a)! + 1 + rng.int(4));
            sub.emit({ type });
            await checkpoint(type);
            await resolveTail();
          }
          const retireFromSeq = session.items()[0]!.seqStart! + rng.pick([-5, 5]);
          subs.at(-1)!.emit({ type: "rewind", seq: seqByThread.get(a)! + 1, retireFromSeq });
          seqByThread.set(a, retireFromSeq - 1);
          await checkpoint("rewind");
          const remaining = session.items().length;
          await resolveTail();
          expect(session.items()).toHaveLength(remaining || 20);
          subs.at(-1)!.emit({ type: "replacement" });
          await checkpoint("replacement");
          await resolveTail(true);

          setSelectedId(b);
          await checkpoint("switch");
          await resolveTail();
          stuck = false;
          setSelectedId(a);
          await checkpoint("cached");
          expect(session.renderedThreadId()).toBe(a);
          await resolveTail();

          for (const timing of ["during hold", "with selection"]) {
            const id = timing === "during hold" ? b : a;
            setStatusByThread((prev) => ({ ...prev, [id]: "running" }));
            await checkpoint("running");
            heldTarget = id;
            setSelectedId(id);
            if (timing === "during hold") {
              await checkpoint("hold");
              assertInvariant(stage.holding(), trace.join(","), "running switch did not hold");
            }
            setStatusByThread((prev) => ({ ...prev, [id]: "idle" }));
            await checkpoint(`idle ${timing}`);
            reconcileCachedTimelines([{ id, status: "idle", updatedAt: UPDATED_AT }]);
            setStatusByThread((prev) => ({ ...prev, [id]: "idle" }));
            vi.advanceTimersByTime(rng.int(STAGE_SETTLE_MS));
            await checkpoint("relist");
            seqByThread.set(id, seqByThread.get(id)! + 1);
            await resolveTail();
            expect(session.renderedThreadId()).toBe(id);
          }

          for (let step = 0; step < 28; step++) {
            totalSteps++;
            const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
            const roll = rng.int(100);

            if (roll < 24) {
              const target = rng.pick(threads);
              trace.push(`select(${target})`);

              setDraftOpen(false);
              setSelectedId(target);

              flushSync();
            } else if (roll < 32) {
              const open = rng.bool();
              trace.push(`draft(${open})`);
              setDraftOpen(open);
            } else if (roll < 37) {
              trace.push("select(null)");

              setDraftOpen(false);
              setSelectedId(null);

              flushSync();
            } else if (roll < 45) {
              const nextConn = rng.pick<DaemonConnState>(["connected", "reconnecting", "error"]);
              trace.push(`conn(${nextConn})`);
              setConnState(nextConn);
              if (nextConn === "connected" && rng.bool(0.4)) {
                setClientEpoch((n) => n + 1);
              }
            } else if (roll < 52) {
              const tid = rng.pick(threads);
              trace.push(`cold(${tid})`);
              setColdSet((prev) => {
                const next = new Set(prev);
                if (next.has(tid)) next.delete(tid);
                else next.add(tid);
                return next;
              });
            } else if (roll < 64) {
              const unsettledSubs = subs.filter((s) => !s.readySettled);
              if (unsettledSubs.length > 0) {
                const picked = rng.pick(unsettledSubs);
                picked.readySettled = true;
                if (rng.bool(0.8)) {
                  trace.push(`subReady(${picked.threadId})`);
                  picked.ready.resolve();
                } else {
                  trace.push(`subFail(${picked.threadId})`);
                  picked.ready.reject(new Error("subscribe failed"));
                }
              }
            } else if (roll < 80) {
              const openReqs = requests.filter((r) => !r.settled);
              if (openReqs.length > 0) {
                const req = rng.pick(openReqs);
                if (rng.bool(0.75)) {
                  trace.push(`reqOk(${req.threadId},${req.opts.direction})`);
                  req.resolve(history(req.threadId));
                } else {
                  trace.push(`reqFail(${req.threadId})`);
                  req.reject(new Error("refetch timeout"));
                }
              }
            } else if (roll < 90) {
              const liveSubs = subs.filter((s) => !s.released);
              if (liveSubs.length > 0) {
                const sub = rng.pick(liveSubs);
                const nextSeq = seqByThread.get(sub.threadId)! + 2;
                seqByThread.set(sub.threadId, nextSeq);
                if (rng.int(3) === 0) {
                  trace.push(`emitMsg(${sub.threadId},${nextSeq})`);
                  sub.emit(
                    {
                      type: "timeline",
                      item: { type: "assistant_message", text: `${sub.threadId}:live-${nextSeq}` },
                    },
                    { seq: nextSeq, seqStart: nextSeq },
                  );
                } else {
                  const type = rng.pick(["turn_started", ...REFRESH_EVENTS]);
                  trace.push(`${type}(${sub.threadId})`);
                  sub.emit({ type });
                }
              }
            } else if (roll < 96) {
              const dt = rng.pick([50, STAGE_SETTLE_MS, SWITCH_HOLD_MS, RECONNECT_HOLD_MS]);
              trace.push(`tick(${dt})`);
              vi.advanceTimersByTime(dt);
            } else {
              trace.push("flushFrames");
              flushFrames();
            }

            await drain();
            checkInvariants(ctx());
          }

          const finalThread = rng.pick(threads);

          setConnState("connected");
          setColdSet(new Set<string>());
          setDraftOpen(false);
          setSelectedId(finalThread);
          setClientEpoch((n) => n + 1);

          flushSync();
          await checkpoint("reconnect");

          for (let guard = 0; guard < 12; guard++) {
            for (const sub of subs) {
              if (!sub.readySettled) {
                sub.readySettled = true;
                sub.ready.resolve();
              }
            }
            for (const req of requests) {
              if (!req.settled) {
                req.resolve(history(req.threadId));
              }
            }
            vi.advanceTimersByTime(STAGE_SETTLE_MS + 10);
            flushFrames();
            await checkpoint("converge");
          }

          const finalCtx = `seed=${seed} final=${finalThread} trace=${trace.slice(-10).join(",")}`;
          checkInvariants(finalCtx);
          assertInvariant(
            stage.presented().kind === "thread" && stage.presented().threadId === finalThread,
            finalCtx,
            `stage did not converge to ${finalThread}: ${JSON.stringify(stage.presented())}`,
          );
          assertInvariant(
            session.renderedThreadId() === finalThread,
            finalCtx,
            `renderedThreadId=${session.renderedThreadId()} expected ${finalThread}`,
          );
          assertInvariant(session.ready(), finalCtx, `session did not reach ready=true`);
          assertInvariant(
            !session.behind(),
            finalCtx,
            `session remained behind=true after successful tail refetch`,
          );
        } finally {
          session.dispose();
          dispose();
        }
        assertInvariant(
          subs.every((s) => s.released),
          `seed=${seed} cleanup`,
          `subscriptions still unreleased after dispose`,
        );
      });
    }

    expect(totalSteps).toBe(SEEDS.length * 28);
  });

  it("keeps behind lock sticky across live deltas and thread bounces until a tail refetch succeeds", async () => {
    vi.useFakeTimers();
    let verified = 0;

    for (const seed of SEEDS.slice(0, 8)) {
      await runSeeded("stageTimeline-behind", seed ^ 0x9999, async (rng) => {
        const t1 = `b${seed}-1`;
        const t2 = `b${seed}-2`;
        const subs: FakeSub[] = [];
        const requests: FakeRequest[] = [];
        const frames: (() => void)[] = [];

        const client = {
          threads: {
            ref: (threadId: string) => ({
              timeline: {
                subscribe: (handler: (ev: unknown) => void) => {
                  const ready = Promise.withResolvers<void>();
                  ready.promise.catch(() => {});
                  const entry: FakeSub = {
                    threadId,
                    released: false,
                    readySettled: false,
                    ready,
                    emit: (event, meta = {}) =>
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
                  const req: FakeRequest = {
                    threadId,
                    opts,
                    settled: false,
                    resolve: (res) => {
                      if (req.settled) return;
                      req.settled = true;
                      deferred.resolve(res);
                    },
                    reject: (err) => {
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

        const [selectedId, setSelectedId] = createSignal<string | null>(t1);
        const [refreshReq, setRefreshReq] = createSignal<{ threadId: string } | null>(null);
        const { session, dispose } = createRoot((d) => ({
          session: createTimelineSession({
            client: () => client,
            clientEpoch: () => 1,
            threadId: selectedId,
            creating: () => false,
            connState: () => "connected",
            threadStatus: () => "idle",
            refresh: refreshReq,
            optimistic: () => undefined,
            onTurnStatusChange: () => {},
            onReadyChange: () => {},
            onLiveMessages: () => {},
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
          }),
          dispose: d,
        }));

        try {
          await drain();
          for (const sub of subs) {
            if (!sub.readySettled) {
              sub.readySettled = true;
              sub.ready.resolve();
            }
          }
          await drain();
          for (const req of requests) {
            if (!req.settled && req.threadId === t1) req.resolve(makeThreadPage(t1, 10));
          }
          await drain();

          const trace: string[] = ["initialLoad"];
          const ctx = () => `seed=${seed} trace=${trace.join(" -> ")}`;
          assertInvariant(
            session.ready() && !session.behind(),
            ctx(),
            `initial load of ${t1} should be ready and not behind`,
          );

          const activeSub = subs.find((s) => !s.released && s.threadId === t1);
          if (rng.bool(0.5) && activeSub) {
            trace.push("subscription_restored");
            activeSub.emit({ type: "subscription_restored" });
          } else {
            trace.push("refreshReq");
            setRefreshReq({ threadId: t1 });
          }
          await drain();
          trace.push("tailFail");
          for (const req of requests) {
            if (!req.settled && req.threadId === t1) req.reject(new Error("reconnect tail failed"));
          }
          await drain();

          assertInvariant(
            session.behind(),
            ctx(),
            `behind should be true after missed-events tail failure`,
          );

          if (activeSub && rng.bool(0.9)) {
            trace.push("liveDelta");
            activeSub.emit(
              { type: "timeline", item: { type: "assistant_message", text: `${t1}:delta` } },
              { seq: 50, seqStart: 50 },
            );
            while (frames.length) frames.shift()?.();
            await drain();
          }
          assertInvariant(
            session.behind(),
            ctx(),
            `behind cleared prematurely on live delta without tail refetch`,
          );

          trace.push(`select(${t2})`);
          setSelectedId(t2);
          await drain();
          for (const sub of subs) {
            if (!sub.readySettled) {
              sub.readySettled = true;
              sub.ready.resolve();
            }
          }
          await drain();
          for (const req of requests) {
            if (!req.settled && req.threadId === t2) req.resolve(makeThreadPage(t2, 10));
          }
          await drain();

          trace.push(`reopen(${t1})`);
          setSelectedId(t1);
          await drain();
          assertInvariant(
            session.renderedThreadId() === t1 && session.behind(),
            ctx(),
            `behind lock dropped when reopening cached ${t1} before refetch succeeded`,
          );

          trace.push("tailRecover");
          for (let guard = 0; guard < 6; guard++) {
            for (const sub of subs) {
              if (!sub.readySettled) {
                sub.readySettled = true;
                sub.ready.resolve();
              }
            }
            await drain();
            for (const req of requests) {
              if (!req.settled && req.threadId === t1) {
                const seqStart =
                  req.opts.direction === "before" && req.opts.cursor
                    ? Math.max(1, req.opts.cursor.seq - 10)
                    : 20;
                req.resolve(makeThreadPage(t1, seqStart));
              }
            }
            await drain();
          }
          assertInvariant(
            !session.behind(),
            ctx(),
            `behind lock did not clear after ${t1} tail refetch succeeded`,
          );
          verified++;
        } finally {
          session.dispose();
          dispose();
        }
      });
    }

    expect(verified).toBe(8);
  });
});
