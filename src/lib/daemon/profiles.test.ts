import { flush, createEffect, createMemo, createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { RenApi } from "@ren/client";
import { createHostConfigStore, type DaemonConfig } from "./hostConfigStore";
import { createProfilesStore } from "./profiles";
import { must } from "../../test/assert";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const INITIAL = [
  { id: "a", name: "Alpha", provider: "claude" },
  { id: "b", name: "Beta", provider: "codex" },
  { id: "c", name: "Gamma", provider: "antigravity" },
];

describe("createProfilesStore optimistic moveTo", () => {
  it("applies index moves optimistically, persists in a single patch, and rolls back on failure", async () => {
    let dispose = () => {};
    let current = [...INITIAL];
    let getDeferred = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
    let patchDeferred = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
    const get = vi.fn(() => getDeferred.promise);
    const patch = vi.fn((body: { agentProfiles: typeof INITIAL }) => {
      current = body.agentProfiles;
      return patchDeferred.promise;
    });
    const hostConfig = createHostConfigStore({
      config: { get, patch } as unknown as RenApi["config"],
    });

    const store = createRoot((d) => {
      dispose = d;
      return createProfilesStore(() => hostConfig);
    });
    flush();

    try {
      const boot = hostConfig.forceRefresh();
      getDeferred.resolve({ config: { agentProfiles: current } });
      await boot;
      expect(store.handle.list().map((p) => p.id)).toEqual(["a", "b", "c"]);

      const noOp = await store.handle.moveTo("b", 1);
      flush();
      expect(noOp.map((p) => p.id)).toEqual(["a", "b", "c"]);
      expect(patch).toHaveBeenCalledTimes(0);

      getDeferred = deferred();
      patchDeferred = deferred();
      const movePromise = store.handle.moveTo("c", 0);
      flush();
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);

      getDeferred.resolve({ config: { agentProfiles: INITIAL } });
      await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
      expect(must(patch.mock.calls[0])[0].agentProfiles.map((p: { id: string }) => p.id)).toEqual([
        "c",
        "a",
        "b",
      ]);

      patchDeferred.resolve({ config: { agentProfiles: current } });
      const saved = await movePromise;
      expect(saved.map((p) => p.id)).toEqual(["c", "a", "b"]);
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);

      getDeferred = deferred();
      patchDeferred = deferred();
      const failPromise = store.handle.moveTo("b", 0);
      flush();
      expect(store.handle.list().map((p) => p.id)).toEqual(["b", "c", "a"]);
      const remoteSnapshot = [
        { id: "c", name: "Gamma Edited", provider: "antigravity" },
        { id: "a", name: "Alpha", provider: "claude" },
        { id: "b", name: "Beta", provider: "codex" },
      ];
      getDeferred.resolve({ config: { agentProfiles: remoteSnapshot } });
      await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
      patchDeferred.reject(new Error("Daemon rejected patch"));
      await expect(failPromise).rejects.toThrow("Daemon rejected patch");
      expect(store.handle.list().map((p) => p.name)).toEqual(["Gamma Edited", "Alpha", "Beta"]);
    } finally {
      dispose();
    }
  });

  it("serializes overlapping moves and rolls back dual failures to the last committed daemon order", async () => {
    let dispose = () => {};
    let daemonState = [...INITIAL];
    const getQueue: Array<
      ReturnType<typeof deferred<{ config: { agentProfiles: typeof INITIAL } }>>
    > = [];
    const patchQueue: Array<
      ReturnType<typeof deferred<{ config: { agentProfiles: typeof INITIAL } }>>
    > = [];
    const get = vi.fn(() => {
      const next = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
      getQueue.push(next);
      return next.promise;
    });
    const patch = vi.fn((body: { agentProfiles: typeof INITIAL }) => {
      daemonState = body.agentProfiles;
      const next = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
      patchQueue.push(next);
      return next.promise;
    });
    const hostConfig = createHostConfigStore({
      config: { get, patch } as unknown as RenApi["config"],
    });

    const store = createRoot((d) => {
      dispose = d;
      return createProfilesStore(() => hostConfig);
    });
    flush();

    try {
      const boot = hostConfig.forceRefresh();
      must(getQueue[0]).resolve({ config: { agentProfiles: daemonState } });
      await boot;
      expect(store.handle.list().map((p) => p.id)).toEqual(["a", "b", "c"]);

      const move1 = store.handle.moveTo("c", 0);
      flush();
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);
      const move2 = store.handle.moveTo("b", 1);
      flush();
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "b", "a"]);

      await vi.waitFor(() => expect(getQueue).toHaveLength(2));
      expect(get).toHaveBeenCalledTimes(2);
      must(getQueue[1]).resolve({ config: { agentProfiles: daemonState } });
      await vi.waitFor(() => expect(patchQueue).toHaveLength(1));
      expect(daemonState.map((p) => p.id)).toEqual(["c", "a", "b"]);
      must(patchQueue[0]).resolve({ config: { agentProfiles: daemonState } });

      await vi.waitFor(() => expect(getQueue).toHaveLength(3));
      must(getQueue[2]).resolve({ config: { agentProfiles: daemonState } });
      await vi.waitFor(() => expect(patchQueue).toHaveLength(2));
      expect(daemonState.map((p) => p.id)).toEqual(["c", "b", "a"]);
      must(patchQueue[1]).resolve({ config: { agentProfiles: daemonState } });

      await Promise.all([move1, move2]);
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "b", "a"]);

      const fail1 = store.handle.moveTo("a", 0);
      flush();
      const fail2 = store.handle.moveTo("c", 2);
      flush();
      expect(store.handle.list().map((p) => p.id)).toEqual(["a", "b", "c"]);

      await vi.waitFor(() => expect(getQueue).toHaveLength(4));
      must(getQueue[3]).reject(new Error("read 1 failed"));
      await expect(fail1).rejects.toThrow("read 1 failed");

      await vi.waitFor(() => expect(getQueue).toHaveLength(5));
      must(getQueue[4]).reject(new Error("read 2 failed"));
      await expect(fail2).rejects.toThrow("read 2 failed");

      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "b", "a"]);
      expect(store.handle.error()).toBeNull();
    } finally {
      dispose();
    }
  });

  it("prevents stale refreshes and remote pushes from clobbering an in-flight optimistic reorder and rolls back to latest remote push", async () => {
    let dispose = () => {};
    let daemonState = [...INITIAL];
    const staleRefresh = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
    const movePatch = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
    let calls = 0;
    const configApi = {
      get: vi.fn(() => {
        calls++;
        if (calls === 1) return Promise.resolve({ config: { agentProfiles: daemonState } });
        if (calls === 2) return staleRefresh.promise;
        return Promise.resolve({ config: { agentProfiles: daemonState } });
      }),
      patch: vi.fn((body: { agentProfiles: typeof INITIAL }) => {
        daemonState = body.agentProfiles;
        return movePatch.promise;
      }),
    };
    const hostConfig = createHostConfigStore({
      config: configApi as unknown as RenApi["config"],
    });

    const store = createRoot((d) => {
      dispose = d;
      return createProfilesStore(() => hostConfig);
    });
    flush();

    try {
      await store.handle.refresh();
      expect(store.handle.list().map((p) => p.id)).toEqual(["a", "b", "c"]);

      const refreshPromise = store.handle.refresh();
      const movePromise = store.handle.moveTo("c", 0);
      flush();
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);

      staleRefresh.resolve({ config: { agentProfiles: INITIAL } });
      await refreshPromise;
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);

      const reordered = [must(INITIAL[2]), must(INITIAL[0]), must(INITIAL[1])];
      await vi.waitFor(() => expect(configApi.patch).toHaveBeenCalledTimes(1));
      movePatch.resolve({ config: { agentProfiles: reordered } });
      await movePromise;
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);

      const failPatch = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
      configApi.patch.mockImplementationOnce(() => failPatch.promise);
      const failingMove = store.handle.moveTo("a", 0);
      flush();
      expect(store.handle.list().map((p) => p.id)).toEqual(["a", "c", "b"]);

      await vi.waitFor(() => expect(configApi.patch).toHaveBeenCalledTimes(2));
      const remoteUpdated = [
        { id: "b", name: "Beta Remote", provider: "codex" },
        { id: "c", name: "Gamma", provider: "antigravity" },
        { id: "a", name: "Alpha", provider: "claude" },
      ];
      hostConfig.applyRemote({ agentProfiles: remoteUpdated } as unknown as DaemonConfig);
      flush();
      expect(store.handle.list().map((p) => p.id)).toEqual(["a", "c", "b"]);

      failPatch.reject(new Error("conflict"));
      await expect(failingMove).rejects.toThrow("conflict");
      expect(store.handle.list().map((p) => p.name)).toEqual(["Beta Remote", "Gamma", "Alpha"]);

      daemonState = [must(INITIAL[1]), must(INITIAL[2]), must(INITIAL[0])];
      await store.handle.refresh();
      expect(store.handle.list().map((p) => p.id)).toEqual(["b", "c", "a"]);
    } finally {
      dispose();
    }
  });

  it("keeps loaded false on canceled refresh and notifies reactive readers across repeated disconnects", async () => {
    let calls = 0;
    const pendingGet = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
    const configApi = {
      get: vi.fn(() => {
        calls++;
        if (calls === 2) return pendingGet.promise;
        return Promise.resolve({ config: { agentProfiles: [...INITIAL] } });
      }),
      patch: vi.fn(),
    };
    const hostConfig = createHostConfigStore({
      config: configApi as unknown as RenApi["config"],
    });

    const seen: boolean[] = [];
    let dispose = () => {};
    const store = createRoot((d) => {
      dispose = d;
      const created = createProfilesStore(() => hostConfig);
      const loadedMemo = createMemo(() => created.handle.loaded());
      createEffect(loadedMemo, (value) => {
        seen.push(value);
      });
      return created;
    });
    flush();

    try {
      await hostConfig.forceRefresh();
      expect(seen.at(-1)).toBe(true);

      store.markStale();
      flush();
      expect(seen.at(-1)).toBe(false);

      const canceled = store.handle.refresh();
      hostConfig.cancelPending();
      pendingGet.resolve({ config: { agentProfiles: [...INITIAL] } });
      await canceled;
      expect(seen.at(-1)).toBe(false);

      await hostConfig.forceRefresh();
      expect(seen.at(-1)).toBe(true);

      store.markStale();
      flush();
      expect(seen.at(-1)).toBe(false);
      expect(seen).toEqual([false, true, false, true, false]);
    } finally {
      dispose();
    }
  });
});
