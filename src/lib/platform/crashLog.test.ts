import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindGlobalCrashCapture,
  clearCrashLog,
  CRASH_LOG_STORAGE_KEY,
  extractCrashError,
  formatCrashEntry,
  formatCrashLog,
  readCrashLog,
  recordClientCrash,
} from "./crashLog";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      data.delete(key);
    }),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("crashLog", () => {
  it("extracts messages and stacks safely for edge values and truncates oversized text", () => {
    const err = new TypeError("boom");
    err.stack = "TypeError: boom\n  at app.js:1:1";
    expect(extractCrashError(err)).toEqual({
      message: "TypeError: boom",
      stack: "TypeError: boom\n  at app.js:1:1",
    });

    expect(extractCrashError("plain failure")).toEqual({ message: "plain failure" });
    expect(extractCrashError(null)).toEqual({ message: "null" });

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(extractCrashError(circular).message).toBeTruthy();

    const throwingStack = Object.defineProperty(new Error("still readable"), "stack", {
      get() {
        throw new Error("unreadable");
      },
    });
    expect(extractCrashError(throwingStack)).toEqual({ message: "Error: still readable" });

    const huge = new Error("x".repeat(2_000));
    huge.stack = "y".repeat(6_000);
    const extracted = extractCrashError(huge);
    expect(extracted.message.length).toBe(1_000);
    expect(extracted.stack?.length).toBe(4_000);
  });

  it("persists a bounded newest-first crash log, dedupes rapid repeats, and clears cleanly", () => {
    const storage = memoryStorage();
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let now = Date.parse("2027-01-01T10:00:00.000Z");

    const first = recordClientCrash("root-boundary", new Error("first crash"), {
      storage,
      route: "/threads/1",
      bundleId: "bundle-1",
      version: "0.6.0",
      now: () => now,
    });
    expect(consoleSpy).toHaveBeenCalledTimes(1);
    expect(first.source).toBe("root-boundary");
    expect(first.route).toBe("/threads/1");
    expect(first.bundleId).toBe("bundle-1");
    expect(first.version).toBe("0.6.0");

    now += 500;
    const repeated = new Error("first crash");
    if (first.stack !== undefined) repeated.stack = first.stack;
    recordClientCrash("root-boundary", repeated, {
      storage,
      route: "/threads/1",
      bundleId: "bundle-1",
      version: "0.6.0",
      now: () => now,
    });
    expect(readCrashLog(storage)).toHaveLength(1);
    expect(readCrashLog(storage)[0]?.timestamp).toBe("2027-01-01T10:00:00.500Z");

    now += 2_000;
    recordClientCrash("root-boundary", repeated, {
      storage,
      route: "/threads/1",
      bundleId: "bundle-1",
      version: "0.6.0",
      now: () => now,
    });
    expect(readCrashLog(storage)).toHaveLength(2);

    for (let i = 0; i < 12; i++) {
      now += 3_000;
      recordClientCrash("lazy-boundary", new Error(`crash ${i}`), {
        boundary: `pane ${i}`,
        storage,
        route: `/pane/${i}`,
        bundleId: "bundle-1",
        version: "0.6.0",
        now: () => now,
        log: false,
      });
    }

    const entries = readCrashLog(storage);
    expect(entries).toHaveLength(10);
    expect(entries[0]?.message).toBe("Error: crash 2");
    expect(entries.at(-1)?.message).toBe("Error: crash 11");
    expect(entries.at(-1)?.boundary).toBe("pane 11");

    const singleFormatted = formatCrashEntry(entries.at(-1)!);
    expect(singleFormatted).toContain("Error: crash 11");
    expect(singleFormatted).toContain("source=lazy-boundary");
    expect(singleFormatted).toContain("boundary=pane 11");
    expect(singleFormatted).toContain("route=/pane/11");
    expect(singleFormatted).toContain("bundleId=bundle-1");
    expect(singleFormatted).toContain("version=0.6.0");

    const allFormatted = formatCrashLog(entries);
    expect(allFormatted.indexOf("crash 11")).toBeLessThan(allFormatted.indexOf("crash 2"));
    expect(allFormatted).toContain("\n\n---\n\n");

    clearCrashLog(storage);
    expect(storage.data.has(CRASH_LOG_STORAGE_KEY)).toBe(false);
    expect(readCrashLog(storage)).toEqual([]);
  });

  it("ignores corrupt stored entries and survives blocked storage", () => {
    const storage = memoryStorage();
    storage.data.set(CRASH_LOG_STORAGE_KEY, "{broken");
    expect(readCrashLog(storage)).toEqual([]);

    storage.data.set(
      CRASH_LOG_STORAGE_KEY,
      JSON.stringify([
        null,
        { timestamp: 123, source: "root-boundary", message: "bad" },
        { timestamp: "2027-01-01T00:00:00.000Z", source: "unknown", message: "bad" },
        { timestamp: "2027-01-01T00:00:00.000Z", source: "window-error", message: "valid" },
      ]),
    );
    expect(readCrashLog(storage)).toEqual([
      { timestamp: "2027-01-01T00:00:00.000Z", source: "window-error", message: "valid" },
    ]);

    const blocked = {
      getItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
      removeItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
    };
    expect(() =>
      recordClientCrash("root-boundary", new Error("offline"), {
        storage: blocked,
        log: false,
      }),
    ).not.toThrow();
    expect(readCrashLog(blocked)).toEqual([]);
  });

  it("captures global window error and unhandledrejection events and detaches on cleanup", () => {
    const storage = memoryStorage();
    const target = new EventTarget();
    let now = Date.parse("2027-01-01T12:00:00.000Z");
    const stop = bindGlobalCrashCapture(target, {
      storage,
      route: "/chat",
      bundleId: "bundle-2",
      version: "0.6.0",
      now: () => (now += 5_000),
    });

    target.dispatchEvent(new Event("error"));
    expect(readCrashLog(storage)).toEqual([]);

    const errorEvent = Object.assign(new Event("error"), {
      error: new RangeError("bad range"),
      message: "Uncaught RangeError: bad range",
    });
    target.dispatchEvent(errorEvent);

    const messageOnly = Object.assign(new Event("error"), {
      error: null,
      message: "Script error.",
    });
    target.dispatchEvent(messageOnly);

    const rejectionEvent = Object.assign(new Event("unhandledrejection"), {
      reason: new Error("async failure"),
    });
    target.dispatchEvent(rejectionEvent);

    const entries = readCrashLog(storage);
    expect(entries.map((entry) => [entry.source, entry.message])).toEqual([
      ["window-error", "RangeError: bad range"],
      ["window-error", "Script error."],
      ["unhandled-rejection", "Error: async failure"],
    ]);

    stop();
    target.dispatchEvent(
      Object.assign(new Event("unhandledrejection"), { reason: new Error("after stop") }),
    );
    expect(readCrashLog(storage)).toHaveLength(3);
  });
});
