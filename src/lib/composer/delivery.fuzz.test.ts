import { batch, createRoot, createSignal, untrack } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenAgentQueueItem } from "@ren/client";
import { DaemonConnectionError } from "@ren/client/internal/daemon-client";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { runSeeded } from "../../test/prng";
import { toTimelineItem, type TimelineItem } from "../timeline/timeline";
import { bindTimelineOptimisticConfirm } from "../timeline/timelineEffects";
import {
  collectConfirmedMessageIds,
  findMatchedOptimisticIds,
  mergeOptimisticItems,
} from "../timeline/timelineReconcile";
import { createComposerDelivery } from "./composerDelivery";
import { EMPTY_DRAFT, type ThreadDraft } from "./composerDrafts";
import { createOptimisticStore, PROMOTE_HANDOFF_DELAY_MS } from "./optimistic";
import { createThreadQueue, type ThreadQueueSource } from "./threadQueue";

const DELIVERY_SEEDS = [
  4340090,
  1419908,
  ...Array.from({ length: 40 }, (_, i) => 0xd311_0001 + i * 7919),
];

const drain = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`Composer delivery fuzz invariant failed (${context}): ${detail}`);
  }
}

function makeQueueItem(
  id: string,
  seq: number,
  extra: Partial<RenAgentQueueItem> = {},
): RenAgentQueueItem {
  return {
    id,
    seq,
    enqueuedAt: "2026-12-26T00:00:00.000Z",
    text: `msg:${id}`,
    sender: { kind: "user" },
    held: false,
    state: "queued",
    ...extra,
  };
}

function makeUserEcho(id: string, seq: number, threadId: string): TimelineItem {
  return toTimelineItem(
    {
      type: "user_message",
      text: `${threadId}:${id}`,
      clientMessageId: id,
      messageId: id,
    },
    `e:${threadId}:${seq}`,
  );
}

interface PendingSendRpc {
  id: number;
  threadId: string;
  mode: "send" | "queue";
  messageId: string;
  settled: boolean;
  resolve: (res: { deliveryStatus?: string; messageId: string }) => void;
  reject: (err: Error) => void;
}

interface PendingPromoteRpc {
  id: number;
  threadId: string;
  messageId: string;
  settled: boolean;
  resolve: (res: {
    promoted: boolean;
    dispatchedIds?: string[];
    reason?: "not_found" | "already_dispatching";
  }) => void;
  reject: (err: Error) => void;
}

