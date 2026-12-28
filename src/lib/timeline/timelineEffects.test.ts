import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubFrames } from "../../test/domStubs";
import { toTimelineItem } from "./timeline";
import { createTimelineBlockStart } from "./timelineEffects";
import { groupTimelineBlocks } from "./turns";

afterEach(() => vi.unstubAllGlobals());

function deferredTimeline() {
  const frames = stubFrames();
  const blocks = groupTimelineBlocks(
    Array.from({ length: 40 }, (_, i) =>
      toTimelineItem({ type: "user_message", text: String(i) }, String(i)),
    ),
  );
  const scroll = Object.assign(new EventTarget(), { clientHeight: 100, scrollHeight: 149 });
  const [deferBackgroundPrepend, defer] = createSignal(true);
  const [searchOpen, setSearchOpen] = createSignal(false);
  const [loadingOlder, setLoadingOlder] = createSignal(false);
  let pinned = true;
  const stick = vi.fn(() => {
    scroll.scrollHeight = 150;
  });
  const holdOffset = vi.fn((update: () => void) => update());
  const read = () => {
    pinned = false;
    scroll.dispatchEvent(new Event("scroll"));
  };
  return createRoot((dispose) => {
    const start = createTimelineBlockStart({
      blocks: () => blocks,
      renderedThreadId: () => "a",
      threadId: () => "a",
      searchOpen,
      loadingOlder,
      deferBackgroundPrepend,
      scrollEl: () => scroll as HTMLElement,
      view: { isStuck: () => pinned, stick, holdOffset },
    });
    return {
      start,
      frames,
      defer,
      search: () => setSearchOpen(true),
      load: () => setLoadingOlder(true),
      read,
      stick,
      holdOffset,
      dispose,
    };
  });
}

describe("deferred timeline prepends", () => {
  it("fills overscan immediately and resumes only the background batches on settle", async () => {
    const { start, frames, defer, stick, dispose } = deferredTimeline();
    expect(start()).toBe(31);
    await Promise.resolve();
    expect(start()).toBe(22);
    expect(stick).toHaveBeenCalledOnce();
    expect(frames.pending()).toBe(0);

    defer(false);
    expect(frames.pending()).toBe(1);
    frames.flush();
    expect(start()).toBe(18);
    defer(true);
    expect(frames.pending()).toBe(0);
    defer(false);
    frames.flush();
    expect(start()).toBe(14);
    dispose();
    expect(frames.pending()).toBe(0);
  });

  it.each(["read", "search", "load"] as const)("flushes during a pause on %s", async (action) => {
    const timeline = deferredTimeline();
    await Promise.resolve();
    expect(timeline.start()).toBeGreaterThan(0);
    timeline[action]();
    await Promise.resolve();
    expect(timeline.start()).toBe(0);
    expect(timeline.holdOffset).toHaveBeenCalledTimes(action === "read" ? 1 : 0);
    timeline.defer(false);
    expect(timeline.frames.pending()).toBe(0);
    timeline.dispose();
  });
});
