import { createSignal, flush } from "solid-js";
import { expect, it, vi } from "vitest";
import { registerVisualCache } from "../../lib/visuals/visualCache";
import {
  areTimelineRowsWarm,
  PLUGIN_PRELOAD_TIMEOUT_MS,
  preloadTimelineRows,
  PrTimelineRow,
  SwarmRow,
  WorkflowRow,
  VisualFrame,
} from "./timelinePreload";

const row = (messageId: string) => ({
  type: "user_message" as const,
  key: messageId,
  text: "",
  messageId,
});

it("waits for the lazy rows present in the slice and isolates a failed chunk", async () => {
  const pending = Promise.withResolvers<never>();
  const swarm = vi.spyOn(SwarmRow, "preload").mockReturnValue(pending.promise);
  const workflow = vi.spyOn(WorkflowRow, "preload").mockRejectedValue(new Error("chunk failed"));
  const pr = vi.spyOn(PrTimelineRow, "preload");
  const visual = vi.spyOn(VisualFrame, "preload");
  try {
    await preloadTimelineRows([row("plain")], "local", null);
    expect(swarm).not.toHaveBeenCalled();
    expect(workflow).not.toHaveBeenCalled();
    const reveal = vi.fn();
    const loading = preloadTimelineRows(
      [row("swarm:a:terminal"), row("workflow:r:terminal"), row("swarm:b:terminal")],
      "local",
      null,
    ).then(reveal);
    expect(pr).not.toHaveBeenCalled();
    expect(swarm).toHaveBeenCalledOnce();
    expect(workflow).toHaveBeenCalledOnce();
    await preloadTimelineRows([row("pr-watch:pw_a:1")], "local", null);
    expect(pr).toHaveBeenCalledOnce();
    expect(visual).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
    pending.reject(new Error("chunk failed"));
    await loading;
    expect(reveal).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
  }
});

it("tracks lazy chunk and visual cache warmth synchronously", async () => {
  const plain = { type: "user_message" as const, key: "u1", text: "hi" };
  const visual = {
    type: "assistant_message" as const,
    key: "a1",
    text: '[Chart](file:///v/chart.html "visual")',
  };
  let cached = false;
  registerVisualCache({
    trim: () => {},
    peek: () => (cached ? { kind: "hit" } : { kind: "miss" }),
  });
  expect(areTimelineRowsWarm([plain], "local")).toBe(true);
  expect(areTimelineRowsWarm([visual], "local")).toBe(false);
  await VisualFrame.preload();
  expect(areTimelineRowsWarm([visual], "local")).toBe(false);
  cached = true;
  expect(areTimelineRowsWarm([visual], "local")).toBe(true);
  cached = false;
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
  vi.spyOn(SwarmRow, "preload").mockResolvedValue(undefined as never);
  vi.spyOn(WorkflowRow, "preload").mockResolvedValue(undefined as never);
  vi.spyOn(PrTimelineRow, "preload").mockResolvedValue(undefined as never);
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
