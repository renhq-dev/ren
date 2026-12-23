import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COPY_FEEDBACK_MS, createCopyFeedback } from "./copyFeedback";

describe("createCopyFeedback", () => {
  let dispose = () => {};

  const setup = (write: (text: string) => Promise<boolean> = async () => true) =>
    createRoot((d) => {
      dispose = d;
      return createCopyFeedback(write);
    });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    dispose();
    vi.useRealTimers();
  });

  it("shows copied for the feedback window, then clears", async () => {
    const feedback = setup();
    await feedback.copy("a/b", "path");
    expect(feedback.isCopied("path")).toBe(true);
    expect(feedback.isCopied("branch")).toBe(false);
    vi.advanceTimersByTime(COPY_FEEDBACK_MS - 1);
    expect(feedback.isCopied("path")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(feedback.isCopied("path")).toBe(false);
  });

  it("restarts the window on a second copy instead of clearing early", async () => {
    const feedback = setup();
    await feedback.copy("x");
    vi.advanceTimersByTime(COPY_FEEDBACK_MS - 100);
    await feedback.copy("x");
    vi.advanceTimersByTime(200);
    expect(feedback.isCopied()).toBe(true);
    vi.advanceTimersByTime(COPY_FEEDBACK_MS);
    expect(feedback.isCopied()).toBe(false);
  });

  it("stays quiet when the write fails or the text is empty", async () => {
    const write = vi.fn(async () => false);
    const feedback = setup(write);
    expect(await feedback.copy("")).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(await feedback.copy("x")).toBe(false);
    expect(feedback.isCopied()).toBe(false);
  });

  it("ignores a copy that resolves after a reset or dispose", async () => {
    let resolve = (_ok: boolean) => {};
    const feedback = setup(() => new Promise<boolean>((r) => (resolve = r)));
    const pending = feedback.copy("x", "path");
    feedback.reset();
    resolve(true);
    await pending;
    expect(feedback.isCopied("path")).toBe(false);

    const late = feedback.copy("y", "path");
    dispose();
    resolve(true);
    await late;
    expect(feedback.isCopied("path")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
