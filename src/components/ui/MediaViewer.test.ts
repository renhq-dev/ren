import { describe, expect, it, vi } from "vitest";
import { createDecodeGate } from "../../lib/media/mediaViewerFlip";
import {
  gestureOnDrag,
  gestureOnPointerDown,
  mediaViewerWheel,
  swipeProgress,
  type Gesture,
} from "../../lib/media/mediaViewerGeometry";

const CTRL_WHEEL = { ctrlKey: true, metaKey: false, deltaX: 0, deltaY: -40, deltaMode: 0 };

function pendingReveal() {
  const frames: Array<() => void> = [];
  const gate = createDecodeGate(
    80,
    { set: () => 1, clear: () => undefined },
    { request: (fn) => frames.push(fn), cancel: () => frames.splice(0) },
  );
  const reveal = vi.fn();
  gate.run({ decode: () => Promise.resolve() }, reveal);
  return {
    gate,
    reveal,
    revealed: () => !gate.pending(),
    nextFrame: () => frames.splice(0).forEach((fn) => fn()),
  };
}

describe("MediaViewer before the photo is revealed", () => {
  it("ignores a pinch and a Ctrl-wheel while the decode is pending, then zooms once the flight starts", async () => {
    const mediaViewer = pendingReveal();
    await Promise.resolve();
    expect(mediaViewer.revealed()).toBe(false);
    expect(gestureOnPointerDown(1, "none", mediaViewer.revealed())).toBe("pending");
    expect(gestureOnPointerDown(2, "pending", mediaViewer.revealed())).toBe("ignore");
    expect(mediaViewerWheel(CTRL_WHEEL, false, mediaViewer.revealed())).toEqual({ kind: "none" });

    mediaViewer.nextFrame();
    expect(mediaViewer.reveal).toHaveBeenCalledTimes(1);
    expect(mediaViewer.revealed()).toBe(true);
    expect(gestureOnPointerDown(2, "pending", mediaViewer.revealed())).toBe("pinch");
    expect(mediaViewerWheel(CTRL_WHEEL, false, mediaViewer.revealed()).kind).toBe("pinch");
  });

  it("keeps a vertical drag a plain press while the decode is pending, so the backdrop never flashes", async () => {
    const mediaViewer = pendingReveal();
    await Promise.resolve();
    let gesture: Gesture = gestureOnPointerDown(1, "none", mediaViewer.revealed());
    for (let dy = 4; dy <= 400; dy += 4) {
      gesture = gestureOnDrag(gesture, {
        dx: 0,
        dy,
        zoomed: false,
        revealed: mediaViewer.revealed(),
      });
      expect(gesture).toBe("pending");
    }

    let unguarded: Gesture = "pending";
    let dy = 0;
    while (unguarded === "pending") {
      dy += 4;
      unguarded = gestureOnDrag(unguarded, { dx: 0, dy, zoomed: false, revealed: true });
    }
    expect(unguarded).toBe("swipe");
    expect(1 - swipeProgress(dy, 900)).toBeGreaterThan(0.9);

    mediaViewer.nextFrame();
    expect(mediaViewer.revealed()).toBe(true);
    const pressedBeforeReveal = false;
    expect(
      gestureOnDrag(gesture, { dx: 0, dy: 600, zoomed: false, revealed: pressedBeforeReveal }),
    ).toBe("pending");
  });
});
