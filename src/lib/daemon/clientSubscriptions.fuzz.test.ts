import type { RenApi } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { describe, expect, it, vi } from "vitest";
import { runSeeded, type SeededPrng } from "../../test/prng";
import { hostHomeDir } from "./client";
import { subscribePlugin, type PluginRpcClient } from "./pluginSubscription";
import {
  observeWorktreeSetup,
  subscribeBackgroundWorkForDaemon,
  subscribeRenewedEvent,
  subscribeScopedEvent,
} from "./clientSubscriptions";

const SEEDS = Array.from({ length: 40 }, (_, i) => 0x50b5_0001 + i * 7919);

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`clientSubscriptions fuzz invariant failed (${context}): ${detail}`);
  }
}

interface EventObserver {
  snapshot?: () => void;
  update?: (msg: unknown) => void;
  error?: (err: unknown) => void;
}

interface FakeUpstreamSub {
  id: number;
  epoch: number;
  released: number;
  offCalled: number;
  readySettled: boolean;
  resolveReady: () => void;
  rejectReady: (err: Error) => void;
  emitSnapshot: () => void;
  emitUpdate: (seq: number) => void;
  emitError: () => void;
  emitAfterOffUpdate: (seq: number) => void;
  emitAfterOffError: () => void;
  releasePromisePending: boolean;
  rejectRelease: boolean;
}

