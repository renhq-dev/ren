import { flush, createRenderEffect, createRoot, createSignal } from "solid-js";
import type { RenAgent } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SLOW_BOOT_MS } from "../boot";
import { createAppBoot } from "./appBoot";
import type { DaemonConnState } from "./daemon";

let dispose = () => {};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(connected = true) {
  return createRoot((d) => {
    dispose = d;
    const [connState, setConnState] = createSignal<DaemonConnState>(
      connected ? "connected" : "connecting",
    );
    const [clientEpoch, setClientEpoch] = createSignal(0);
    const [error, setError] = createSignal<string | null>(null);
    const [readyTimelineThreadId, setReadyTimeline] = createSignal<string | null>(null);
    const [splashMounted, setSplashMounted] = createSignal(true);
    const boot = createAppBoot({
      daemon: {
        connState,
        clientEpoch,
        error,
        initialLoaded: () => true,
        selectedId: () => "a",
        threads: () => [{ id: "a" } as RenAgent],
      },
      readyTimelineThreadId,
      splashMounted,
      sidebarSettled: () => true,
      inDraft: () => false,
    });
    const frames: unknown[] = [];
    createRenderEffect(
      () => [readyTimelineThreadId(), boot.phase(), boot.hasBooted()],
      (frame) => {
        frames.push(frame);
      },
    );
    return {
      boot,
      frames,
      setConnState,
      setClientEpoch,
      setError,
      setReadyTimeline,
      setSplashMounted,
    };
  });
}

describe("createAppBoot", () => {
  it("reports ready once, when the selected thread's timeline is ready, and stays ready through a reconnect", () => {
    const ctx = setup();
    flush();
    expect(ctx.boot.phase()).toBe("booting");
    ctx.setReadyTimeline("a");
    flush();
    expect(ctx.frames).toEqual([
      [null, "booting", false],
      ["a", "ready", true],
    ]);
    ctx.setReadyTimeline(null);
    ctx.setConnState("reconnecting");
    flush();
    vi.advanceTimersByTime(SLOW_BOOT_MS);
    flush();
    expect(ctx.frames.slice(2)).toEqual([[null, "ready", true]]);
  });

  it("turns slow after a while and starts the wait again on a new connection", () => {
    const ctx = setup(false);
    flush();
    vi.advanceTimersByTime(SLOW_BOOT_MS);
    flush();
    expect(ctx.boot.phase()).toBe("slow");
    ctx.setClientEpoch(1);
    flush();
    expect(ctx.boot.phase()).toBe("booting");
    vi.advanceTimersByTime(SLOW_BOOT_MS - 1);
    flush();
    expect(ctx.boot.phase()).toBe("booting");
    vi.advanceTimersByTime(1);
    flush();
    expect(ctx.boot.phase()).toBe("slow");
  });

  it("looks for what is unreachable only while the splash shows a failing connection, and prefers the daemon's own error", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ address: "127.0.0.1:6768" })));
    vi.stubGlobal("fetch", fetch);
    const ctx = setup(false);
    flush();
    expect(fetch).not.toHaveBeenCalled();
    ctx.setConnState("error");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(ctx.boot.splashError().title).toContain("127.0.0.1:6768");
    ctx.setError("Wrong password");
    flush();
    expect(ctx.boot.splashError()).toEqual({ title: "Wrong password", command: null, hint: null });
    ctx.setSplashMounted(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
