import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@ren/plugin/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonBackgroundWorkInput } from "../../agent/background-work/index.js";
import type * as GhModule from "./gh.js";
import { saveState } from "./store.js";
import type { Watch } from "./types.js";

vi.mock("./gh.js", async (load) => ({
  ...(await load<typeof GhModule>()),
  defaultRunner: () => new Promise<string>(() => {}),
}));

const { createPrWatch } = await import("./contribute.js");

const PR_URL = "https://github.com/acme/app/pull/7";

function restoredWatch(): Watch {
  return {
    id: "watch-1",
    agentId: "thread-1",
    prs: [PR_URL],
    wakeOn: ["check_failed"],
    workflow: null,
    ignore: [],
    startedAt: "2026-12-20T10:00:00.000Z",
    status: "active",
    endReason: null,
    endedAt: null,
    endDetail: null,
    seq: 0,
    cursors: {},
    statuses: {},
    pending: null,
    wakes: [],
  };
}

function fakeServer(): PluginServerContext {
  return {
    addHook: () => () => undefined,
    handle: () => () => undefined,
  } as unknown as PluginServerContext;
}

describe("pull request watch restore", () => {
  let dir = "";

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "ren-pr-watch-restore-"));
    await saveState(path.join(dir, "pr-watch.json"), { version: 1, watches: [restoredWatch()] });
    vi.stubEnv("REN_STATE_DIR", dir);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("registers restored watches as background work by the time restore resolves", async () => {
    const work: DaemonBackgroundWorkInput[] = [];
    const prWatch = createPrWatch({
      threadCwd: () => "/repo",
      isThreadActive: async () => true,
      onThreadDeleted: () => () => undefined,
      setBackgroundWork: (input) => work.push(input),
      removeBackgroundWork: () => undefined,
    });
    const dispose = prWatch.contribute(fakeServer()) as () => Promise<void>;

    await prWatch.restored();

    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(work).toEqual([
      expect.objectContaining({
        agentId: "thread-1",
        namespace: "change-request-watch",
        countsAsRunning: true,
      }),
    ]);
    await dispose();
  });
});