function makeFakeSubscriptionHarness(rng: SeededPrng) {
  let connected = rng.bool(0.5);
  let clientEpoch = 1;
  let nextSubId = 1;
  const statusListeners = new Set<(state: { status: string }) => void>();
  const allSubs: FakeUpstreamSub[] = [];

  const emitStatus = (status: string) => {
    connected = status === "connected";
    for (const listener of Array.from(statusListeners)) {
      listener({ status });
    }
  };

  const observeEvents = () => {
    const id = nextSubId++;
    const epoch = clientEpoch;
    let observer: EventObserver | null = null;
    let lastObserver: EventObserver | null = null;
    let resolveReady!: () => void;
    let rejectReady!: (err: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const record: FakeUpstreamSub = {
      id,
      epoch,
      released: 0,
      offCalled: 0,
      readySettled: false,
      resolveReady: () => {
        if (record.readySettled) return;
        record.readySettled = true;
        resolveReady();
      },
      rejectReady: (err: Error) => {
        if (record.readySettled) return;
        record.readySettled = true;
        rejectReady(err);
      },
      emitSnapshot: () => observer?.snapshot?.(),
      emitUpdate: (seq: number) =>
        observer?.update?.({
          type: "providers_snapshot_update",
          payload: { entries: [], seq },
        }),
      emitError: () => observer?.error?.(new Error(`sub-${id}-err`)),
      emitAfterOffUpdate: (seq: number) =>
        lastObserver?.update?.({
          type: "providers_snapshot_update",
          payload: { entries: [], seq },
        }),
      emitAfterOffError: () => lastObserver?.error?.(new Error(`late-sub-${id}-err`)),
      releasePromisePending: rng.bool(0.3),
      rejectRelease: rng.bool(0.25),
    };
    allSubs.push(record);
    return {
      ready,
      subscribe: (next: EventObserver) => {
        observer = next;
        lastObserver = next;
        return () => {
          record.offCalled++;
          observer = null;
        };
      },
      release: () => {
        record.released++;
        if (record.rejectRelease) return Promise.reject(new Error(`release-${id}-err`));
        if (record.releasePromisePending) return new Promise<void>(() => {});
        return Promise.resolve();
      },
    };
  };

  const daemon = {
    get isConnected() {
      return connected;
    },
    subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
  } as unknown as DaemonClient;

  const api = {
    observeEvents,
  } as unknown as RenApi;

  return {
    daemon,
    api,
    allSubs,
    statusListeners,
    getEpoch: () => clientEpoch,
    bumpEpoch: () => {
      clientEpoch++;
    },
    emitStatus,
  };
}

const drain = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe("clientSubscriptions stateful fuzz", () => {
  it("preserves disposal silence, zero orphan leaks, and clean renewal across randomized async interleavings", async () => {
    let totalSteps = 0;
    let totalLiveUpdates = 0;
    let totalRenewals = 0;
    let totalRestored = 0;
    let totalEpochTransitions = 0;

    for (const seed of SEEDS) {
      await runSeeded("clientSubscriptions", seed, async (rng) => {
        const harness = makeFakeSubscriptionHarness(rng);
        const restoreOnInitialConnect = rng.bool(0.5);
        const trace: string[] = [];

        let disposed = false;
        let updatesAfterDispose = 0;
        let restoredAfterDispose = 0;
        let failedAfterDispose = 0;
        let updatesBeforeDispose = 0;
        let restoredBeforeDispose = 0;
        let seq = 0;

        const useRenewed = rng.bool(0.75);
        const handle = useRenewed
          ? subscribeRenewedEvent(
              harness.daemon,
              harness.api,
              "providers_snapshot_update",
              () => {
                if (disposed) updatesAfterDispose++;
                else {
                  updatesBeforeDispose++;
                  totalLiveUpdates++;
                }
              },
              {
                restoreOnInitialConnect,
                onRestored: () => {
                  if (disposed) restoredAfterDispose++;
                  else {
                    restoredBeforeDispose++;
                    totalRestored++;
                  }
                },
                onFailed: () => {
                  if (disposed) failedAfterDispose++;
                },
              },
            )
          : subscribeScopedEvent(
              harness.api,
              "providers_snapshot_update",
              () => {
                if (disposed) updatesAfterDispose++;
                else {
                  updatesBeforeDispose++;
                  totalLiveUpdates++;
                }
              },
              () => {
                if (disposed) failedAfterDispose++;
              },
              () => {
                if (disposed) restoredAfterDispose++;
                else {
                  restoredBeforeDispose++;
                  totalRestored++;
                }
              },
            );

        void handle.ready.catch(() => {});

        const checkInvariants = (ctx: string) => {
          assertInvariant(
            updatesAfterDispose === 0,
            ctx,
            `onUpdate fired ${updatesAfterDispose} times after dispose`,
          );
          assertInvariant(
            restoredAfterDispose === 0,
            ctx,
            `onRestored/onSnapshot fired ${restoredAfterDispose} times after dispose`,
          );
          assertInvariant(
            failedAfterDispose === 0,
            ctx,
            `onFailed/onError fired ${failedAfterDispose} times after dispose`,
          );
          const activeSubs = harness.allSubs.filter((s) => s.released === 0);
          if (disposed) {
            assertInvariant(
              activeSubs.length === 0,
              ctx,
              `orphaned upstream subscriptions after dispose: ids=${activeSubs.map((s) => s.id).join(",")}`,
            );
            assertInvariant(
              harness.statusListeners.size === 0,
              ctx,
              `leaked ${harness.statusListeners.size} connection status listeners after dispose`,
            );
          } else {
            assertInvariant(
              activeSubs.length === 1,
              ctx,
              `expected exactly 1 active upstream sub while live, got ${activeSubs.length}`,
            );
          }
          for (const sub of harness.allSubs) {
            assertInvariant(
              sub.released <= 1,
              ctx,
              `upstream sub ${sub.id} released ${sub.released} times`,
            );
          }
        };

        const steps = 32;
        for (let step = 0; step < steps; step++) {
          totalSteps++;
          const ctx = `seed=${seed} renewed=${useRenewed} step=${step} disposed=${disposed} trace=${trace.slice(-10).join(",")}`;
          const roll = rng.int(100);
          const latest = harness.allSubs.at(-1);
          const anySub = harness.allSubs.length > 0 ? rng.pick(harness.allSubs) : undefined;

          if (roll < 18 && anySub) {
            if (rng.bool(0.5)) {
              trace.push(`readyOk(${anySub.id})`);
              anySub.resolveReady();
            } else {
              trace.push(`readyFail(${anySub.id})`);
              anySub.rejectReady(new Error("handshake failed"));
            }
          } else if (roll < 34 && anySub) {
            trace.push(`snap(${anySub.id})`);
            anySub.emitSnapshot();
          } else if (roll < 50 && anySub) {
            seq++;
            trace.push(`upd(${anySub.id},${seq})`);
            if (rng.bool(0.25)) {
              anySub.emitAfterOffUpdate(seq);
            } else {
              anySub.emitUpdate(seq);
              if (rng.bool(0.3)) anySub.emitUpdate(seq);
            }
          } else if (roll < 66 && anySub) {
            trace.push(`err(${anySub.id})`);
            if (rng.bool(0.25)) anySub.emitAfterOffError();
            else anySub.emitError();
          } else if (roll < 84) {
            const nextStatus = rng.pick(["disconnected", "connecting", "connected", "connected"]);
            if (nextStatus === "connected" && rng.bool(0.35) && !disposed && useRenewed && latest) {
              const prevEpochSub = latest;
              const countBefore = harness.allSubs.length;
              harness.bumpEpoch();
              totalEpochTransitions++;
              trace.push(`epoch(${harness.getEpoch()})`);
              prevEpochSub.emitError();
              harness.emitStatus("disconnected");
              harness.emitStatus("connected");
              assertInvariant(
                harness.allSubs.length === countBefore + 1,
                ctx,
                `epoch transition did not open replacement subscription`,
              );
              assertInvariant(
                prevEpochSub.released === 1,
                ctx,
                `prior-epoch sub ${prevEpochSub.id} was not released`,
              );
              totalRenewals++;
              const beforeStale = updatesBeforeDispose;
              prevEpochSub.emitUpdate(++seq);
              prevEpochSub.emitAfterOffUpdate(++seq);
              assertInvariant(
                updatesBeforeDispose === beforeStale,
                ctx,
                `prior-epoch sub ${prevEpochSub.id} delivered update after epoch renewal`,
              );
              const renewedSub = harness.allSubs.at(-1)!;
              assertInvariant(
                renewedSub.epoch === harness.getEpoch(),
                ctx,
                `renewed sub epoch ${renewedSub.epoch} != current epoch ${harness.getEpoch()}`,
              );
              const beforeLive = updatesBeforeDispose;
              renewedSub.emitUpdate(++seq);
              assertInvariant(
                updatesBeforeDispose === beforeLive + 1,
                ctx,
                `renewed current-epoch sub ${renewedSub.id} failed to deliver live update`,
              );
            } else {
              trace.push(`status(${nextStatus})`);
              harness.emitStatus(nextStatus);
            }
          } else if (roll < 92 && !disposed && latest) {
            const countBefore = harness.allSubs.length;
            trace.push(`errBurst(${latest.id})`);
            latest.emitError();
            harness.emitStatus("disconnected");
            harness.emitStatus("connected");
            if (useRenewed) {
              totalRenewals++;
              assertInvariant(
                harness.allSubs.length === countBefore + 1,
                ctx,
                `transient error did not renew on reconnect`,
              );
              assertInvariant(
                latest.released === 1,
                ctx,
                `previous sub ${latest.id} not released on renewal`,
              );
              const renewedSub = harness.allSubs.at(-1)!;
              const beforeSnap = restoredBeforeDispose;
              renewedSub.emitSnapshot();
              assertInvariant(
                restoredBeforeDispose === beforeSnap + 1,
                ctx,
                `renewed sub ${renewedSub.id} did not invoke onRestored on snapshot`,
              );
            }
          } else {
            trace.push("dispose");
            disposed = true;
            handle.release();
            if (rng.bool(0.4)) handle.release();
          }

          await drain();
          checkInvariants(ctx);
        }

        const subsBeforeFinalDispose = harness.allSubs.length;
        disposed = true;
        handle.release();
        handle.release();

        for (const sub of harness.allSubs) {
          sub.resolveReady();
          sub.emitSnapshot();
          sub.emitUpdate(++seq);
          sub.emitError();
          sub.emitAfterOffUpdate(++seq);
          sub.emitAfterOffError();
        }
        harness.emitStatus("disconnected");
        harness.emitStatus("connected");
        await drain();

        const finalCtx = `seed=${seed} final renewed=${useRenewed}`;
        assertInvariant(
          harness.allSubs.length === subsBeforeFinalDispose,
          finalCtx,
          `disposed subscription spawned new upstream sub on reconnect`,
        );
        checkInvariants(finalCtx);
      });
    }

    expect(totalSteps).toBe(SEEDS.length * 32);
    expect(totalLiveUpdates).toBeGreaterThan(0);
    expect(totalRenewals).toBeGreaterThan(0);
    expect(totalRestored).toBeGreaterThan(0);
    expect(totalEpochTransitions).toBeGreaterThan(0);
  });

  it("fuzzes hostHomeDir over empty, whitespace, slash-heavy, control-char, and weird paths safely", async () => {
    const alphabet = [
      "/",
      "\\",
      " ",
      "\t",
      "\n",
      "\0",
      "a",
      "Users",
      "..",
      ".",
      "~",
      "日本語",
      "🚀",
    ];
    await runSeeded("hostHomeDir", 0x484f_4d45, (rng) => {
      const fixedInputs: Array<string | null | undefined> = [
        undefined,
        null,
        "",
        "   ",
        "\t\n",
        "/",
        "///",
        " / ",
        "/Users/me",
        "/Users/me/",
        "/Users//me///",
        "  /home/dev//sub/  ",
        "relative/path/",
        "C:\\Users\\dev\\",
        "/Users/a\0b/",
      ];

      const check = (raw: string | null | undefined, label: string) => {
        const result = hostHomeDir({
          admin: {
            getLastServerInfoMessage: () =>
              raw === undefined
                ? null
                : ({
                    homeDir: raw,
                  } as unknown as ReturnType<DaemonClient["getLastServerInfoMessage"]>),
          } as unknown as DaemonClient,
        });
        assertInvariant(
          result === null || (typeof result === "string" && result.length > 0),
          label,
          `expected null or non-empty string, got ${JSON.stringify(result)}`,
        );
        if (result !== null) {
          assertInvariant(
            !result.includes("//"),
            label,
            `result retained uncollapsed slashes: ${JSON.stringify(result)}`,
          );
          if (result.length > 1) {
            assertInvariant(
              !result.endsWith("/"),
              label,
              `result retained trailing slash: ${JSON.stringify(result)}`,
            );
          }
        }
        if (typeof raw === "string" && raw.trim() === "") {
          assertInvariant(result === null, label, `whitespace-only path did not return null`);
        }
      };

      for (const raw of fixedInputs) check(raw, `fixed=${JSON.stringify(raw)}`);

      for (let i = 0; i < 400; i++) {
        const len = rng.int(12);
        let raw = "";
        for (let j = 0; j < len; j++) raw += rng.pick(alphabet);
        check(raw, `case=${i} raw=${JSON.stringify(raw)}`);
      }
      expect(fixedInputs.length).toBeGreaterThan(0);
    });
  });

  it("fixes regressions: re-entrant release during renewal, stale lost(), unhandled ready rejections, and post-dispose silence", async () => {
    const statusListeners = new Set<(state: { status: string }) => void>();
    const releases: number[] = [];
    const observers: EventObserver[] = [];
    let nextId = 0;
    const observeEvents = vi.fn(() => {
      const id = ++nextId;
      return {
        ready: Promise.reject(new Error(`ready-fail-${id}`)),
        subscribe: (obs: EventObserver) => {
          observers.push(obs);
          if (id === 2) {
            obs.snapshot?.();
          }
          return () => {};
        },
        release: vi.fn(async () => {
          releases.push(id);
        }),
      };
    });
    const daemon = {
      isConnected: true,
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        statusListeners.add(listener);
        return () => {
          statusListeners.delete(listener);
        };
      },
    } as unknown as DaemonClient;
    const api = { observeEvents } as unknown as RenApi;

    let releaseSub = () => {};
    const sub = subscribeRenewedEvent(daemon, api, "providers_snapshot_update", () => {}, {
      onRestored: () => {
        releaseSub();
      },
    });
    releaseSub = sub.release;

    observers[0]?.error?.(new Error("transient"));
    for (const l of statusListeners) l({ status: "connected" });

    expect(observeEvents).toHaveBeenCalledTimes(2);
    expect(releases).toEqual([1, 2]);
    expect(statusListeners.size).toBe(0);

    const staleReleases: number[] = [];
    const staleObservers: EventObserver[] = [];
    let staleId = 0;
    const staleApi = {
      observeEvents: vi.fn(() => {
        const id = ++staleId;
        return {
          ready: Promise.resolve(),
          subscribe: (obs: EventObserver) => {
            staleObservers.push(obs);
            return () => {};
          },
          release: vi.fn(async () => {
            staleReleases.push(id);
          }),
        };
      }),
    } as unknown as RenApi;

    const liveSub = subscribeRenewedEvent(
      daemon,
      staleApi,
      "providers_snapshot_update",
      () => {},
      {},
    );
    staleObservers[0]?.error?.(new Error("first-drop"));
    for (const l of statusListeners) l({ status: "connected" });
    expect(staleApi.observeEvents).toHaveBeenCalledTimes(2);
    staleObservers[0]?.error?.(new Error("late-stale-error"));
    for (const l of statusListeners) l({ status: "connected" });
    expect(staleApi.observeEvents).toHaveBeenCalledTimes(2);
    liveSub.release();
    liveSub.release();
    expect(staleReleases).toEqual([1, 2]);

    const worktreeSnaps: unknown[] = [];
    let wtObs: { snapshot?: (r: { snapshot: null }) => void; error?: () => void } = {};
    const wtRelease = vi.fn(async () => {});
    const unsubWt = observeWorktreeSetup(
      {
        observeWorkspaceSetup: () =>
          ({
            ready: Promise.resolve({ snapshot: null }),
            subscribe: (o: typeof wtObs) => {
              wtObs = o;
              return () => {};
            },
            release: wtRelease,
          }) as unknown as ReturnType<DaemonClient["observeWorkspaceSetup"]>,
        subscribeConnectionStatus: ((listener: (state: { status: string }) => void) => {
          statusListeners.add(listener);
          return () => {
            statusListeners.delete(listener);
          };
        }) as unknown as DaemonClient["subscribeConnectionStatus"],
      },
      "wt-1",
      (snap) => worktreeSnaps.push(snap),
    );
    unsubWt();
    unsubWt();
    wtObs.snapshot?.({ snapshot: null });
    wtObs.error?.();
    expect(worktreeSnaps).toEqual([]);
    expect(wtRelease).toHaveBeenCalledTimes(1);

    const bgItems: unknown[] = [];
    const bgHandlers: Array<(items: unknown[]) => void> = [];
    const unsubBg = subscribeBackgroundWorkForDaemon(
      daemon,
      {
        agents: {
          ref: () => ({
            backgroundWork: {
              subscribe: (handler: (items: unknown[]) => void) => {
                bgHandlers.push(handler);
                return () => {};
              },
            },
          }),
        },
      } as unknown as RenApi,
      "t-1",
      (items) => bgItems.push(items),
    );
    unsubBg();
    for (const h of bgHandlers) h([]);
    expect(bgItems).toEqual([]);
  });

  it("releases plugin subscriptions on plugin.rpc.closed and stays disposed across reconnect", () => {
    vi.useFakeTimers();
    try {
      const statusListeners = new Set<(state: { status: string }) => void>();
      const subs: Array<{
        update?: ((msg: unknown) => void) | undefined;
        error?: ((err: unknown) => void) | undefined;
        off: ReturnType<typeof vi.fn>;
        release: ReturnType<typeof vi.fn>;
      }> = [];
      const client = {
        invokePluginRpc: vi.fn(),
        observePluginRpc: vi.fn(() => {
          const entry: (typeof subs)[number] = {
            off: vi.fn(),
            release: vi.fn(async () => {}),
          };
          subs.push(entry);
          return {
            ready: Promise.resolve({}),
            subscribe: (obs: {
              update?: (msg: unknown) => void;
              error?: (err: unknown) => void;
            }) => {
              entry.update = obs.update;
              entry.error = obs.error;
              return entry.off;
            },
            release: entry.release,
          };
        }),
        subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
      } as unknown as PluginRpcClient;

      const onUnavailable = vi.fn();
      const dispose = subscribePlugin(client, "sidebar", {
        onEvent: vi.fn(),
        onUnavailable,
      });
      expect(subs).toHaveLength(1);

      subs[0]!.update?.({ type: "plugin.rpc.closed", payload: {} });
      expect([
        onUnavailable.mock.calls.length,
        subs[0]!.off.mock.calls.length,
        subs[0]!.release.mock.calls.length,
      ]).toEqual([1, 1, 1]);

      dispose();
      for (const listener of statusListeners) listener({ status: "disconnected" });
      for (const listener of statusListeners) listener({ status: "connected" });
      vi.advanceTimersByTime(60_000);
      expect(subs).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
