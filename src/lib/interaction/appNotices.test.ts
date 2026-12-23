import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonConnState } from "../daemon/daemon";
import { PRESENCE_EXIT_MS } from "../motion/presence";
import { RECONNECT_NOTICE_DELAY_MS } from "../pending";
import { createAppNotices, createInlineNotice } from "./appNotices";

let dispose = () => {};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

function setup() {
  return createRoot((d) => {
    dispose = d;
    const [hasBooted, setHasBooted] = createSignal(true);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const [offlineNotice, setOfflineNotice] = createSignal<string | null>(null);
    const [hasSetupBanner, setSetupBanner] = createSignal(false);
    const [timelineNotice, setTimelineNotice] = createSignal(false);
    const [actionFailure, setActionFailure] = createSignal<string | null>(null);
    const [updateNotice, setUpdateNotice] = createSignal<"update-ready" | null>(null);
    const [composing, setComposing] = createSignal(false);
    const [dictating, setDictating] = createSignal(false);
    const notices = createAppNotices({
      hasBooted,
      connState,
      offlineNotice,
      hasSetupBanner,
      timelineNotice,
      actionFailure,
      updateNotice,
      composing,
      dictating,
    });
    const shown = () => [
      ...(notices.connection.mounted() ? ["connection"] : []),
      ...(notices.offline.mounted() ? ["offline"] : []),
      ...(notices.setupBannerOpen() ? ["setup"] : []),
      ...(notices.failure.value() ? ["failure"] : []),
      ...(notices.update.value() ? ["update"] : []),
    ];
    return {
      notices,
      shown,
      setHasBooted,
      setConnState,
      setOfflineNotice,
      setSetupBanner,
      setTimelineNotice,
      setActionFailure,
      setUpdateNotice,
      setComposing,
      setDictating,
    };
  });
}

describe("createAppNotices", () => {
  it("shows one notice at a time, and each waits for the one above it to finish its exit", () => {
    const n = setup();
    n.setUpdateNotice("update-ready");
    expect(n.shown()).toEqual(["update"]);

    n.setActionFailure("Couldn't archive");
    expect(n.notices.failure.value()).toBe("Couldn't archive");
    expect(n.notices.update.exiting()).toBe(true);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual(["failure"]);

    n.setOfflineNotice("buildbox is offline");
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual(["offline"]);

    n.setConnState("error");
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual(["connection"]);

    n.setConnState("connected");
    expect(n.notices.connection.exiting()).toBe(true);
    expect(n.shown()).toEqual(["connection"]);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual(["offline"]);
    n.setOfflineNotice(null);
    expect(n.shown()).toEqual(["offline"]);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual(["failure"]);
    n.setActionFailure(null);
    expect(n.shown()).toEqual(["failure"]);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual(["update"]);
  });

  it("lets the setup banner share the screen with an offline host but not with a connection notice", () => {
    const n = setup();
    n.setSetupBanner(true);
    n.setActionFailure("Couldn't archive");
    n.setUpdateNotice("update-ready");
    expect(n.shown()).toEqual(["setup"]);
    n.setOfflineNotice("buildbox is offline");
    expect(n.shown()).toEqual(["offline", "setup"]);
    n.setConnState("error");
    expect(n.notices.setupBannerOpen()).toBe(false);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual(["connection"]);
    n.setConnState("connected");
    expect(n.notices.setupBannerOpen()).toBe(false);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual(["offline", "setup"]);
  });

  it("holds failures and updates behind a timeline notice, and updates while composing or dictating", () => {
    const n = setup();
    n.setTimelineNotice(true);
    n.setActionFailure("Couldn't archive");
    n.setUpdateNotice("update-ready");
    expect(n.shown()).toEqual([]);
    n.setTimelineNotice(false);
    expect(n.shown()).toEqual(["failure"]);

    n.setActionFailure(null);
    n.setComposing(true);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual([]);
    n.setComposing(false);
    expect(n.shown()).toEqual(["update"]);
    n.setDictating(true);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual([]);
  });

  it("waits out a short reconnect and shows nothing before the app has booted", () => {
    const n = setup();
    n.setConnState("reconnecting");
    vi.advanceTimersByTime(RECONNECT_NOTICE_DELAY_MS - 1);
    expect(n.shown()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(n.shown()).toEqual(["connection"]);

    n.setHasBooted(false);
    n.setConnState("error");
    n.setActionFailure("Couldn't archive");
    n.setUpdateNotice("update-ready");
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual([]);
  });
});

describe("createInlineNotice", () => {
  function route() {
    return createRoot((d) => {
      dispose = d;
      const [isMobile, setIsMobile] = createSignal(true);
      const [hasBarTitle, setHasBarTitle] = createSignal(false);
      const [hasReturn, setHasReturn] = createSignal(false);
      const [connState, setConnState] = createSignal<DaemonConnState>("reconnecting");
      const [connError, setConnError] = createSignal<string | null>(null);
      const [connectionMounted, setConnectionMounted] = createSignal(true);
      const [offlineMounted, setOfflineMounted] = createSignal(false);
      const [offlineConnecting, setOfflineConnecting] = createSignal(false);
      const inline = createInlineNotice({
        isMobile,
        hasBarTitle,
        hasReturn,
        connState,
        connError,
        offlineConnecting,
        connection: { mounted: connectionMounted },
        offline: { mounted: offlineMounted },
      });
      return {
        inline,
        setIsMobile,
        setHasBarTitle,
        setHasReturn,
        setConnState,
        setConnError,
        setConnectionMounted,
        setOfflineMounted,
        setOfflineConnecting,
      };
    });
  }

  it("seats a connection notice in the phone bar only while its center is free", () => {
    const r = route();
    expect(r.inline()).toBe("connection");
    for (const [set, blocked] of [
      [r.setHasBarTitle, true],
      [r.setHasReturn, true],
      [r.setIsMobile, false],
    ] as const) {
      set(blocked);
      expect(r.inline()).toBeNull();
      set(!blocked);
      expect(r.inline()).toBe("connection");
    }
    r.setConnectionMounted(false);
    expect(r.inline()).toBeNull();
  });

  it("keeps a bare disconnect in the bar, drops a custom error below, and holds either place through the exit", () => {
    const r = route();
    r.setConnState("error");
    expect(r.inline()).toBe("connection");
    r.setConnState("connecting");
    expect(r.inline()).toBe("connection");

    r.setConnState("error");
    r.setConnError("Transport closed by the server");
    expect(r.inline()).toBeNull();
    r.setConnState("connected");
    r.setConnError(null);
    expect(r.inline()).toBeNull();

    r.setConnState("reconnecting");
    expect(r.inline()).toBe("connection");
  });

  it("seats an offline host only while connecting, when it has no Open Hosts action", () => {
    const r = route();
    r.setConnectionMounted(false);
    r.setOfflineMounted(true);
    expect(r.inline()).toBeNull();
    r.setOfflineConnecting(true);
    expect(r.inline()).toBe("offline");
    r.setHasReturn(true);
    expect(r.inline()).toBeNull();
  });
});
