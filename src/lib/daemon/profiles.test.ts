import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { RenApi } from "@ren/client";
import { createProfilesStore } from "./profiles";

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
    const api = { config: { get, patch } } as unknown as RenApi;

    const store = createRoot((d) => {
      dispose = d;
      return createProfilesStore(() => ({ api }));
    });

    try {
      const boot = store.capture(api);
      getDeferred.resolve({ config: { agentProfiles: current } });
      (await boot)();
      expect(store.handle.list().map((p) => p.id)).toEqual(["a", "b", "c"]);

      const noOp = await store.handle.moveTo("b", 1);
      expect(noOp.map((p) => p.id)).toEqual(["a", "b", "c"]);
      expect(patch).toHaveBeenCalledTimes(0);

      getDeferred = deferred();
      patchDeferred = deferred();
      const movePromise = store.handle.moveTo("c", 0);
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);

      getDeferred.resolve({ config: { agentProfiles: INITIAL } });
      await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
      expect(patch.mock.calls[0][0].agentProfiles.map((p: { id: string }) => p.id)).toEqual([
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

  it("prevents stale refreshes from overwriting an in-flight optimistic reorder", async () => {
    let dispose = () => {};
    const staleRefresh = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
    const moveGet = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
    const movePatch = deferred<{ config: { agentProfiles: typeof INITIAL } }>();
    let calls = 0;
    const api = {
      config: {
        get: vi.fn(() => (++calls === 1 ? staleRefresh.promise : moveGet.promise)),
        patch: vi.fn(() => movePatch.promise),
      },
    } as unknown as RenApi;

    const store = createRoot((d) => {
      dispose = d;
      return createProfilesStore(() => ({ api }));
    });

    try {
      const seed = store.capture({
        config: { get: async () => ({ config: { agentProfiles: INITIAL } }) },
      } as unknown as RenApi);
      (await seed)();

      const refreshPromise = store.handle.refresh();
      const movePromise = store.handle.moveTo("c", 0);
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);

      staleRefresh.resolve({ config: { agentProfiles: INITIAL } });
      await refreshPromise;
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);

      const reordered = [INITIAL[2], INITIAL[0], INITIAL[1]];
      moveGet.resolve({ config: { agentProfiles: INITIAL } });
      movePatch.resolve({ config: { agentProfiles: reordered } });
      await movePromise;
      expect(store.handle.list().map((p) => p.id)).toEqual(["c", "a", "b"]);
    } finally {
      dispose();
    }
  });
});
