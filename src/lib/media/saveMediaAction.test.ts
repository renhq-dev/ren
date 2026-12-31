import { flush as flushSync, createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS } from "../pending";
import { createSaveMediaAction, SAVED_DONE_MS } from "./saveMediaAction";

const saveMedia = vi.hoisted(() => vi.fn());
vi.mock("./saveMedia", () => ({ saveMedia }));

let dispose = () => {};

function mount(src: string | null = "/local-image?path=%2Fa.png") {
  return createRoot((d) => {
    dispose = d;
    return createSaveMediaAction(() => src, "image");
  });
}

function mountSwitchable(initial: string) {
  let current = initial;
  const save = createRoot((d) => {
    dispose = d;
    return createSaveMediaAction(() => current, "image");
  });
  return { save, show: (src: string) => (current = src) };
}

beforeEach(() => {
  vi.useFakeTimers();
  saveMedia.mockReset();
});

afterEach(() => {
  dispose();
  vi.useRealTimers();
});

describe("createSaveMediaAction", () => {
  it("shows done briefly only after a real save", async () => {
    saveMedia.mockResolvedValue({ saved: true });
    const save = mount();
    await save.start();
    expect(saveMedia).toHaveBeenCalledWith("/local-image?path=%2Fa.png", "image", undefined);
    expect([save.busy(), save.done(), save.failed()]).toEqual([false, true, false]);
    vi.advanceTimersByTime(SAVED_DONE_MS - 1);
    flushSync();
    expect(save.done()).toBe(true);
    vi.advanceTimersByTime(1);
    flushSync();
    expect(save.done()).toBe(false);
  });

  it("returns to rest quietly when the save is canceled", async () => {
    saveMedia.mockResolvedValue({ saved: false });
    const save = mount();
    await save.start();
    expect([save.busy(), save.done(), save.failed()]).toEqual([false, false, false]);
  });

  it("flags a failure and clears it on the next try", async () => {
    saveMedia.mockRejectedValueOnce(new Error("offline"));
    const save = mount();
    await save.start();
    expect([save.done(), save.failed()]).toEqual([false, true]);
    saveMedia.mockResolvedValueOnce({ saved: true });
    await save.start();
    expect([save.done(), save.failed()]).toEqual([true, false]);
  });

  it("resets done and failure for new media", async () => {
    saveMedia.mockResolvedValue({ saved: true });
    const save = mount();
    await save.start();
    save.reset();
    flushSync();
    expect([save.done(), save.failed()]).toEqual([false, false]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does nothing without a source", async () => {
    const save = mount(null);
    await save.start();
    expect(saveMedia).not.toHaveBeenCalled();
    expect([save.done(), save.failed()]).toEqual([false, false]);
  });

  it("drops a save that resolves after the image changed", async () => {
    const first = Promise.withResolvers<{ saved: boolean }>();
    saveMedia.mockReturnValueOnce(first.promise);
    const { save, show } = mountSwitchable("/local-image?path=%2Fa.png");
    const pending = save.start();
    await vi.advanceTimersByTimeAsync(ACTION_PENDING_DELAY_MS);
    expect([save.busy(), save.slow()]).toEqual([true, true]);
    show("/local-image?path=%2Fb.png");
    save.reset();
    flushSync();
    expect([save.busy(), save.slow(), save.done(), save.failed()]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    first.resolve({ saved: true });
    await pending;
    expect([save.busy(), save.done(), save.failed()]).toEqual([false, false, false]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops a save that fails after the image changed", async () => {
    const first = Promise.withResolvers<{ saved: boolean }>();
    saveMedia.mockReturnValueOnce(first.promise);
    const { save, show } = mountSwitchable("/local-image?path=%2Fa.png");
    const pending = save.start();
    await vi.advanceTimersByTimeAsync(0);
    show("/local-image?path=%2Fb.png");
    save.reset();
    flushSync();
    first.reject(new Error("offline"));
    await pending;
    expect([save.busy(), save.done(), save.failed()]).toEqual([false, false, false]);
  });

  it("keeps a newer save's state when the older one settles first", async () => {
    const first = Promise.withResolvers<{ saved: boolean }>();
    const second = Promise.withResolvers<{ saved: boolean }>();
    saveMedia.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { save, show } = mountSwitchable("/local-image?path=%2Fa.png");
    const older = save.start();
    await vi.advanceTimersByTimeAsync(0);
    show("/local-image?path=%2Fb.png");
    save.reset();
    flushSync();
    const newer = save.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(saveMedia).toHaveBeenLastCalledWith("/local-image?path=%2Fb.png", "image", undefined);
    first.reject(new Error("offline"));
    await older;
    expect([save.busy(), save.done(), save.failed()]).toEqual([true, false, false]);
    second.resolve({ saved: true });
    await newer;
    expect([save.busy(), save.done(), save.failed()]).toEqual([false, true, false]);
  });
});
