import { describe, expect, test } from "vitest";

import { WorkspaceArchiveOperations } from "./workspace-archive-operations.js";
import type { ArchiveResult } from "./workspace-archive-service.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function archived(agentIds: string[]): ArchiveResult {
  return {
    status: "archived",
    archivedAt: "2026-01-01T00:00:00.000Z",
    archivedAgentIds: agentIds,
    archivedWorkspaceIds: ["ws"],
    removedDirectory: false,
  };
}

/** An archive that parks until released. */
function parkedArchive(agentIds: string[]) {
  const release = deferred();
  const started = deferred();
  return {
    release: () => release.resolve(),
    started: started.promise,
    run: async () => {
      started.resolve();
      await release.promise;
      return archived(agentIds);
    },
  };
}

describe("WorkspaceArchiveOperations", () => {

  test("a second archive while one runs joins it instead of archiving twice", async () => {
    const operations = new WorkspaceArchiveOperations();
    const archive = parkedArchive(["agent-a"]);
    let runs = 0;
    const run = () => {
      runs += 1;
      return archive.run();
    };

    const first = operations.archive("ws", run);
    const second = operations.archive("ws", run);
    archive.release();

    await expect(Promise.all([first, second])).resolves.toEqual([
      { kind: "archived", result: archived(["agent-a"]) },
      { kind: "archived", result: archived(["agent-a"]) },
    ]);
    expect(runs).toBe(1);
  });

  test.each([false, true])(
    "an in-flight archive with force=%s only accepts matching requests",
    async (force) => {
      const operations = new WorkspaceArchiveOperations();
      const archive = parkedArchive(["agent-a"]);
      const first = operations.archive("ws", archive.run, force);
      await archive.started;

      try {
        await expect(operations.archive("ws", archive.run, !force)).rejects.toThrow(
          "An archive with different force settings is already running.",
        );
      } finally {
        archive.release();
        await first;
      }
    },
  );

  test("a failed restore frees the lane for retry", async () => {
    const operations = new WorkspaceArchiveOperations();
    await operations.archive("ws", async () => archived(["agent-a"]));

    await expect(
      operations.restore("ws", async () => {
        throw new Error("worktree recreation failed");
      }),
    ).rejects.toThrow("worktree recreation failed");

    let restored = false;
    await operations.restore("ws", async () => {
      restored = true;
    });
    expect(restored).toBe(true);
  });

  test("workspaces have independent lanes", async () => {
    const operations = new WorkspaceArchiveOperations();
    const archive = parkedArchive(["agent-a"]);

    const parked = operations.archive("ws-a", archive.run);
    await archive.started;
    await expect(operations.archive("ws-b", async () => archived(["agent-b"]))).resolves.toEqual({
      kind: "archived",
      result: archived(["agent-b"]),
    });
    await operations.restore("ws-b", async () => {});

    archive.release();
    await expect(parked).resolves.toMatchObject({ kind: "archived" });
  });

  test("a failed archive frees the lane for the next request", async () => {
    const operations = new WorkspaceArchiveOperations();
    await expect(
      operations.archive("ws", async () => {
        throw new Error("registry unavailable");
      }),
    ).rejects.toThrow("registry unavailable");

    await expect(operations.archive("ws", async () => archived([]))).resolves.toMatchObject({
      kind: "archived",
    });
  });

  test("concurrent restores join the in-flight restore and share its outcome", async () => {
    const operations = new WorkspaceArchiveOperations();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;

    const first = operations.restore("ws", async () => {
      calls += 1;
      await gate;
      throw new Error("restore setup failed");
    });
    const second = operations.restore("ws", async () => {
      calls += 1;
    });

    release();
    await expect(first).rejects.toThrow("restore setup failed");
    await expect(second).rejects.toThrow("restore setup failed");
    expect(calls).toBe(1);

    await operations.restore("ws", async () => {
      calls += 1;
    });
    expect(calls).toBe(2);
  });

  test("restore queued behind a running archive waits for it", async () => {
    const operations = new WorkspaceArchiveOperations();
    const archive = parkedArchive(["agent-a"]);
    const order: string[] = [];

    const archiveDone = operations.archive("ws", async () => {
      const result = await archive.run();
      order.push("archived");
      return result;
    });
    await archive.started;

    const restoreDone = operations.restore("ws", async () => {
      order.push("restored");
    });

    archive.release();
    await expect(archiveDone).resolves.toMatchObject({ kind: "archived" });
    await restoreDone;
    expect(order).toEqual(["archived", "restored"]);
  });

  test("withCheckout serializes operations on the same checkout path while allowing independent checkouts in parallel", async () => {
    const operations = new WorkspaceArchiveOperations();
    const firstGate = deferred();
    const firstStarted = deferred();
    const order: string[] = [];

    const first = operations.withCheckout("/tmp/ren-checkout-a", async () => {
      order.push("a1-start");
      firstStarted.resolve();
      await firstGate.promise;
      order.push("a1-end");
      return "first";
    });
    await firstStarted.promise;

    const second = operations.withCheckout("/tmp/ren-checkout-a/", async () => {
      order.push("a2");
      return "second";
    });
    const other = operations.withCheckout("/tmp/ren-checkout-b", async () => {
      order.push("b");
      return "other";
    });

    await expect(other).resolves.toBe("other");
    expect(order).toEqual(["a1-start", "b"]);

    firstGate.resolve();
    await expect(first).resolves.toBe("first");
    await expect(second).resolves.toBe("second");
    expect(order).toEqual(["a1-start", "b", "a1-end", "a2"]);
  });

  test("withBacking serializes overlapping ancestor and descendant paths without blocking siblings", async () => {
    const operations = new WorkspaceArchiveOperations();
    const childGate = deferred();
    const childStarted = deferred();
    const order: string[] = [];

    const child = operations.withBacking("/tmp/workspaces/wks_1/app", async () => {
      order.push("child-start");
      childStarted.resolve();
      await childGate.promise;
      order.push("child-end");
    });
    await childStarted.promise;

    const parent = operations.withBacking("/tmp/workspaces/wks_1", async () => {
      order.push("parent");
    });
    const siblingPrefix = operations.withBacking("/tmp/workspaces/wks_10", async () => {
      order.push("sibling-prefix");
    });

    await siblingPrefix;
    expect(order).toEqual(["child-start", "sibling-prefix"]);

    childGate.resolve();
    await Promise.all([child, parent]);
    expect(order).toEqual(["child-start", "sibling-prefix", "child-end", "parent"]);
  });

  test("waitForPendingRecovery waits for an active restore and reports queued recovery without blocking on an in-flight archive", async () => {
    const operations = new WorkspaceArchiveOperations();
    expect(await operations.waitForPendingRecovery("ws")).toBe("none");

    const restoreGate = deferred();
    const restoring = operations.restore("ws", async () => {
      await restoreGate.promise;
    });

    let waitedResult: string | null = null;
    const waiting = operations.waitForPendingRecovery("ws").then((waited) => {
      waitedResult = waited;
      return waited;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(waitedResult).toBeNull();

    restoreGate.resolve();
    await restoring;
    expect(await waiting).toBe("settled");
    expect(await operations.waitForPendingRecovery("ws")).toBe("none");

    // When a restore is queued behind an in-flight archive, waitForPendingRecovery returns "queued"
    // immediately instead of deadlocking on the prior archive.
    const archiveGate = deferred();
    const runningArchive = operations.archive("ws", async () => {
      await archiveGate.promise;
      return archived([]);
    });
    const queuedRestore = operations.restore("ws", async () => undefined);

    expect(await operations.waitForPendingRecovery("ws")).toBe("queued");

    archiveGate.resolve();
    await Promise.all([runningArchive, queuedRestore]);
    expect(await operations.waitForPendingRecovery("ws")).toBe("none");
  });
});
