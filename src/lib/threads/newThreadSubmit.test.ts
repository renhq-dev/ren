import { createRoot, createSignal, untrack } from "solid-js";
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
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import { runSeeded } from "../../test/prng";
import type { NewThreadDraft } from "./newThreadResolution";
import { submitNewThreadDraft, type CreateThreadOptions } from "./newThreadSubmit";
import { createPendingThreadsOverlay } from "./pendingThreads";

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
});

describe("submitNewThreadDraft stateful fuzz", () => {
  it("preserves pendingThread, optimistic, and draft invariants across submitNewThreadDraft races and retries", async () => {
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
        let uuidSeq = 0;
        const randomUuidSpy = vi
          .spyOn(crypto, "randomUUID")
          .mockImplementation(
            () => `11111111-1111-4000-8000-${String(++uuidSeq).padStart(12, "0")}`,
          );

        const [threads, setThreads] = createSignal<RenAgent[]>([]);
        const [connState, setConnState] = createSignal<DaemonConnState>("connected");
        const [selectedId, setSelectedId] = createSignal<string | null>(null);
        const [sidebarState] = createSignal<SidebarState>(DEFAULT_SIDEBAR_STATE);
        const [draftOpen, setDraftOpen] = createSignal(true);
        const [draftOnline, setDraftOnline] = createSignal(true);
        const storedRef: { current: NewThreadDraft | null } = { current: null };
        let lastError: string | null = null;
        const pendingRpcs: PendingCreateRpc[] = [];
        const inflightSubmits: Promise<void>[] = [];
        const recordedChoices: string[] = [];
        let rpcId = 0;

        const { optimistic, pendingThreads, dispose } = createRoot((d) => {
          const optimistic = createOptimisticStore();
          const pendingThreads = createPendingThreadsOverlay({
            threads,
            locations: () => [workspace("w1")],
            selectedId,
            setSelectedId,
            sidebarState,
            moveThreadToFolder: () => {},
            setThreadPinned: () => {},
            setThreadUnread: () => {},
            optimistic,
            clearDraftIfFor: (tid) => {
              if (storedRef.current?.pendingAgentId === tid) storedRef.current = null;
            },
          });
          return { optimistic, pendingThreads, dispose: d };
        });

        const makeDraft = (text: string, reuse?: NewThreadDraft | null): NewThreadDraft => ({
          text,
          destination: { kind: "worktree", projectId: "p1", label: "ren" },
          worktreeOptions: null,
          folderId: null,
          hasExplicitFolder: false,
          provider: "claude",
          modelId: "opus",
          thinkingOptionId: null,
          modeId: "plan",
          systemPrompt: null,
          systemPromptSource: null,
          providerOptions: null,
          carriesOptions: false,
          createdWorkspaceId: null,
          pendingAgentId: reuse?.pendingAgentId ?? null,
          pendingClientMessageId: reuse?.pendingClientMessageId ?? null,
          pendingHadImages: reuse?.pendingHadImages ?? false,
          pendingHadAttachments: reuse?.pendingHadAttachments ?? false,
        });

        const checkInvariants = (ctx: string) => {
          untrack(() => {
            const pendingMap = pendingThreads.pendingCreations();
            for (const [tid, entry] of Object.entries(pendingMap)) {
              if (!entry) continue;
              const seenMsgIds = new Set<string>();
              for (const m of optimistic.messagesFor(tid)) {
                assertInvariant(
                  !seenMsgIds.has(m.id),
                  ctx,
                  `duplicate optimistic message id=${m.id} on pending thread ${tid}`,
                );
                seenMsgIds.add(m.id);
              }
              if (entry.phase === "failed") {
                assertInvariant(
                  !optimistic.isStarting(tid),
                  ctx,
                  `failed pending thread ${tid} still has optimistic.isStarting=true`,
                );
                assertInvariant(
                  typeof entry.onRetry === "function",
                  ctx,
                  `failed pending thread ${tid} missing onRetry handler`,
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
              const saved = storedRef.current;
              const reusableDraft =
                rng.bool(0.3) &&
                saved?.pendingAgentId &&
                !untrack(threads).some((t) => t.id === saved.pendingAgentId) &&
                !untrack(pendingThreads.pendingCreations)[saved.pendingAgentId]
                  ? saved
                  : null;
              const text = reusableDraft ? reusableDraft.text : `prompt-${seed}-${step}`;
              const draft = {
                ...makeDraft(text, reusableDraft),
                destination: dest,
              };
              trace.push(`submit(${dest.kind},reuse=${reusableDraft !== null})`);
              totalSubmissions++;
              inflightSubmits.push(
                submitNewThreadDraft({
                  daemon: {
                    threads,
                    connState,
                    setSelectedId,
                    createThread: (options) => {
                      if (
                        reusableDraft &&
                        options.rawThreadId === reusableDraft.pendingAgentId &&
                        options.clientMessageId === reusableDraft.pendingClientMessageId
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
                  },
                  sidebar: {
                    state: sidebarState,
                    recordNewThreadChoice: (choice) => {
                      if (choice.threadId) recordedChoices.push(choice.threadId);
                    },
                    expandFolder: () => {},
                    expandSection: () => {},
                  },
                  optimistic,
                  pendingThreads,
                  primaryHostId: () => null,
                  remoteHostId: (h) => h,
                  activeHostId: () => null,
                  draftHostOnline: draftOnline,
                  shownDraft: () => draft,
                  files: () => ({ images: [], attachments: [], uploads: [] }),
                  harnessEntry: () => harnessCatalog[0] ?? null,
                  activeModel: () => harnessCatalog[0]?.models[0] ?? null,
                  targetIssue: () => null,
                  draftLocation: () => dest,
                  worktreeOptions: () => null,
                  locationValid: () => true,
                  reasoningId: () => null,
                  permissionId: () => "plan",
                  catalog: () => buildNewThreadCatalog([project], [workspace("w1")], threads()),
                  harnessCatalogFor: () => harnessCatalog,
                  movedFolderId: () => null,
                  canReusePendingIds: (d) => Boolean(d.pendingAgentId),
                  saveDraft: (next) => {
                    storedRef.current = next;
                  },
                  clearDraftIfFor: (tid) => {
                    if (storedRef.current?.pendingAgentId === tid) storedRef.current = null;
                  },
                  patchStoredDraftFor: (tid, patch) => {
                    if (storedRef.current?.pendingAgentId === tid) {
                      storedRef.current = { ...storedRef.current, ...patch };
                    }
                  },
                  setError: (err) => {
                    lastError = err;
                  },
                  resetDraft: () => {},
                  setDraftOpen,
                }),
              );
            } else if (roll < 62) {
              const open = pendingRpcs.filter((r) => !r.settled);
              if (open.length > 0) {
                const rpc = rng.pick(open);
                const outcome = rng.int(4);
                if (outcome === 0) {
                  trace.push(`locCreated(${rpc.threadId})`);
                  rpc.options.onLocationCreated(`ws-${rpc.id}`);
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
                  rpc.reject(new Error("timeout after create"));
                }
              }
            } else if (roll < 82) {
              const failed = Object.values(pendingThreads.pendingCreations()).filter(
                (entry) => entry?.phase === "failed" && entry.onRetry,
              );
              if (failed.length > 0) {
                const entry = rng.pick(failed);
                if (entry) {
                  if (rng.bool(0.45)) {
                    trace.push(`clearFailed(${entry.threadId})`);
                    optimistic.rejectSend(entry.threadId, entry.clientMessageId);
                    pendingThreads.clearPending(entry.threadId);
                  } else if (entry.onRetry) {
                    trace.push(`retry(${entry.threadId})`);
                    entry.onRetry();
                  }
                }
              }
            } else if (roll < 90) {
              const nextConn = rng.pick<DaemonConnState>(["connected", "reconnecting"]);
              setConnState(nextConn);
              setDraftOnline(rng.bool(0.75));
              trace.push(`conn(${nextConn})`);
            } else {
              const tids = Object.keys(pendingThreads.pendingCreations());
              if (tids.length > 0) {
                const tid = rng.pick(tids);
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
          setDraftOnline(true);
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
              rpc.resolve();
            }
          }
          await Promise.all(inflightSubmits);
          await drain();

          for (const entry of Object.values(pendingThreads.pendingCreations())) {
            if (entry?.phase === "failed" && entry.onRetry) {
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
              rpc.resolve();
            }
          }
          await drain();

          const finalCtx = `seed=${seed} selected=${untrack(selectedId)} draftOpen=${untrack(draftOpen)} err=${lastError}`;
          assertInvariant(
            Object.keys(pendingThreads.pendingCreations()).length === 0,
            finalCtx,
            `pending creations leaked after all retries resolved: ${Object.keys(pendingThreads.pendingCreations()).join(",")}`,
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
          dispose();
          randomUuidSpy.mockRestore();
        }
      });
    }

    expect(totalSubmissions).toBeGreaterThan(0);
    expect(totalReuses).toBeGreaterThan(0);
  });
});
