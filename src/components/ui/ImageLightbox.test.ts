import { describe, expect, it, vi } from "vitest";
import { createDecodeGate } from "../../lib/media/lightboxFlip";
import {
  gestureOnDrag,
  gestureOnPointerDown,
  lightboxWheel,
  swipeProgress,
  type Gesture,
} from "../../lib/media/lightboxGeometry";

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

describe("ImageLightbox before the photo is revealed", () => {
  it("ignores a pinch and a Ctrl-wheel while the decode is pending, then zooms once the flight starts", async () => {
    const lightbox = pendingReveal();
    await Promise.resolve();
    expect(lightbox.revealed()).toBe(false);
    expect(gestureOnPointerDown(1, "none", lightbox.revealed())).toBe("pending");
    expect(gestureOnPointerDown(2, "pending", lightbox.revealed())).toBe("ignore");
    expect(lightboxWheel(CTRL_WHEEL, false, lightbox.revealed())).toEqual({ kind: "none" });

    lightbox.nextFrame();
    expect(lightbox.reveal).toHaveBeenCalledTimes(1);
    expect(lightbox.revealed()).toBe(true);
    expect(gestureOnPointerDown(2, "pending", lightbox.revealed())).toBe("pinch");
    expect(lightboxWheel(CTRL_WHEEL, false, lightbox.revealed()).kind).toBe("pinch");
  });

  it("keeps a vertical drag a plain press while the decode is pending, so the backdrop never flashes", async () => {
    const lightbox = pendingReveal();
    await Promise.resolve();
    let gesture: Gesture = gestureOnPointerDown(1, "none", lightbox.revealed());
    for (let dy = 4; dy <= 400; dy += 4) {
      gesture = gestureOnDrag(gesture, { dx: 0, dy, zoomed: false, revealed: lightbox.revealed() });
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

    lightbox.nextFrame();
    expect(lightbox.revealed()).toBe(true);
    const pressedBeforeReveal = false;
    expect(
      gestureOnDrag(gesture, { dx: 0, dy: 600, zoomed: false, revealed: pressedBeforeReveal }),
    ).toBe("pending");
  });
});
