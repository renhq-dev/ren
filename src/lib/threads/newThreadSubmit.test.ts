import { NEW_THREAD } from "../composer/draftStore";
import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import { asHostKey } from "../daemon/hostRef";
import { flush, createRoot, createSignal, untrack } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenAgent, RenProject, RenWorkspace } from "@ren/client";
import {
  DEFAULT_SIDEBAR_STATE,
  type NewThreadLocation,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { createOptimisticStore } from "../composer/optimistic";
import type { DaemonConnState } from "../daemon/daemon";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { fakeDaemon, fakeHostPool, fakeProfiles } from "../../test/fakeDaemon";
import { runSeeded } from "../../test/prng";
import {
  createNewThreadStore,
  loadNewThreadDraft,
  saveNewThreadDraft,
  type CreateThreadOptions,
} from "./newThreadStore";

const NEW_THREAD_SEEDS = [
  2119196925,
  ...Array.from({ length: 30 }, (_, i) => 0x7e4d_0001 + i * 6151),
];

const drain = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`newThreadSubmit fuzz invariant failed (${context}): ${detail}`);
  }
}

interface PendingCreateRpc {
  id: number;
  options: CreateThreadOptions;
  threadId: string;
  settled: boolean;
  resolve: () => void;
  reject: (err: Error) => void;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("submitNewThreadDraft stateful fuzz", () => {
  it("preserves pendingThread, optimistic, and draft invariants across submit races and retries", async () => {
    vi.useFakeTimers();
    let totalSubmissions = 0;
    let totalReuses = 0;

    const project = {
      projectId: "p1",
      projectDisplayName: "ren",
      projectRootPath: "/ren",
      projectKind: "git",
    } as RenProject;
    const workspace = (id: string) =>
      ({
        id,
        name: id,
        projectId: "p1",
        projectDisplayName: "ren",
        projectRootPath: "/ren",
        projectKind: "git",
        workspaceKind: "worktree",
        workspaceDirectory: `/ren/${id}`,
        branch: id,
      }) as RenWorkspace;
    const harnessCatalog: HarnessCatalogEntry[] = [
      {
        provider: "claude",
        label: "Claude",
        models: [{ id: "opus", label: "Opus", isDefault: true, thinkingOptions: [] }],
        modes: [{ id: "plan", label: "Plan" }],
        defaultModeId: "plan",
      },
    ];

    for (const seed of NEW_THREAD_SEEDS) {
      await runSeeded("newThreadSubmit", seed, async (rng) => {
        const storageMap = new Map<string, string>();
        vi.stubGlobal("window", {});
        vi.stubGlobal("localStorage", {
          getItem: (k: string) => storageMap.get(k) ?? null,
          setItem: (k: string, v: string) => void storageMap.set(k, v),
          removeItem: (k: string) => void storageMap.delete(k),
        });

        let uuidSeq = 0;
        const randomUuidSpy = vi
          .spyOn(crypto, "randomUUID")
          .mockImplementation(
            () => `11111111-1111-4000-8000-${String(++uuidSeq).padStart(12, "0")}`,
          );

        const [threads, setThreads] = createSignal<RenAgent[]>([]);
        const [connState, setConnState] = createSignal<DaemonConnState>("connected");
        const [selectedId, setSelectedId] = createSignal<string | null>(null);
        const sidebarState = (): SidebarState => DEFAULT_SIDEBAR_STATE;
        const pendingRpcs: PendingCreateRpc[] = [];
        const inflightSubmits: Promise<void>[] = [];
        const recordedChoices: string[] = [];
        let rpcId = 0;
        let expectedReuse: { agentId: string; msgId: string } | null = null;
        const disposers: Array<() => void> = [];

        const makeStore = (optimistic: ReturnType<typeof createOptimisticStore>) => {
          const daemon = fakeDaemon({
            threads,
            primaryThreads: threads,
            locations: () => [workspace("w1")],
            primaryLocations: () => [workspace("w1")],
            projects: () => [project],
            profiles: fakeProfiles(),
            connState,
            selectedId,
            setSelectedId,
            hostPool: fakeHostPool(),
            createThread: (options) => {
              if (
                expectedReuse &&
                options.rawThreadId === expectedReuse.agentId &&
                options.clientMessageId === expectedReuse.msgId
              ) {
                totalReuses++;
              }
              const deferred = Promise.withResolvers<void>();
              const id = ++rpcId;
              const tid = options.rawThreadId;
              const entry: PendingCreateRpc = {
                id,
                options,
                threadId: tid,
                settled: false,
                resolve: () => {
                  if (entry.settled) return;
                  entry.settled = true;
                  deferred.resolve();
                },
                reject: (err) => {
                  if (entry.settled) return;
                  entry.settled = true;
                  deferred.reject(err);
                },
              };
              pendingRpcs.push(entry);
              return deferred.promise;
            },
          });
          const hostRegistry = fakeHostRegistry(daemon, () => harnessCatalog);
          return createNewThreadStore({
            daemon,
            hostRegistry,
            sidebar: {
              state: sidebarState,
              moveThreadToFolder: () => {},
              setThreadPinned: () => {},
              setThreadUnread: () => {},
              setProjectDefault: () => {},
              recordNewThreadChoice: (choice) => {
                if (choice.threadId) recordedChoices.push(choice.threadId);
              },
              expandFolder: () => {},
              expandSection: () => {},
            },
            optimistic,
          });
        };

        const { optimistic, store } = createRoot((d) => {
          disposers.push(d);
          const optimistic = createOptimisticStore();
          const store = makeStore(optimistic);
          return { optimistic, store };
        });
        flush();

        const stores = [store];

        const allPending = () =>
          stores.flatMap((s) =>
            [...s.pendingThreadIds()]
              .map((tid) => ({ store: s, entry: s.pendingFor(tid) }))
              .filter(
                (
                  item,
                ): item is {
                  store: typeof store;
                  entry: NonNullable<ReturnType<typeof store.pendingFor>>;
                } => item.entry !== null,
              ),
          );

        const checkInvariants = (ctx: string) => {
          untrack(() => {
            for (const { entry } of allPending()) {
              const seenMsgIds = new Set<string>();
              for (const m of optimistic.messagesFor(entry.threadId)) {
                assertInvariant(
                  !seenMsgIds.has(m.id),
                  ctx,
                  `duplicate optimistic message id=${m.id} on pending thread ${entry.threadId}`,
                );
                seenMsgIds.add(m.id);
              }
              if (entry.phase === "failed") {
                assertInvariant(
                  !optimistic.isStarting(entry.threadId),
                  ctx,
                  `failed pending thread ${entry.threadId} still has optimistic.isStarting=true`,
                );
                assertInvariant(
                  typeof entry.onRetry === "function",
                  ctx,
                  `failed pending thread ${entry.threadId} missing onRetry handler`,
                );
              }
            }
          });
        };

        const trace: string[] = [];

        try {
          for (let step = 0; step < 30; step++) {
            const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
            const roll = rng.int(100);

            if (roll < 30) {
              const dest: NewThreadLocation = rng.bool(0.5)
                ? { kind: "worktree", projectId: "p1", label: "ren" }
                : { kind: "workspace", workspaceId: "w1", projectId: "p1", label: "w1" };
              const saved = loadNewThreadDraft();
              const failedForSaved = saved.pendingAgentId
                ? allPending().find(
                    ({ entry }) =>
                      entry.threadId === saved.pendingAgentId && entry.phase === "failed",
                  )
                : undefined;
              const canReuse =
                rng.bool(0.35) &&
                Boolean(saved.pendingAgentId) &&
                Boolean(saved.pendingClientMessageId) &&
                Boolean(failedForSaved) &&
                !untrack(threads).some((t) => t.id === saved.pendingAgentId);

              trace.push(`submit(${dest.kind},reuse=${canReuse})`);
              totalSubmissions++;
              if (canReuse && failedForSaved) {
                expectedReuse = {
                  agentId: saved.pendingAgentId!,
                  msgId: saved.pendingClientMessageId!,
                };
                failedForSaved.store.dismissFailed(failedForSaved.entry.threadId);
                flush();
                saveNewThreadDraft(saved);
                const reloaded = createRoot((d) => {
                  disposers.push(d);
                  return makeStore(optimistic);
                });
                flush();
                stores.push(reloaded);
                reloaded.openDraft();
                flush();
                inflightSubmits.push(reloaded.composerDraft()!.onSubmit());
              } else {
                expectedReuse = null;
                store.openDraft();
                flush();
                store.selectLocation(dest);
                flush();
                store.drafts.commitText(NEW_THREAD, `prompt-${seed}-${step}`);
                flush();
                inflightSubmits.push(store.composerDraft()!.onSubmit());
              }
            } else if (roll < 62) {
              const open = pendingRpcs.filter((r) => !r.settled);
              if (open.length > 0) {
                const rpc = rng.pick(open);
                const outcome = rng.int(4);
                if (outcome === 0) {
                  trace.push(`locCreated(${rpc.threadId})`);
                  rpc.options.onLocationCreated(asHostKey(`ws-${rpc.id}`));
                } else if (outcome === 1) {
                  trace.push(`createOk(${rpc.threadId})`);
                  setThreads((prev) => [
                    ...prev,
                    {
                      id: rpc.threadId,
                      provider: "claude",
                      workspaceId: "w1",
                      status: "idle",
                    } as RenAgent,
                  ]);
                  flush();
                  rpc.resolve();
                } else if (outcome === 2) {
                  trace.push(`createFailNoThread(${rpc.threadId})`);
                  rpc.reject(new Error("worktree failed"));
                } else {
                  trace.push(`createFailAlreadyExists(${rpc.threadId})`);
                  setThreads((prev) => [
                    ...prev,
                    {
                      id: rpc.threadId,
                      provider: "claude",
                      workspaceId: "w1",
                      status: "idle",
                    } as RenAgent,
                  ]);
                  flush();
                  rpc.reject(new Error("timeout after create"));
                }
              }
            } else if (roll < 82) {
              const failed = allPending().filter(
                ({ entry }) => entry.phase === "failed" && entry.onRetry,
              );
              if (failed.length > 0) {
                const picked = rng.pick(failed);
                if (rng.bool(0.45)) {
                  trace.push(`clearFailed(${picked.entry.threadId})`);
                  picked.store.dismissFailed(picked.entry.threadId);
                } else if (picked.entry.onRetry) {
                  trace.push(`retry(${picked.entry.threadId})`);
                  picked.entry.onRetry();
                }
              }
            } else if (roll < 90) {
              const nextConn = rng.pick<DaemonConnState>(["connected", "reconnecting"]);
              setConnState(nextConn);
              flush();
              trace.push(`conn(${nextConn})`);
            } else {
              const items = allPending();
              if (items.length > 0) {
                const tid = rng.pick(items).entry.threadId;
                const msg = optimistic.messagesFor(tid)[0];
                if (msg) {
                  trace.push(`confirm(${tid},${msg.id})`);
                  optimistic.confirmMessages(tid, [msg.id]);
                }
              }
            }

            await drain();
            checkInvariants(ctx());
          }

          setConnState("connected");
          flush();
          for (const rpc of pendingRpcs) {
            if (!rpc.settled) {
              setThreads((prev) =>
                prev.some((t) => t.id === rpc.threadId)
                  ? prev
                  : [
                      ...prev,
                      {
                        id: rpc.threadId,
                        provider: "claude",
                        workspaceId: "w1",
                        status: "idle",
                      } as RenAgent,
                    ],
              );
              flush();
              rpc.resolve();
            }
          }
          await Promise.all(inflightSubmits);
          await drain();

          for (const { entry } of allPending()) {
            if (entry.phase === "failed" && entry.onRetry) {
              entry.onRetry();
            }
          }
          await drain();
          for (const rpc of pendingRpcs) {
            if (!rpc.settled) {
              setThreads((prev) =>
                prev.some((t) => t.id === rpc.threadId)
                  ? prev
                  : [
                      ...prev,
                      {
                        id: rpc.threadId,
                        provider: "claude",
                        workspaceId: "w1",
                        status: "idle",
                      } as RenAgent,
                    ],
              );
              flush();
              rpc.resolve();
            }
          }
          await drain();

          const remaining = allPending().map((p) => p.entry.threadId);
          const finalCtx = `seed=${seed} selected=${untrack(selectedId)}`;
          assertInvariant(
            remaining.length === 0,
            finalCtx,
            `pending creations leaked after all retries resolved: ${remaining.join(",")}`,
          );
          for (const tid of recordedChoices) {
            const msgs = optimistic.messagesFor(tid);
            for (const m of msgs) {
              assertInvariant(
                m.state === "sent",
                finalCtx,
                `finalized thread ${tid} still has un-acked message ${m.id} (${m.state})`,
              );
            }
          }
        } finally {
          optimistic.dispose();
          for (const d of disposers) d();
          randomUuidSpy.mockRestore();
        }
      });
    }

    expect(totalSubmissions).toBeGreaterThan(0);
    expect(totalReuses).toBeGreaterThan(0);
  });
});
