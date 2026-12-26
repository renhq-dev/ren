import { batch, createRoot, createSignal, untrack } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenAgent } from "@ren/client";
import type { DaemonConnState } from "../daemon/daemon";
import { makeTimelineEntry, makeTimelinePage } from "../../test/builders";
import { runSeeded } from "../../test/prng";
import { createStageSwitch, STAGE_SETTLE_MS } from "./stageSwitch";
import type { RawTimelinePageResult, TimelinePageFetchOptions } from "./timeline";
import { createTimelineSession, RECONNECT_HOLD_MS, SWITCH_HOLD_MS } from "./timelineSession";

type FakeAgent = { status: string };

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
        const seqByThread = new Map<string, number>(threads.map((tid) => [tid, 20]));

        const client = {
          agents: {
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
        const [statusByThread, setStatusByThread] = createSignal<
          Record<string, RenAgent["status"]>
        >({});

        const { stage, session, dispose } = createRoot((d) => {
          const stage = createStageSwitch({
            newThreadOpen: draftOpen,
            selectedId,
            isPending: () => false,
            sentThreadId: () => null,
            hasBooted: () => true,
            reachable: () => connState() !== "error",
            settled: () => !coldSet().has(selectedId() ?? ""),
          });
          const session = createTimelineSession({
            client: () => client,
            clientEpoch,
            threadId: () => (draftOpen() ? null : selectedId()),
            creating: () => false,
            connState,
            threadStatus: () => {
              const id = selectedId();
              return id ? (statusByThread()[id] ?? "idle") : null;
            },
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
                if (isCurrent()) shown();
              },
              stick: () => {},
              reset: () => {},
              follow: () => {},
              grace: () => {},
              holdOffset: (update) => update(),
              holdReadingAnchor: (update) => update(),
              sync: () => {},
              write: () => {},
              isStuck: () => true,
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

        const checkInvariants = (ctx: string) => {
          untrack(() => {
            const rendered = session.renderedThreadId();
            if (rendered !== null) {
              for (const item of session.items()) {
                const text = item.text ?? "";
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
            const unreleased = subs.filter((s) => !s.released);
            assertInvariant(
              unreleased.length <= 1,
              ctx,
              `leaked active subscriptions: ${unreleased.map((s) => s.threadId).join(",")}`,
            );
          });
        };

        const trace: string[] = [];

        try {
          for (let step = 0; step < 28; step++) {
            totalSteps++;
            const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
            const roll = rng.int(100);

            if (roll < 24) {
              const target = rng.pick(threads);
              trace.push(`select(${target})`);
              batch(() => {
                setDraftOpen(false);
                setSelectedId(target);
              });
            } else if (roll < 32) {
              const open = rng.bool();
              trace.push(`draft(${open})`);
              setDraftOpen(open);
            } else if (roll < 37) {
              trace.push("select(null)");
              batch(() => {
                setDraftOpen(false);
                setSelectedId(null);
              });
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
                  const base = seqByThread.get(req.threadId) ?? 20;
                  const seqStart =
                    req.opts.direction === "before" && req.opts.cursor
                      ? Math.max(1, req.opts.cursor.seq - 4)
                      : base;
                  trace.push(`reqOk(${req.threadId},${req.opts.direction})`);
                  req.resolve(makeThreadPage(req.threadId, seqStart));
                } else {
                  trace.push(`reqFail(${req.threadId})`);
                  req.reject(new Error("refetch timeout"));
                }
              }
            } else if (roll < 90) {
              const liveSubs = subs.filter((s) => !s.released);
              if (liveSubs.length > 0) {
                const sub = rng.pick(liveSubs);
                const nextSeq = (seqByThread.get(sub.threadId) ?? 20) + 2;
                seqByThread.set(sub.threadId, nextSeq);
                const kind = rng.int(3);
                if (kind === 0) {
                  trace.push(`emitMsg(${sub.threadId},${nextSeq})`);
                  sub.emit(
                    {
                      type: "timeline",
                      item: { type: "assistant_message", text: `${sub.threadId}:live-${nextSeq}` },
                    },
                    { seq: nextSeq, seqStart: nextSeq },
                  );
                } else if (kind === 1) {
                  trace.push(`emitDone(${sub.threadId})`);
                  sub.emit({ type: "turn_completed" });
                } else {
                  trace.push(`emitRestored(${sub.threadId})`);
                  sub.emit({ type: "subscription_restored" });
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
          batch(() => {
            setConnState("connected");
            setColdSet(new Set<string>());
            setDraftOpen(false);
            setSelectedId(finalThread);
            setClientEpoch((n) => n + 1);
          });
          await drain();

          for (let guard = 0; guard < 12; guard++) {
            for (const sub of subs) {
              if (!sub.readySettled) {
                sub.readySettled = true;
                sub.ready.resolve();
              }
            }
            for (const req of requests) {
              if (!req.settled) {
                req.resolve(makeThreadPage(req.threadId, seqByThread.get(req.threadId) ?? 20));
              }
            }
            vi.advanceTimersByTime(STAGE_SETTLE_MS + 10);
            flushFrames();
            await drain();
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
          agents: {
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
              follow: () => {},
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
