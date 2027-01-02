import { createRenderEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyInstructions, type InstructionsFile } from "@ren/protocol/ren/instructions";
import type { RenDaemonClient } from "../daemon/daemon";
import {
  getHostConfigStore,
  setPrimaryHostConfigStore,
  type HostConfigStore,
} from "../daemon/hostConfigStore";
import { fakePluginClient } from "../../test/fakePluginClient";
import type { InstructionsApi } from "./instructionsApi";
import { createInstructionsStore } from "./instructionsStore";

const stamp = "2026-12-24T10:00:00.000Z";
const populated = (): InstructionsFile => ({
  harnesses: { claude: { text: "Keep replies brief.", updatedAt: stamp } },
  families: {},
  models: {},
});

let dispose = () => {};
afterEach(() => {
  dispose();
  dispose = () => {};
  setPrimaryHostConfigStore(null);
  flush();
});

describe("createInstructionsStore", () => {
  it("batches file, error, and status snapshots across reload, error, and save", async () => {
    const fileA = populated();
    const fileB = emptyInstructions();
    const api: InstructionsApi = {
      load: vi
        .fn<InstructionsApi["load"]>()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(fileA)
        .mockResolvedValueOnce(fileA),
      save: vi.fn<InstructionsApi["save"]>().mockResolvedValueOnce(fileB),
      applied: vi.fn<InstructionsApi["applied"]>().mockResolvedValue(null),
    };

    const snapshots: Array<{
      status: string;
      file: InstructionsFile | null;
      error: string | null;
    }> = [];
    const store = createRoot((d) => {
      dispose = d;
      const created = createInstructionsStore({ api });
      createRenderEffect(
        () => ({
          status: created.status(),
          file: created.file(),
          error: created.error(),
        }),
        (snapshot) => {
          snapshots.push(snapshot);
        },
      );
      return created;
    });
    flush();

    snapshots.length = 0;
    await store.forceRefresh();
    flush();
    expect(snapshots).toEqual([
      { status: "loading", file: null, error: null },
      { status: "error", file: null, error: "offline" },
    ]);

    snapshots.length = 0;
    await store.forceRefresh();
    flush();
    expect(snapshots).toEqual([
      { status: "loading", file: null, error: "offline" },
      { status: "ready", file: fileA, error: null },
    ]);

    expect(store.isLive()).toBe(false);
    await store.ensureLoaded();
    expect(api.load).toHaveBeenCalledTimes(3);

    snapshots.length = 0;
    await store.save({ scope: "harness", key: "claude", remove: true });
    flush();
    expect(snapshots).toEqual([{ status: "ready", file: fileB, error: null }]);
  });

  it("derives threadPrompt and threadPromptError from its HostConfigStore across refresh, error, patch, and host switch", async () => {
    const api: InstructionsApi = {
      load: vi.fn(async () => emptyInstructions()),
      save: vi.fn(async () => emptyInstructions()),
      applied: vi.fn(async () => null),
    };
    const failingClient = {
      config: {
        get: vi.fn(async () => Promise.reject(new Error("boom"))),
        patch: vi.fn(async (next: { appendSystemPrompt: string }) => ({
          config: { appendSystemPrompt: next.appendSystemPrompt },
        })),
      },
    } as unknown as RenDaemonClient;
    const okClient = {
      config: {
        get: vi.fn(async () => ({ config: { appendSystemPrompt: "Be concise." } })),
        patch: vi.fn(async (next: { appendSystemPrompt: string }) => ({
          config: { appendSystemPrompt: next.appendSystemPrompt },
        })),
      },
    } as unknown as RenDaemonClient;

    const failingStore = getHostConfigStore(failingClient);
    const okStore = getHostConfigStore(okClient);
    const [activeConfig, setActiveConfig] = createSignal<HostConfigStore | null>(failingStore);
    const snapshots: Array<{ prompt: string | null; error: string | null }> = [];
    const store = createRoot((d) => {
      dispose = d;
      const created = createInstructionsStore({ api, hostConfig: activeConfig });
      createRenderEffect(
        () => ({
          prompt: created.threadPrompt(),
          error: created.threadPromptError(),
        }),
        (snapshot) => {
          snapshots.push(snapshot);
        },
      );
      return created;
    });
    flush();

    await failingStore.forceRefresh().catch(() => {});
    flush();
    expect(store.threadPromptError()).toContain("boom");

    snapshots.length = 0;
    setActiveConfig(okStore);
    flush();
    await okStore.forceRefresh();
    flush();
    expect(snapshots).toEqual([
      { prompt: null, error: null },
      { prompt: "Be concise.", error: null },
    ]);

    setActiveConfig(failingStore);
    flush();
    snapshots.length = 0;
    await failingStore.patch({ appendSystemPrompt: "Manual update" });
    flush();
    expect(snapshots).toEqual([{ prompt: "Manual update", error: null }]);
  });

  it("consumes live instruction pushes from another client, skips RPC while live, and revalidates after disconnect", async () => {
    const initial = populated();
    const fromOtherDevice: InstructionsFile = {
      harnesses: { claude: { text: "Updated on iPad.", updatedAt: "2026-12-24T11:00:00.000Z" } },
      families: {},
      models: {},
    };
    const afterDisconnect: InstructionsFile = {
      harnesses: {
        claude: { text: "Fetched on fallback.", updatedAt: "2026-12-24T12:00:00.000Z" },
      },
      families: {},
      models: {},
    };
    const load = vi.fn<InstructionsApi["load"]>(async () => afterDisconnect);
    const plugin = fakePluginClient();
    const store = createRoot((d) => {
      dispose = d;
      return createInstructionsStore({
        api: {
          load,
          save: vi.fn(async () => emptyInstructions()),
          applied: vi.fn(async () => null),
        },
        client: () => plugin.client,
      });
    });
    flush();

    plugin.push(initial);
    flush();
    expect(store.isLive()).toBe(true);
    expect(store.file()).toEqual(initial);

    await store.ensureLoaded();
    expect(load).not.toHaveBeenCalled();

    plugin.push(fromOtherDevice);
    flush();
    expect(store.file()).toEqual(fromOtherDevice);

    await store.ensureLoaded();
    expect(load).not.toHaveBeenCalled();

    plugin.setStatus("reconnecting");
    flush();
    expect(store.isLive()).toBe(false);

    await store.ensureLoaded();
    expect(load).toHaveBeenCalledTimes(1);
    expect(store.file()).toEqual(afterDisconnect);
  });
});
