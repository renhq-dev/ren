import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  actionFailure,
  actionFailureCount,
  clearActionFailures,
  dismissActionFailure,
  reportActionFailure,
} from "./actionFailure";

afterEach(() => {
  clearActionFailures();
  flush();
  vi.useRealTimers();
});

describe("actionFailure queue", () => {
  it("queues concurrent failures in FIFO order without overwriting unread errors", () => {
    reportActionFailure("Couldn't archive the thread");
    reportActionFailure("Couldn't copy");
    reportActionFailure("Couldn't reveal the file");
    flush();

    expect([actionFailure(), actionFailureCount()]).toEqual(["Couldn't archive the thread", 3]);

    dismissActionFailure();
    flush();
    expect([actionFailure(), actionFailureCount()]).toEqual(["Couldn't copy", 2]);

    dismissActionFailure();
    flush();
    expect([actionFailure(), actionFailureCount()]).toEqual(["Couldn't reveal the file", 1]);

    dismissActionFailure();
    flush();
    expect([actionFailure(), actionFailureCount()]).toEqual([null, 0]);
  });

  it("deduplicates identical failures while preserving order and ignores empty strings", () => {
    reportActionFailure("");
    reportActionFailure("Couldn't copy");
    reportActionFailure("Couldn't save the image");
    reportActionFailure("Couldn't copy");
    reportActionFailure("Couldn't save the image");
    flush();

    expect([actionFailure(), actionFailureCount()]).toEqual(["Couldn't copy", 2]);
    dismissActionFailure();
    flush();
    expect([actionFailure(), actionFailureCount()]).toEqual(["Couldn't save the image", 1]);
  });

  it("never auto-dismisses unread errors over time", () => {
    vi.useFakeTimers();
    reportActionFailure("Couldn't archive the thread");
    vi.advanceTimersByTime(60_000);
    flush();
    expect([actionFailure(), actionFailureCount()]).toEqual(["Couldn't archive the thread", 1]);
  });
});
