import { createRenderEffect, createRoot } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyInstructions, type InstructionsFile } from "@ren/protocol/ren/instructions";
import type { RenDaemonClient } from "../daemon/daemon";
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
});

describe("createInstructionsStore", () => {
  it("batches file, error, and status snapshots across reload, error, and save", async () => {
    const fileA = populated();
    const fileB = emptyInstructions();
    const api: InstructionsApi = {
      load: vi
        .fn<InstructionsApi["load"]>()
        .mockRejectedValueOnce(new Error("offline"))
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
      createRenderEffect(() => {
        snapshots.push({
          status: created.status(),
          file: created.file(),
          error: created.error(),
        });
      });
      return created;
    });

    snapshots.length = 0;
    await store.reload();
    expect(snapshots).toEqual([
      { status: "loading", file: null, error: null },
      { status: "error", file: null, error: "offline" },
    ]);

    snapshots.length = 0;
    await store.reload();
    expect(snapshots).toEqual([
      { status: "loading", file: null, error: "offline" },
      { status: "ready", file: fileA, error: null },
    ]);

    snapshots.length = 0;
    await store.save({ scope: "harness", key: "claude", remove: true });
    expect(snapshots).toEqual([{ status: "ready", file: fileB, error: null }]);
  });

  it("batches threadPrompt and threadPromptError resets and updates", async () => {
    const api: InstructionsApi = {
      load: vi.fn(async () => emptyInstructions()),
      save: vi.fn(async () => emptyInstructions()),
      applied: vi.fn(async () => null),
    };
    const failingClient = {
      config: { get: vi.fn(async () => Promise.reject(new Error("boom"))) },
    } as unknown as RenDaemonClient;
    const okClient = {
      config: { get: vi.fn(async () => ({ config: { appendSystemPrompt: "Be concise." } })) },
    } as unknown as RenDaemonClient;

    const snapshots: Array<{ prompt: string | null; error: string | null }> = [];
    const store = createRoot((d) => {
      dispose = d;
      const created = createInstructionsStore({ api });
      createRenderEffect(() => {
        snapshots.push({
          prompt: created.threadPrompt(),
          error: created.threadPromptError(),
        });
      });
      return created;
    });

    await store.loadThreadPrompt(failingClient);
    expect(store.threadPromptError()).toContain("boom");

    snapshots.length = 0;
    await store.loadThreadPrompt(okClient);
    expect(snapshots).toEqual([
      { prompt: null, error: null },
      { prompt: "Be concise.", error: null },
    ]);

    await store.loadThreadPrompt(failingClient);
    snapshots.length = 0;
    store.setThreadPrompt("Manual update");
    expect(snapshots).toEqual([{ prompt: "Manual update", error: null }]);
  });
});
