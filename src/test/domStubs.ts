import { flush } from "solid-js";
import { vi } from "vitest";

export function stubMatchMedia(matches: (query: string) => boolean = () => false): void {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: matches(media),
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
}

export function stubFrames() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.stubGlobal(
    "requestAnimationFrame",
    (run: FrameRequestCallback) => (frames.set(++nextId, run), nextId),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => void frames.delete(id));
  return {
    pending: () => frames.size,
    flush() {
      const batch = [...frames.values()];
      frames.clear();
      for (const run of batch) run(performance.now());
      flush();
    },
  };
}
