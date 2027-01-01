import { expect, it, vi } from "vitest";
import { registerVisualCache } from "../../lib/visuals/visualCache";
import {
  areTimelineRowsWarm,
  preloadTimelineRows,
  PrTimelineRow,
  SwarmRow,
  WorkflowRow,
  VisualFrame,
} from "./timelinePreload";

it("waits for the lazy rows present in the slice and isolates a failed chunk", async () => {
  const pending = Promise.withResolvers<never>();
  const swarm = vi.spyOn(SwarmRow, "preload").mockReturnValue(pending.promise);
  const workflow = vi.spyOn(WorkflowRow, "preload").mockRejectedValue(new Error("chunk failed"));
  const pr = vi.spyOn(PrTimelineRow, "preload");
  const visual = vi.spyOn(VisualFrame, "preload");
  const row = (messageId: string) => ({
    type: "user_message" as const,
    key: messageId,
    text: "",
    messageId,
  });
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