interface PendingWithdrawRpc {
  id: number;
  threadId: string;
  messageId: string;
  settled: boolean;
  resolve: (res: {
    withdrawn: boolean;
    item?: RenAgentQueueItem;
    reason?: "not_found" | "already_dispatching";
  }) => void;
  reject: (err: Error) => void;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("composer delivery, optimistic reconciliation, and threadQueue stateful fuzz", () => {
  it("prevents ghost duplicates, stuck sendingNowMask entries, silent send loss, and cross-thread leaks", async () => {
    vi.useFakeTimers();
    let totalSteps = 0;

    for (const seed of DELIVERY_SEEDS) {
      await runSeeded("composerDelivery", seed, async (rng) => {
        const threads = [`t${seed}-a`, `t${seed}-b`, `t${seed}-c`] as const;
        const drafts: Record<string, ThreadDraft> = Object.fromEntries(
          threads.map((t) => [t, { ...EMPTY_DRAFT }]),
        );
        const serverQueue = new Map<string, RenAgentQueueItem[]>(threads.map((t) => [t, []]));
        const observedServerQueue = new Map<string, RenAgentQueueItem[]>(
          threads.map((t) => [t, []]),
        );
        const serverTimeline = new Map<string, TimelineItem[]>(threads.map((t) => [t, []]));
        const listeners = new Map<string, (state: { items: RenAgentQueueItem[] }) => void>();
        const sendRpcs: PendingSendRpc[] = [];
        const promoteRpcs: PendingPromoteRpc[] = [];
        const withdrawRpcs: PendingWithdrawRpc[] = [];
        const activeDeliveries: Promise<void>[] = [];
        const activeActions: Promise<void>[] = [];
        const errorsByThread = new Map<string, string[]>(threads.map((t) => [t, []]));
        const editedByThread = new Map<string, string[]>(threads.map((t) => [t, []]));
        const confirmedServerIds = new Map<string, Set<string>>(threads.map((t) => [t, new Set()]));
        const rolledBackMaskIds = new Map<string, Set<string>>(threads.map((t) => [t, new Set()]));
        const expectedRejectedThreads = new Set<string>();
        let rpcSeq = 0;
        let msgSeq = 0;
        let timelineSeq = 0;
        let uuidSeq = 0;

        const randomUuidSpy = vi
          .spyOn(crypto, "randomUUID")
          .mockImplementation(
            () => `00000000-0000-4000-8000-${String(++uuidSeq).padStart(12, "0")}`,
          );

        const client = {
          sendAgentMessage: (
            threadId: string,
            _text: string,
            opts: { messageId?: string; activeTurnBehavior?: string },
          ) => {
            const deferred = Promise.withResolvers<{
              deliveryStatus?: string;
              messageId: string;
            }>();
            const id = ++rpcSeq;
            const messageId = opts.messageId ?? `auto-${id}`;
            const mode = opts.activeTurnBehavior === "queue" ? "queue" : "send";
            sendRpcs.push({
              id,
              threadId,
              mode,
              messageId,
              settled: false,
              resolve: (res) => {
                if (sendRpcs.find((r) => r.id === id)?.settled) return;
                const found = sendRpcs.find((r) => r.id === id);
                if (found) found.settled = true;
                deferred.resolve(res);
              },
              reject: (err) => {
                const found = sendRpcs.find((r) => r.id === id);
                if (!found || found.settled) return;
                found.settled = true;
                deferred.reject(err);
              },
            });
            return deferred.promise;
          },
          switchAgentProvider: (
            threadId: string,
            opts: { messageId?: string; activeTurnBehavior?: string },
          ) => {
            const deferred = Promise.withResolvers<{ deliveryStatus?: "queued" }>();
            const id = ++rpcSeq;
            const messageId = opts.messageId ?? `auto-${id}`;
            const mode = opts.activeTurnBehavior === "queue" ? "queue" : "send";
            sendRpcs.push({
              id,
              threadId,
              mode,
              messageId,
              settled: false,
              resolve: (res) => {
                const found = sendRpcs.find((r) => r.id === id);
                if (!found || found.settled) return;
                found.settled = true;
                deferred.resolve(
                  res.deliveryStatus === "queued" ? { deliveryStatus: "queued" } : {},
                );
              },
              reject: (err) => {
                const found = sendRpcs.find((r) => r.id === id);
                if (!found || found.settled) return;
                found.settled = true;
                deferred.reject(err);
              },
            });
            return deferred.promise;
          },
          agents: {
            ref: (threadId: string) => ({
              queue: {
                subscribe: (listener: (state: { items: RenAgentQueueItem[] }) => void) => {
                  listeners.set(threadId, listener);
                  return () => {
                    if (listeners.get(threadId) === listener) listeners.delete(threadId);
                  };
                },
                promote: (messageId: string) => {
                  const deferred = Promise.withResolvers<{
                    promoted: boolean;
                    dispatchedIds?: string[];
                    reason?: "not_found" | "already_dispatching";
                  }>();
                  const id = ++rpcSeq;
                  const entry: PendingPromoteRpc = {
                    id,
                    threadId,
                    messageId,
                    settled: false,
                    resolve: (res) => {
                      if (entry.settled) return;
                      entry.settled = true;
                      deferred.resolve(res);
                    },
                    reject: (err) => {
                      if (entry.settled) return;
                      entry.settled = true;
                      deferred.reject(err);
                    },
                  };
                  promoteRpcs.push(entry);
                  return deferred.promise;
                },
                withdraw: (messageId: string) => {
                  const deferred = Promise.withResolvers<{
                    withdrawn: boolean;
                    item?: RenAgentQueueItem;
                    reason?: "not_found" | "already_dispatching";
                  }>();
                  const id = ++rpcSeq;
                  const entry: PendingWithdrawRpc = {
                    id,
                    threadId,
                    messageId,
                    settled: false,
                    resolve: (res) => {
                      if (entry.settled) return;
                      entry.settled = true;
                      deferred.resolve(res);
                    },
                    reject: (err) => {
                      if (entry.settled) return;
                      entry.settled = true;
                      deferred.reject(err);
                    },
                  };
                  withdrawRpcs.push(entry);
                  return deferred.promise;
                },
              },
            }),
          },
        } as unknown as RenDaemonClient;

        const [activeThreadId, setActiveThreadId] = createSignal<string | null>(threads[0]);
        const [connState, setConnState] = createSignal<DaemonConnState>("connected");
        const [clientEpoch, setClientEpoch] = createSignal(1);
        const [upcoming, setUpcoming] = createSignal<ThreadQueueSource | null>(null);
        const [activeTimeline, setActiveTimeline] = createSignal<readonly TimelineItem[]>([]);

        const pushQueue = (tid: string) => {
          const items = (serverQueue.get(tid) ?? []).map((it) => ({ ...it }));
          if (listeners.has(tid)) {
            observedServerQueue.set(tid, items);
            listeners.get(tid)?.({ items });
          }
        };

        const syncActiveTimeline = () => {
          const id = untrack(activeThreadId);
          setActiveTimeline(id ? [...(serverTimeline.get(id) ?? [])] : []);
        };

        const { optimistic, delivery, queue, dispose } = createRoot((d) => {
          const optimistic = createOptimisticStore();
          const delivery = createComposerDelivery({
            optimistic,
            updateDraft: (id, updater) => {
              drafts[id] = updater(drafts[id] ?? { ...EMPTY_DRAFT });
            },
            setError: (id, message) => {
              if (message) errorsByThread.get(id)?.push(message);
            },
            clearCarriedOptions: () => {},
            clearPendingHarnessSwitch: () => {},
            onHarnessSwitched: () => {},
            onEngage: () => {},
            onAccepted: () => {},
            onRejected: () => {},
          });
          const queue = createThreadQueue({
            client: () => client,
            clientEpoch,
            connState,
            threadId: activeThreadId,
            upcoming,
            optimistic,
            running: () => rng.bool(0.5),
            onEdit: (tid, item) => {
              editedByThread.get(tid)?.push(item.id);
            },
            onError: (tid, message) => {
              errorsByThread.get(tid)?.push(message);
            },
            onEngage: () => {},
          });
          bindTimelineOptimisticConfirm({
            switching: () => false,
            renderedThreadId: activeThreadId,
            activeThreadId,
            items: activeTimeline,
            optimistic: () => optimistic,
          });
          return { optimistic, delivery, queue, dispose: d };
        });

        const confirmTimelineEcho = (tid: string, messageId: string) => {
          const list = serverTimeline.get(tid) ?? [];
          if (!list.some((item) => item.clientMessageId === messageId)) {
            list.push(makeUserEcho(messageId, ++timelineSeq, tid));
            serverTimeline.set(tid, list);
          }
          confirmedServerIds.get(tid)?.add(messageId);
          const cur = serverTimeline.get(tid) ?? [];
          if (untrack(activeThreadId) === tid) {
            setActiveTimeline([...cur]);
          } else {
            optimistic.confirmPromotedItems(tid, cur);
            const confirmed = collectConfirmedMessageIds(cur);
            if (confirmed.length > 0) optimistic.recordConfirmedIds(tid, confirmed);
            const matched = findMatchedOptimisticIds(cur, optimistic.messagesFor(tid));
            if (matched.length > 0) optimistic.confirmMessages(tid, matched);
          }
        };

        const checkInvariants = (ctx: string) => {
          untrack(() => {
            const activeTid = activeThreadId();
            const visibleRows = queue.items();
            const activeConfirmed = activeTid
              ? (confirmedServerIds.get(activeTid) ?? new Set<string>())
              : new Set<string>();
            const seenRowIds = new Set<string>();
            for (const row of visibleRows) {
              assertInvariant(
                !seenRowIds.has(row.id),
                ctx,
                `duplicate visible queue row id=${row.id} on thread=${activeTid}`,
              );
              seenRowIds.add(row.id);
              assertInvariant(
                !activeConfirmed.has(row.id),
                ctx,
                `confirmed timeline message id=${row.id} reappeared in visible queue.items() on thread=${activeTid}`,
              );
              const masked = optimistic.sendingNowMaskFor(activeTid);
              assertInvariant(
                !masked.has(row.id),
                ctx,
                `masked queue row id=${row.id} leaked into visible queue.items()`,
              );
            }

            for (const tid of threads) {
              const masked = optimistic.sendingNowMaskFor(tid);
              for (const rolledBackId of rolledBackMaskIds.get(tid) ?? []) {
                assertInvariant(
                  !masked.has(rolledBackId),
                  ctx,
                  `rolled-back promote id=${rolledBackId} remained stuck in sendingNowMask on ${tid}`,
                );
              }
              const msgs = optimistic.messagesFor(tid);
              const confirmed = confirmedServerIds.get(tid) ?? new Set<string>();
              const srvTimeline = serverTimeline.get(tid) ?? [];
              for (const m of msgs) {
                assertInvariant(
                  !confirmed.has(m.id),
                  ctx,
                  `ghost optimistic duplicate id=${m.id} remained on ${tid} after daemon confirm`,
                );
                for (const other of threads) {
                  if (other === tid) continue;
                  assertInvariant(
                    !m.item.text?.startsWith(`${other}:`),
                    ctx,
                    `cross-thread optimistic leak: ${tid} contains item from ${other} (${m.item.text})`,
                  );
                }
              }

              const merged = mergeOptimisticItems(srvTimeline, msgs);
              const seenClientIds = new Set<string>();
              for (const item of merged) {
                const cid = item.clientMessageId;
                if (!cid) continue;
                assertInvariant(
                  !seenClientIds.has(cid),
                  ctx,
                  `merged timeline on ${tid} contains duplicate clientMessageId=${cid}`,
                );
                seenClientIds.add(cid);
              }

              for (const other of threads) {
                if (other === tid) continue;
                for (const q of optimistic.queueFor(tid)) {
                  assertInvariant(
                    !q.text.startsWith(`${other}:`),
                    ctx,
                    `cross-thread optimistic queue leak: ${tid} has item from ${other}`,
                  );
                }
              }

              if (expectedRejectedThreads.has(tid)) {
                const d = drafts[tid];
                assertInvariant(
                  Boolean(d && (d.text.length > 0 || d.rejectedSend !== null) && d.error !== null),
                  ctx,
                  `rejected send on ${tid} was silently dropped: draft=${JSON.stringify(d)}`,
                );
              }
            }
          });
        };

        const trace: string[] = [];

        try {
          for (let step = 0; step < 60; step++) {
            totalSteps++;
            const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-10).join(",")}`;
            const roll = rng.int(100);

            if (roll < 16) {
              const tid = rng.pick(threads);
              const mode = rng.bool(0.55) ? "send" : "queue";
              const useSwitch = rng.bool(0.2);
              const tag = `${tid}:m${++msgSeq}`;
              if (delivery.sendState(tid) === "idle") {
                expectedRejectedThreads.delete(tid);
                drafts[tid] = { ...EMPTY_DRAFT, text: tag };
                const switchTarget = useSwitch
                  ? {
                      provider: "codex",
                      modelId: "m1",
                      thinkingOptionId: "low",
                      permissionId: "auto",
                    }
                  : null;
                trace.push(`deliver(${tid},${mode},sw=${useSwitch},${tag})`);
                activeDeliveries.push(
                  delivery.deliver({
                    client,
                    threadId: tid,
                    mode,
                    draft: { ...EMPTY_DRAFT, text: tag },
                    reading: false,
                    plan: switchTarget
                      ? {
                          target: switchTarget,
                          issue: null,
                          sameHarness: false,
                          switchQueued: false,
                          delivery: mode,
                        }
                      : null,
                    pendingHarnessSwitch: () => switchTarget,
                    prompts: [],
                    running: mode === "queue" || rng.bool(0.5),
                  }),
                );
              }
            } else if (roll < 30) {
              const open = sendRpcs.filter((r) => !r.settled);
              if (open.length > 0) {
                const rpc = rng.pick(open);
                const outcome = rng.int(4);
                if (outcome === 0) {
                  trace.push(`sendOk(${rpc.threadId},${rpc.messageId},direct)`);
                  rpc.resolve({ messageId: rpc.messageId });
                } else if (outcome === 1) {
                  trace.push(`sendOk(${rpc.threadId},${rpc.messageId},queued)`);
                  const alreadyConfirmed = confirmedServerIds.get(rpc.threadId)?.has(rpc.messageId);
                  if (!alreadyConfirmed) {
                    const qList = serverQueue.get(rpc.threadId) ?? [];
                    if (!qList.some((it) => it.id === rpc.messageId)) {
                      qList.push(
                        makeQueueItem(rpc.messageId, ++msgSeq, {
                          text: `${rpc.threadId}:${rpc.messageId}`,
                        }),
                      );
                      serverQueue.set(rpc.threadId, qList);
                    }
                  }
                  rpc.resolve({ deliveryStatus: "queued", messageId: rpc.messageId });
                } else if (outcome === 2) {
                  trace.push(`sendErrConn(${rpc.threadId},${rpc.messageId})`);
                  expectedRejectedThreads.add(rpc.threadId);
                  rpc.reject(new DaemonConnectionError("connection dropped"));
                } else {
                  trace.push(`sendErrRpc(${rpc.threadId},${rpc.messageId})`);
                  expectedRejectedThreads.add(rpc.threadId);
                  rpc.reject(new Error("daemon rejected"));
                }
              }
            } else if (roll < 42) {
              const tid = untrack(activeThreadId);
              if (tid && untrack(connState) === "connected") {
                const visible = queue.items();
                if (visible.length > 0) {
                  const row = rng.pick(visible);
                  const kind = rng.int(3);
                  if (kind === 0) {
                    rolledBackMaskIds.get(tid)?.delete(row.id);
                    trace.push(`sendNow(${tid},${row.id})`);
                    activeActions.push(queue.sendNow(row));
                  } else if (kind === 1) {
                    trace.push(`withdraw(${tid},${row.id})`);
                    activeActions.push(queue.withdraw(row.id));
                  } else {
                    trace.push(`edit(${tid},${row.id})`);
                    activeActions.push(queue.editItem(row));
                  }
                }
              }
            } else if (roll < 56) {
              const openPromote = promoteRpcs.filter((r) => !r.settled);
              if (openPromote.length > 0) {
                const rpc = rng.pick(openPromote);
                const outcome = rng.int(5);
                const isConfirmed = confirmedServerIds.get(rpc.threadId)?.has(rpc.messageId);
                if (outcome === 0) {
                  trace.push(`promoteOk(${rpc.threadId},${rpc.messageId})`);
                  rpc.resolve({ promoted: true, dispatchedIds: [rpc.messageId] });
                } else if (outcome === 1) {
                  const rowState = observedServerQueue
                    .get(rpc.threadId)
                    ?.find((it) => it.id === rpc.messageId)?.state;
                  if (rowState === "queued" && !isConfirmed) {
                    rolledBackMaskIds.get(rpc.threadId)?.add(rpc.messageId);
                  }
                  trace.push(`promoteStayed(${rpc.threadId},${rpc.messageId})`);
                  rpc.resolve({ promoted: true, dispatchedIds: [] });
                } else if (outcome === 2) {
                  trace.push(`promoteDispatching(${rpc.threadId},${rpc.messageId})`);
                  rpc.resolve({ promoted: false, reason: "already_dispatching" });
                } else if (outcome === 3) {
                  if (!isConfirmed) rolledBackMaskIds.get(rpc.threadId)?.add(rpc.messageId);
                  trace.push(`promoteNotFound(${rpc.threadId},${rpc.messageId})`);
                  rpc.resolve({ promoted: false, reason: "not_found" });
                } else {
                  if (!isConfirmed) rolledBackMaskIds.get(rpc.threadId)?.add(rpc.messageId);
                  trace.push(`promoteErr(${rpc.threadId},${rpc.messageId})`);
                  rpc.reject(new Error("promote offline"));
                }
              }
            } else if (roll < 64) {
              const openWithdraw = withdrawRpcs.filter((r) => !r.settled);
              if (openWithdraw.length > 0) {
                const rpc = rng.pick(openWithdraw);
                const qList = serverQueue.get(rpc.threadId) ?? [];
                const found = qList.find((it) => it.id === rpc.messageId);
                if (found && rng.bool(0.55)) {
                  serverQueue.set(
                    rpc.threadId,
                    qList.filter((it) => it.id !== rpc.messageId),
                  );
                  observedServerQueue.set(
                    rpc.threadId,
                    (observedServerQueue.get(rpc.threadId) ?? []).filter(
                      (it) => it.id !== rpc.messageId,
                    ),
                  );
                  trace.push(`withdrawOk(${rpc.threadId},${rpc.messageId})`);
                  rpc.resolve({ withdrawn: true, item: found });
                } else if (rng.bool(0.5)) {
                  const reason = rng.bool() ? "already_dispatching" : "not_found";
                  trace.push(`withdrawFail(${rpc.threadId},${rpc.messageId},${reason})`);
                  rpc.resolve({ withdrawn: false, reason });
                } else {
                  trace.push(`withdrawErr(${rpc.threadId},${rpc.messageId})`);
                  rpc.reject(new Error("withdraw offline"));
                }
              }
            } else if (roll < 76) {
              const tid = rng.pick(threads);
              const qList = serverQueue.get(tid) ?? [];
              const action = rng.int(4);
              if (action === 0 && qList.length < 4) {
                const id = `srv-q-${++msgSeq}`;
                const sender = rng.bool(0.8)
                  ? ({ kind: "user" } as const)
                  : ({
                      kind: "agent_notification",
                      agentId: "sub-1",
                      event: "finished",
                      title: "worker",
                    } as const);
                qList.push(makeQueueItem(id, msgSeq, { text: `${tid}:${id}`, sender }));
                serverQueue.set(tid, qList);
                trace.push(`srvAddQ(${tid},${id})`);
              } else if (action === 1 && qList.length > 0) {
                const row = rng.pick(qList);
                row.state = row.state === "queued" ? "dispatching" : "queued";
                if (row.state === "queued" && rng.bool(0.5)) row.held = true;
                else if (row.state === "dispatching") row.held = false;
                trace.push(`srvMutQ(${tid},${row.id},${row.state},held=${row.held})`);
              } else if (action === 2 && qList.length > 0) {
                const idx = rng.int(qList.length);
                const [removed] = qList.splice(idx, 1);
                serverQueue.set(tid, qList);
                trace.push(`srvDropQ(${tid},${removed?.id ?? "?"})`);
              } else {
                trace.push(`srvPushQ(${tid})`);
              }
              pushQueue(tid);
            } else if (roll < 84) {
              const tid = rng.pick(threads);
              const candidates = [
                ...optimistic.messagesFor(tid).map((m) => m.id),
                ...optimistic.sendingNowMaskFor(tid),
              ];
              if (candidates.length > 0) {
                const id = rng.pick(candidates);
                trace.push(`echo(${tid},${id})`);
                const qList = (serverQueue.get(tid) ?? []).filter((it) => it.id !== id);
                serverQueue.set(tid, qList);
                confirmTimelineEcho(tid, id);
                if (rng.bool(0.5)) {
                  pushQueue(tid);
                }
              }
            } else if (roll < 92) {
              const nextTid = rng.bool(0.85) ? rng.pick(threads) : null;
              if (nextTid && rng.bool(0.35)) {
                trace.push(`upcoming(${nextTid})`);
                setUpcoming({ threadId: nextTid, client, clientEpoch: untrack(clientEpoch) });
              } else {
                trace.push(`switch(${nextTid ?? "null"})`);
                batch(() => {
                  setActiveThreadId(nextTid);
                  setUpcoming(null);
                  syncActiveTimeline();
                });
              }
            } else if (roll < 96) {
              const nextConn = rng.pick<DaemonConnState>(["connected", "reconnecting", "error"]);
              trace.push(`conn(${nextConn})`);
              setConnState(nextConn);
              if (nextConn === "connected" && rng.bool(0.5)) {
                setClientEpoch((n) => n + 1);
              }
            } else {
              const dt = rng.pick([PROMOTE_HANDOFF_DELAY_MS, 200, 1_600, 12_100]);
              trace.push(`tick(${dt})`);
              vi.advanceTimersByTime(dt);
            }

            await drain();
            checkInvariants(ctx());
          }

          setConnState("connected");
          for (const rpc of sendRpcs) {
            if (!rpc.settled) {
              expectedRejectedThreads.add(rpc.threadId);
              rpc.reject(new DaemonConnectionError("final disconnect"));
            }
          }
          for (const rpc of promoteRpcs) {
            if (!rpc.settled) {
              if (!confirmedServerIds.get(rpc.threadId)?.has(rpc.messageId)) {
                rolledBackMaskIds.get(rpc.threadId)?.add(rpc.messageId);
              }
              rpc.reject(new Error("final disconnect"));
            }
          }
          for (const rpc of withdrawRpcs) {
            if (!rpc.settled) rpc.reject(new Error("final disconnect"));
          }
          await Promise.all([...activeDeliveries, ...activeActions]);
          await drain();

          for (const tid of threads) {
            const rollbackCtx = `seed=${seed} pre-flush-rollback=${tid} trace=${trace.slice(-10).join(",")}`;
            checkInvariants(rollbackCtx);
          }

          for (const tid of threads) {
            batch(() => {
              setActiveThreadId(tid);
              setUpcoming(null);
              syncActiveTimeline();
            });
            await drain();
            serverQueue.set(tid, []);
            pushQueue(tid);
            vi.advanceTimersByTime(15_000);
            await drain();

            const finalCtx = `seed=${seed} settle=${tid} trace=${trace.slice(-10).join(",")}`;
            assertInvariant(
              delivery.sendState(tid) === "idle",
              finalCtx,
              `sendState remained ${delivery.sendState(tid)} after all RPCs settled`,
            );
            assertInvariant(
              optimistic.sendingNowMaskFor(tid).size === 0,
              finalCtx,
              `sendingNowMask leaked ids: ${[...optimistic.sendingNowMaskFor(tid)].join(",")}`,
            );
            assertInvariant(
              optimistic.messagesFor(tid).length === 0,
              finalCtx,
              `optimistic messages leaked after TTL: ${optimistic
                .messagesFor(tid)
                .map((m) => m.id)
                .join(",")}`,
            );
            checkInvariants(finalCtx);
          }
        } finally {
          optimistic.dispose();
          dispose();
          randomUuidSpy.mockRestore();
        }
        assertInvariant(
          threads.every((tid) => optimistic.sendingNowMaskFor(tid).size === 0),
          `seed=${seed} dispose`,
          `sendingNowMask not cleared on dispose`,
        );
      });
    }

    expect(totalSteps).toBe(DELIVERY_SEEDS.length * 60);
  });
});
