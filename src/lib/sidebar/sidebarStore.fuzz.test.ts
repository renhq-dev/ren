import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonRpcError } from "@ren/client/internal/daemon-client";
import { fakePluginClient } from "../../test/fakePluginClient";
import { runSeeded } from "../../test/prng";
import { dismissActionFailure } from "../actionFailure";
import type { PluginRpcClient } from "../daemon/pluginSubscription";
import {
  DEFAULT_SIDEBAR_STATE,
  normalizeSidebarState,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import {
  addSidebarFolder,
  deleteSidebarFolder,
  setSidebarSortMode,
  setThreadPinned,
} from "./sidebar";
import { createSidebarStore } from "./sidebarStore";

const STATE_KEY = "ren.sidebar.state.v1";
const THREADS = ["t1", "t2", "t3", "t4", "t5"] as const;
const SEEDS = Array.from({ length: 12 }, (_, i) => 0x51de_ba01 + i * 7919);

const drain = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`Sidebar fuzz invariant failed (${context}): ${detail}`);
  }
}

function checkStructuralInvariants(state: SidebarState, context: string): void {
  const normalized = normalizeSidebarState(state);
  assertInvariant(
    JSON.stringify(state) === JSON.stringify(normalized),
    context,
    `state is not normalized: ${JSON.stringify(state)}`,
  );
  const folderIds = new Set(state.folders.map((folder) => folder.id));
  assertInvariant(
    folderIds.size === state.folders.length,
    context,
    `duplicate folder ids: ${JSON.stringify(state.folders)}`,
  );
  assertInvariant(
    new Set(state.pinnedIds).size === state.pinnedIds.length,
    context,
    `duplicate pinnedIds: ${JSON.stringify(state.pinnedIds)}`,
  );
  assertInvariant(
    new Set(state.unreadIds).size === state.unreadIds.length,
    context,
    `duplicate unreadIds: ${JSON.stringify(state.unreadIds)}`,
  );
  for (const [threadId, folderId] of Object.entries(state.agentFolders)) {
    assertInvariant(
      folderIds.has(folderId),
      context,
      `dangling agentFolders[${threadId}]=${folderId}`,
    );
  }
}

interface PendingSave {
  candidate: SidebarState;
  resolve: (result: { saved: boolean; state: SidebarState }) => void;
  reject: (err: Error) => void;
}

function createFuzzHost(initial: SidebarState) {
  let state = normalizeSidebarState(initial);
  const queue: PendingSave[] = [];
  const plugin = fakePluginClient(
    (_plugin, _method, input) =>
      new Promise<{ saved: boolean; state: SidebarState }>((resolve, reject) => {
        queue.push({ candidate: input as SidebarState, resolve, reject });
      }),
  );
  return {
    plugin,
    getState: () => state,
    setState: (next: SidebarState) => {
      state = normalizeSidebarState(next);
    },
    queue,
    sync: () => {
      plugin.push(state);
      flush();
    },
    settleOldest: (mode: "apply" | "disconnect" | "reject") => {
      const next = queue.shift();
      if (!next) return false;
      if (mode === "disconnect") {
        next.reject(new Error("Not connected"));
        return true;
      }
      if (mode === "reject") {
        next.reject(new DaemonRpcError({ requestId: "r-fuzz", error: "invalid sidebar payload" }));
        return true;
      }
      if (next.candidate.rev !== state.rev) {
        next.resolve({ saved: false, state });
        return true;
      }
      state = normalizeSidebarState({ ...next.candidate, rev: next.candidate.rev + 1 });
      next.resolve({ saved: true, state });
      return true;
    },
  };
}

