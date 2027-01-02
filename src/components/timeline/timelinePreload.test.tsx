import { createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";
import { visualDocs } from "../../lib/visuals/visualStore";
import {
  areTimelineRowsWarm,
  PLUGIN_PRELOAD_TIMEOUT_MS,
  preloadTimelineRows,
  registerTimelineChunkPreloader,
} from "../../lib/shell/timelinePreload";

const row = (messageId: string) => ({
  type: "user_message" as const,
  key: messageId,
  text: "",
  messageId,
});

it("tracks visual cache warmth synchronously", ({ onTestFinished }) => {
  const plain = { type: "user_message" as const, key: "u1", text: "hi" };
  const visual = {
    type: "assistant_message" as const,
    key: "a1",
    text: '[Chart](file:///v/chart.html "visual")',
  };
  const peek = vi.spyOn(visualDocs, "peek");
  onTestFinished(() => {
    peek.mockRestore();
  });
  expect(areTimelineRowsWarm([plain], "local")).toBe(true);
  expect(areTimelineRowsWarm([visual], "local")).toBe(false);
  peek.mockReturnValueOnce({ kind: "failed", doc: null });
  expect(areTimelineRowsWarm([visual], "local")).toBe(true);
  expect(areTimelineRowsWarm([visual], "local")).toBe(false);
});

it("requires a snapshot for each referenced plugin on the cached thread's host", async () => {
  const items = [row("swarm:a:terminal"), row("workflow:r:terminal"), row("pr-watch:pw_a:1")];
  await preloadTimelineRows(items, "peer:thread", null);
  expect(areTimelineRowsWarm(items, "peer:thread")).toBe(true);
  for (const name of ["swarmPending", "workflowPending", "prWatchPending"] as const) {
    const plugins = { [name]: (hostId: string | null) => hostId === "peer" };
    expect(areTimelineRowsWarm(items, "peer:thread", plugins)).toBe(false);
    expect(areTimelineRowsWarm(items, "other:thread", plugins)).toBe(true);
    expect(areTimelineRowsWarm([row("plain")], "peer:thread", plugins)).toBe(true);
  }
});

it("awaits pending initial plugin snapshots for referenced rows and bounds stalled plugins", async () => {
  vi.useFakeTimers();
  try {
    const [swarmPending, setSwarmPending] = createSignal(true);
    const [workflowPending, setWorkflowPending] = createSignal(true);
    const [prPending, setPrPending] = createSignal(true);
    const seenHosts: Array<string | null> = [];
    let resolved = false;
    const loading = preloadTimelineRows(
      [row("swarm:a:terminal"), row("workflow:r:terminal"), row("pr-watch:pw_a:1")],
      "peer-1:thread-7",
      null,
      {
        swarmPending: (hostId) => {
          seenHosts.push(hostId);
          return swarmPending();
        },
        workflowPending: () => workflowPending(),
        prWatchPending: () => prPending(),
      },
    ).then(() => {
      resolved = true;
    });

    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(seenHosts).toContain("peer-1");

    setSwarmPending(false);
    setWorkflowPending(false);
    flush();
    await Promise.resolve();
    expect(resolved).toBe(false);

    setPrPending(false);
    flush();
    await loading;
    expect(resolved).toBe(true);

    let timedOut = false;
    const stalled = preloadTimelineRows([row("workflow:stalled:terminal")], "local", null, {
      workflowPending: () => true,
    }).then(() => {
      timedOut = true;
    });
    await vi.advanceTimersByTimeAsync(PLUGIN_PRELOAD_TIMEOUT_MS - 1);
    expect(timedOut).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stalled;
    expect(timedOut).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("preloads registered lazy timeline row chunks only for matching items", async ({
  onTestFinished,
}) => {
  const swarmLoad = vi.fn(async () => {});
  const workflowLoad = vi.fn(async () => {});
  const prLoad = vi.fn(async () => {});
  const diffLoad = vi.fn(async () => {});
  const restore = [
    registerTimelineChunkPreloader("swarm", swarmLoad),
    registerTimelineChunkPreloader("workflow", workflowLoad),
    registerTimelineChunkPreloader("prWatch", prLoad),
    registerTimelineChunkPreloader("turnDiff", diffLoad),
  ];
  onTestFinished(() => {
    for (const undo of restore) undo();
  });

  const plain = [row("plain")];
  expect(areTimelineRowsWarm(plain, "local")).toBe(true);
  await preloadTimelineRows(plain, "local", null);
  expect(swarmLoad).not.toHaveBeenCalled();
  expect(workflowLoad).not.toHaveBeenCalled();
  expect(prLoad).not.toHaveBeenCalled();
  expect(diffLoad).not.toHaveBeenCalled();

  const editItem = {
    type: "tool_call" as const,
    key: "tool-1",
    callId: "tool-1",
    name: "Edit",
    detail: { type: "edit" as const, filePath: "/repo/a.ts", oldString: "a", newString: "b" },
    status: "completed" as const,
  };
  const specialized = [
    row("swarm:a:terminal"),
    row("workflow:r:terminal"),
    row("pr-watch:pw_a:1"),
    editItem,
  ];
  expect(areTimelineRowsWarm(specialized, "local")).toBe(false);
  await preloadTimelineRows(specialized, "local", null);
  expect(swarmLoad).toHaveBeenCalledTimes(1);
  expect(workflowLoad).toHaveBeenCalledTimes(1);
  expect(prLoad).toHaveBeenCalledTimes(1);
  expect(diffLoad).toHaveBeenCalledTimes(1);
  expect(areTimelineRowsWarm(specialized, "local")).toBe(true);
});
