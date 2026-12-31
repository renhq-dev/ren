import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCopyAnnouncement,
  COPY_FEEDBACK_MS,
  COPY_REANNOUNCE_DELAY_MS,
  copyAnnouncement,
  createCopyFeedback,
} from "./copyFeedback";
import { setLocale, t } from "./i18n/runtime";
import { announcePolite } from "./interaction/liveAnnouncement";

describe("createCopyFeedback", () => {
  let dispose = () => {};

  const setup = (write: (text: string) => Promise<boolean> = async () => true) =>
    createRoot((d) => {
      dispose = d;
      return createCopyFeedback(write);
    });

  beforeEach(() => {
    vi.useFakeTimers();
    clearCopyAnnouncement();
    flush();
  });

  afterEach(() => {
    clearCopyAnnouncement();
    flush();
    dispose();
    vi.useRealTimers();
  });

  it("shows copied for the feedback window, then clears", async () => {
    const feedback = setup();
    await feedback.copy("a/b", "path", "Copied path");
    flush();
    expect(feedback.isCopied("path")).toBe(true);
    expect(feedback.isCopied("branch")).toBe(false);
    expect(copyAnnouncement()?.message).toBe("Copied path");
    vi.advanceTimersByTime(COPY_FEEDBACK_MS - 1);
    flush();
    expect(feedback.isCopied("path")).toBe(true);
    expect(copyAnnouncement()?.message).toBe("Copied path");
    vi.advanceTimersByTime(1);
    flush();
    expect(feedback.isCopied("path")).toBe(false);
    expect(copyAnnouncement()).toBeNull();
  });

  it("restarts the window on a second copy and cycles repeated identical announcements", async () => {
    const feedback = setup();
    await feedback.copy("x", "", "Copied code");
    flush();
    const firstId = copyAnnouncement()?.id;
    expect(copyAnnouncement()?.message).toBe("Copied code");

    vi.advanceTimersByTime(COPY_FEEDBACK_MS - 100);
    await feedback.copy("x", "", "Copied code");
    flush();
    expect(copyAnnouncement()).toBeNull();

    vi.advanceTimersByTime(COPY_REANNOUNCE_DELAY_MS);
    flush();
    expect(copyAnnouncement()?.message).toBe("Copied code");
    expect(copyAnnouncement()?.id).not.toBe(firstId);

    vi.advanceTimersByTime(200);
    flush();
    expect(feedback.isCopied()).toBe(true);
    vi.advanceTimersByTime(COPY_FEEDBACK_MS);
    flush();
    expect(feedback.isCopied()).toBe(false);
    expect(copyAnnouncement()).toBeNull();
  });

  it("announces a different label immediately without clearing first", async () => {
    const feedback = setup();
    await feedback.copy("a/b", "path", "Copied path");
    flush();
    expect(copyAnnouncement()?.message).toBe("Copied path");

    await feedback.copy("main", "branch", "Copied branch");
    flush();
    expect(copyAnnouncement()?.message).toBe("Copied branch");
  });

  it("stays quiet when the write fails or the text is empty", async () => {
    const write = vi.fn(async () => false);
    const feedback = setup(write);
    expect(await feedback.copy("")).toBe(false);
    flush();
    expect(write).not.toHaveBeenCalled();
    expect(copyAnnouncement()).toBeNull();
    expect(await feedback.copy("x")).toBe(false);
    flush();
    expect(feedback.isCopied()).toBe(false);
    expect(copyAnnouncement()).toBeNull();
  });

  it("ignores a copy that resolves after a reset or dispose", async () => {
    let resolve = (_ok: boolean) => {};
    const feedback = setup(() => new Promise<boolean>((r) => (resolve = r)));
    const pending = feedback.copy("x", "path", "Copied path");
    feedback.reset();
    resolve(true);
    await pending;
    flush();
    expect(feedback.isCopied("path")).toBe(false);
    expect(copyAnnouncement()).toBeNull();

    const late = feedback.copy("y", "path", "Copied path");
    dispose();
    resolve(true);
    await late;
    flush();
    expect(feedback.isCopied("path")).toBe(false);
    expect(copyAnnouncement()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not overwrite a newer polite announcement when a repeated-copy delay fires", async () => {
    const feedback = setup();
    await feedback.copy("x", "", "Copied code");
    await feedback.copy("x", "", "Copied code");
    flush();
    expect(copyAnnouncement()).toBeNull();

    announcePolite("Confirm remove", Symbol("arm"));
    vi.advanceTimersByTime(COPY_REANNOUNCE_DELAY_MS);
    flush();
    expect(copyAnnouncement()).toBeNull();
  });

  it("reads the default copied announcement from the active locale", async () => {
    await setLocale("en-XA", "en");
    try {
      const feedback = setup();
      await feedback.copy("hello");
      flush();
      expect(copyAnnouncement()?.message).toBe(t("common.actions.copied"));
      expect(copyAnnouncement()?.message).not.toBe("Copied");
    } finally {
      await setLocale("en", "en");
    }
  });
});