describe("createSidebarStore state-machine fuzz", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    });
    dismissActionFailure();
  });

  afterEach(() => {
    dismissActionFailure();
    vi.unstubAllGlobals();
  });

  it("maintains normalization, pin stability, folder cleanup, and convergence across seeded interleavings", async () => {
    let totalSteps = 0;

    for (const seed of SEEDS) {
      await runSeeded("sidebarStore", seed, async (rng) => {
        storage.clear();
        dismissActionFailure();

        const host = createFuzzHost({ ...DEFAULT_SIDEBAR_STATE, rev: 1 });
        let clientConnected = true;
        const [client, rawSetClient] = createSignal<PluginRpcClient | null>(host.plugin.client);
        const setClient = (next: PluginRpcClient | null) => {
          rawSetClient(next);
          flush();
        };
        const { store, dispose } = createRoot((d) => ({
          store: createSidebarStore(client),
          dispose: d,
        }));
        flush();
        const trace: string[] = [];
        let folderSeq = 0;

        try {
          host.sync();
          for (let step = 0; step < 28; step++) {
            totalSteps++;
            const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(",")}`;
            const roll = rng.int(100);
            const before = store.state();

            if (roll < 12) {
              const tid = rng.pick(THREADS);
              const pinned = rng.bool();
              trace.push(`pin(${tid},${pinned})`);
              store.setThreadPinned(tid, pinned);
              flush();
            } else if (roll < 24) {
              const tid = rng.pick(THREADS);
              const folder =
                before.folders.length > 0 && rng.bool(0.75) ? rng.pick(before.folders).id : null;
              const keepPin = rng.bool();
              trace.push(`${keepPin ? "move" : "moveUnpin"}(${tid},${folder})`);
              if (keepPin) {
                store.moveThreadToFolder(tid, folder);
                flush();
                assertInvariant(
                  store.state().pinnedIds.includes(tid) === before.pinnedIds.includes(tid),
                  ctx(),
                  `moveThreadToFolder altered pin state for ${tid}`,
                );
              } else {
                store.moveAndUnpinThread(tid, folder);
                flush();
                assertInvariant(
                  !store.state().pinnedIds.includes(tid),
                  ctx(),
                  `moveAndUnpinThread kept ${tid} pinned`,
                );
              }
            } else if (roll < 34) {
              const fid = `f${++folderSeq}`;
              const moveTid = rng.bool(0.4) ? rng.pick(THREADS) : null;
              trace.push(`createFolder(${fid},${moveTid})`);
              store.createFolder(`Folder ${folderSeq}`, { id: fid, moveThreadId: moveTid });
              flush();
              assertInvariant(
                store.state().folders.some((f) => f.id === fid),
                ctx(),
                `created folder ${fid} missing optimistically`,
              );
            } else if (roll < 43 && before.folders.length > 0) {
              const target = rng.pick(before.folders);
              const prevPins = before.pinnedIds;
              trace.push(`deleteFolder(${target.id})`);
              store.deleteFolder(target.id);
              flush();
              const after = store.state();
              assertInvariant(
                !after.folders.some((f) => f.id === target.id),
                ctx(),
                `deleted folder ${target.id} still present`,
              );
              assertInvariant(
                JSON.stringify(after.pinnedIds) === JSON.stringify(prevPins),
                ctx(),
                `deleteFolder changed pinnedIds`,
              );
            } else if (roll < 51 && before.folders.length > 1) {
              const target = rng.pick(before.folders);
              const toIndex = rng.int(before.folders.length);
              const prevIds = new Set(before.folders.map((f) => f.id));
              const prevPins = before.pinnedIds;
              trace.push(`moveFolder(${target.id},${toIndex})`);
              store.moveFolder(target.id, toIndex);
              flush();
              const after = store.state();
              const afterIds = new Set(after.folders.map((f) => f.id));
              assertInvariant(
                afterIds.size === prevIds.size && [...prevIds].every((id) => afterIds.has(id)),
                ctx(),
                `moveFolder lost or duplicated folders`,
              );
              assertInvariant(
                JSON.stringify(after.pinnedIds) === JSON.stringify(prevPins),
                ctx(),
                `moveFolder changed pinnedIds`,
              );
            } else if (roll < 58 && before.folders.length > 0) {
              const target = rng.pick(before.folders);
              const prevPins = before.pinnedIds;
              trace.push(`renameFolder(${target.id})`);
              store.renameFolder(target.id, `Renamed ${step}`);
              flush();
              assertInvariant(
                JSON.stringify(store.state().pinnedIds) === JSON.stringify(prevPins),
                ctx(),
                `renameFolder changed pinnedIds`,
              );
            } else if (roll < 64) {
              const mode = rng.bool() ? "attention" : "recent";
              const prevPins = before.pinnedIds;
              trace.push(`sort(${mode})`);
              store.setSortMode(mode);
              flush();
              assertInvariant(
                JSON.stringify(store.state().pinnedIds) === JSON.stringify(prevPins),
                ctx(),
                `setSortMode changed pinnedIds`,
              );
            } else if (roll < 70) {
              const tid = rng.pick(THREADS);
              const unread = rng.bool();
              trace.push(`unread(${tid},${unread})`);
              store.setThreadUnread(tid, unread);
              flush();
            } else if (roll < 82) {
              const cur = host.getState();
              let remote = cur;
              const kind = rng.int(4);
              if (kind === 0) {
                remote = setThreadPinned(cur, "remote-pin", rng.bool());
              } else if (kind === 1) {
                remote = addSidebarFolder(cur, `Remote ${step}`, `rf-${step}`).state;
              } else if (kind === 2 && cur.folders.length > 0) {
                remote = deleteSidebarFolder(cur, rng.pick(cur.folders).id);
              } else {
                remote = setSidebarSortMode(
                  cur,
                  cur.sortMode === "recent" ? "attention" : "recent",
                );
              }
              host.setState({ ...remote, rev: cur.rev + 1 });
              trace.push(`remoteConflict(rev=${host.getState().rev})`);
              if (rng.bool(0.5)) host.sync();
            } else if (roll < 94 && host.queue.length > 0) {
              const mode = rng.bool(0.75) ? "apply" : rng.bool(0.6) ? "disconnect" : "reject";
              trace.push(`settle(${mode})`);
              host.settleOldest(mode);
              await drain();
            } else {
              trace.push("reconnect");
              clientConnected = false;
              setClient(null);
              while (host.queue.length > 0) host.settleOldest("disconnect");
              await drain();
              clientConnected = true;
              setClient(host.plugin.client);
              host.sync();
              await drain();
            }

            flush();
            checkStructuralInvariants(store.state(), ctx());
          }

          if (!clientConnected) {
            clientConnected = true;
            setClient(host.plugin.client);
          }
          host.sync();
          await drain();
          for (let guard = 0; guard < 200 && host.queue.length > 0; guard++) {
            host.settleOldest("apply");
            await drain();
          }
          host.sync();
          await drain();

          const finalCtx = `seed=${seed} final trace=${trace.slice(-10).join(",")}`;
          assertInvariant(
            host.queue.length === 0,
            finalCtx,
            `pending saves did not drain (${host.queue.length})`,
          );
          checkStructuralInvariants(store.state(), finalCtx);
          assertInvariant(
            JSON.stringify(store.state()) === JSON.stringify(host.getState()),
            finalCtx,
            `client diverged from host: client=${JSON.stringify(store.state())} host=${JSON.stringify(host.getState())}`,
          );
          const cached = storage.get(STATE_KEY);
          assertInvariant(
            cached !== undefined &&
              JSON.stringify(normalizeSidebarState(JSON.parse(cached))) ===
                JSON.stringify(host.getState()),
            finalCtx,
            `localStorage cache diverged from host`,
          );
        } finally {
          dispose();
        }
      });
    }

    expect(totalSteps).toBe(SEEDS.length * 28);
  });

  it("replays local typed intents over concurrent disjoint rev conflicts without losing either side", async () => {
    let checked = 0;

    for (const seed of SEEDS) {
      await runSeeded("sidebarStore-conflict", seed ^ 0x2222, async (rng) => {
        storage.clear();
        const base = addSidebarFolder(
          addSidebarFolder({ ...DEFAULT_SIDEBAR_STATE, rev: 2 }, "Alpha", "f-a").state,
          "Beta",
          "f-b",
        ).state;
        const host = createFuzzHost(base);
        const { store, dispose } = createRoot((d) => ({
          store: createSidebarStore(() => host.plugin.client),
          dispose: d,
        }));
        flush();

        try {
          host.sync();
          const conflicts = 1 + rng.int(3);
          const remoteThread = `remote-${seed}`;
          const localThread = `local-${seed}`;
          const localFolderId = `lf-${seed}`;

          store.setThreadPinned(localThread, true);
          store.createFolder("Local Work", { id: localFolderId });
          store.moveThreadToFolder(localThread, localFolderId);
          store.moveFolder("f-b", 0);

          for (let c = 0; c < conflicts; c++) {
            const cur = host.getState();
            let next = setThreadPinned(cur, remoteThread, true);
            next = addSidebarFolder(next, `Remote ${c}`, `rf-${c}`).state;
            host.setState({ ...next, rev: cur.rev + 1 });
            host.settleOldest("apply");
            await drain();
          }
          for (let guard = 0; guard < 32 && host.queue.length > 0; guard++) {
            host.settleOldest("apply");
            await drain();
          }

          const ctx = `seed=${seed} conflicts=${conflicts}`;
          const final = host.getState();
          assertInvariant(
            final.pinnedIds.includes(localThread),
            ctx,
            `local pin ${localThread} lost on replay`,
          );
          assertInvariant(
            final.pinnedIds.includes(remoteThread),
            ctx,
            `remote pin ${remoteThread} lost on replay`,
          );
          assertInvariant(
            final.agentFolders[localThread] === localFolderId,
            ctx,
            `local folder placement lost on replay`,
          );
          const idxB = final.folders.findIndex((f) => f.id === "f-b");
          const idxA = final.folders.findIndex((f) => f.id === "f-a");
          assertInvariant(
            idxB >= 0 && idxA >= 0 && idxB < idxA,
            ctx,
            `anchor-based moveFolder order not preserved: ${JSON.stringify(final.folders.map((f) => f.id))}`,
          );
          checked++;
        } finally {
          dispose();
        }
      });
    }

    expect(checked).toBe(SEEDS.length);
  });
});
