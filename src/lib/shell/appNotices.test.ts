import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonConnState } from "../daemon/daemon";
import { PRESENCE_EXIT_MS } from "../motion/presence";
import { RECONNECT_NOTICE_DELAY_MS } from "../pending";
import {
  createAppNotices,
  createInlineNotice,
  RECONNECT_RELOAD_DELAY_MS,
  RECONNECT_RETRY_DELAY_MS,
  RECONNECT_RETRY_RELOAD_DELAY_MS,
} from "./appNotices";

let dispose = () => {};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

function setup(probeServerReachable: () => Promise<boolean> = async () => false) {
  return createRoot((d) => {
    dispose = d;
    const [hasBooted, setHasBooted] = createSignal(true);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const [offlineNotice, setOfflineNotice] = createSignal<string | null>(null);
    const [hasSetupBanner, setSetupBanner] = createSignal(false);
    const [timelineNotice, setTimelineNotice] = createSignal(false);
    const [actionFailure, setActionFailure] = createSignal<string | null>(null);
    const notices = createAppNotices({
      hasBooted,
      connState,
      offlineNotice,
      hasSetupBanner,
      timelineNotice,
      actionFailure,
      probeServerReachable,
    });
    const shown = () => [
      ...(notices.connection.mounted() ? ["connection"] : []),
      ...(notices.offline.mounted() ? ["offline"] : []),
      ...(notices.setupBannerOpen() ? ["setup"] : []),
      ...(notices.failure.value() ? ["failure"] : []),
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
    };
  });
}

describe("createAppNotices", () => {
  it("shows one notice at a time, and each waits for the one above it to finish its exit", () => {
    const n = setup();
    n.setActionFailure("Couldn't archive");
    expect(n.shown()).toEqual(["failure"]);

    n.setOfflineNotice("buildbox is offline");
    expect(n.notices.failure.exiting()).toBe(true);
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
    expect(n.shown()).toEqual([]);
  });

  it("lets the setup banner share the screen with an offline host but not with a connection notice", () => {
    const n = setup();
    n.setSetupBanner(true);
    n.setActionFailure("Couldn't archive");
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

  it("holds failures behind a timeline notice", () => {
    const n = setup();
    n.setTimelineNotice(true);
    n.setActionFailure("Couldn't archive");
    expect(n.shown()).toEqual([]);
    n.setTimelineNotice(false);
    expect(n.shown()).toEqual(["failure"]);
  });

  it("waits out a short reconnect and shows nothing before the app has booted", () => {
    const n = setup();
    n.setConnState("reconnecting");
    vi.advanceTimersByTime(RECONNECT_NOTICE_DELAY_MS - 1);
    expect(n.shown()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(n.shown()).toEqual(["connection"]);
    expect(n.notices.reconnectAction()).toBe("none");

    n.setHasBooted(false);
    n.setConnState("error");
    n.setActionFailure("Couldn't archive");
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.shown()).toEqual([]);
  });

  it("escalates stalled reconnects from quiet to Retry to Reload and resets cleanly on connect", () => {
    const n = setup();
    n.setConnState("reconnecting");
    vi.advanceTimersByTime(RECONNECT_RETRY_DELAY_MS - 1);
    expect(n.notices.reconnectAction()).toBe("none");
    vi.advanceTimersByTime(1);
    expect(n.notices.reconnectAction()).toBe("retry");
    vi.advanceTimersByTime(RECONNECT_RELOAD_DELAY_MS - RECONNECT_RETRY_DELAY_MS - 1);
    expect(n.notices.reconnectAction()).toBe("retry");
    vi.advanceTimersByTime(1);
    expect(n.notices.reconnectAction()).toBe("reload");

    n.setConnState("connected");
    expect(n.notices.reconnectAction()).toBe("reload");
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    expect(n.notices.reconnectAction()).toBe("none");
  });

  it("escalates to Reload promptly after a manual retry or when the server HTTP probe responds", async () => {
    const probe = vi.fn(async () => false);
    const n = setup(probe);
    n.setConnState("reconnecting");
    vi.advanceTimersByTime(RECONNECT_RETRY_DELAY_MS);
    expect(n.notices.reconnectAction()).toBe("retry");
    expect(probe).toHaveBeenCalledTimes(1);

    n.notices.noteReconnectRetry();
    vi.advanceTimersByTime(RECONNECT_RETRY_RELOAD_DELAY_MS - 1);
    expect(n.notices.reconnectAction()).toBe("retry");
    vi.advanceTimersByTime(1);
    expect(n.notices.reconnectAction()).toBe("reload");

    n.setConnState("connected");
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);

    probe.mockResolvedValue(true);
    n.setConnState("reconnecting");
    await vi.advanceTimersByTimeAsync(RECONNECT_RETRY_DELAY_MS);
    expect(n.notices.reconnectAction()).toBe("reload");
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
      const [hasConnectionAction, setHasConnectionAction] = createSignal(false);
      const [connectionMounted, setConnectionMounted] = createSignal(true);
      const [offlineMounted, setOfflineMounted] = createSignal(false);
      const [offlineConnecting, setOfflineConnecting] = createSignal(false);
      const inline = createInlineNotice({
        isMobile,
        hasBarTitle,
        hasReturn,
        connState,
        hasConnectionAction,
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
        setHasConnectionAction,
        setConnectionMounted,
        setOfflineMounted,
        setOfflineConnecting,
      };
    });
  }

  it("seats a quiet connection notice in the phone bar only while its center is free", () => {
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

  it("drops the connection notice out of the phone bar whenever it displays an action, and holds its place through exit", () => {
    const r = route();
    expect(r.inline()).toBe("connection");
    r.setConnState("connected");
    expect(r.inline()).toBe("connection");

    r.setConnState("reconnecting");
    expect(r.inline()).toBe("connection");
    r.setHasConnectionAction(true);
    expect(r.inline()).toBeNull();
    r.setConnState("connected");
    r.setHasConnectionAction(false);
    expect(r.inline()).toBeNull();

    r.setConnState("reconnecting");
    expect(r.inline()).toBe("connection");

    r.setConnState("error");
    expect(r.inline()).toBeNull();
    r.setConnState("connected");
    expect(r.inline()).toBeNull();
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
