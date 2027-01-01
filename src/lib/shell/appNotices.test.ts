import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonConnState } from "../daemon/daemon";
import { PRESENCE_EXIT_MS } from "../motion/presence";
import { RECONNECT_NOTICE_DELAY_MS } from "../pending";
import {
  createAppNotices,
  createInlineNotice,
  resolveForegroundOfflineTarget,
  resolveOpenHostsReturnFocus,
  scopeOfflineNotice,
  suppressesQuietConnection,
  type OfflineHostNotice,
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
    const [offlineNotice, setOfflineNotice] = createSignal<OfflineHostNotice | null>(null);
    const [timelineNotice, setTimelineNotice] = createSignal(false);
    const [actionFailure, setActionFailure] = createSignal<string | null>(null);
    const connect = vi.fn();
    const reload = vi.fn();
    const notices = createAppNotices({
      error: () => "Socket closed",
      connect,
      reload,
      hasBooted,
      connState,
      offlineNotice,
      timelineNotice,
      actionFailure,
      probeServerReachable,
    });
    const shown = () => [
      ...(notices.connection.value() ? ["connection"] : []),
      ...(notices.offline.value() ? ["offline"] : []),
      ...(notices.failure.value() ? ["failure"] : []),
    ];
    return {
      notices,
      connect,
      reload,
      actions: () => notices.connection.value()?.actions.map((action) => action.id),
      shown,
      setHasBooted: (v: boolean) => {
        setHasBooted(v);
        flush();
      },
      setConnState: (v: DaemonConnState) => {
        setConnState(v);
        flush();
      },
      setOfflineNotice: (v: string | OfflineHostNotice | null) => {
        setOfflineNotice(
          typeof v === "string" ? { message: v, busy: false, connecting: false } : v,
        );
        flush();
      },
      setTimelineNotice: (v: boolean) => {
        setTimelineNotice(v);
        flush();
      },
      setActionFailure: (v: string | null) => {
        setActionFailure(v);
        flush();
      },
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
    flush();
    expect(n.shown()).toEqual(["offline"]);

    n.setConnState("error");
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();
    expect(n.shown()).toEqual(["connection"]);

    n.setConnState("connected");
    expect(n.notices.connection.exiting()).toBe(true);
    expect(n.shown()).toEqual(["connection"]);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();
    expect(n.shown()).toEqual(["offline"]);
    n.setOfflineNotice(null);
    expect(n.shown()).toEqual(["offline"]);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();
    expect(n.shown()).toEqual(["failure"]);
    n.setActionFailure(null);
    expect(n.shown()).toEqual(["failure"]);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();
    expect(n.shown()).toEqual([]);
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
    flush();
    expect(n.shown()).toEqual([]);
    vi.advanceTimersByTime(1);
    flush();
    expect(n.shown()).toEqual(["connection"]);
    expect(n.actions()).toEqual([]);

    n.setHasBooted(false);
    n.setConnState("error");
    n.setActionFailure("Couldn't archive");
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();
    expect(n.shown()).toEqual([]);
  });

  it("retries errors without probing and retains the error through exit", () => {
    const probe = vi.fn(async () => true);
    const n = setup(probe);
    n.setConnState("error");
    const notice = n.notices.connectionNotice();
    expect(notice).toMatchObject({
      danger: true,
      busy: false,
      message: "Socket closed",
      actions: [{ danger: true, id: "retry-connection" }],
    });
    notice?.actions[0]?.run();
    expect(n.connect).toHaveBeenCalledOnce();
    expect(probe).not.toHaveBeenCalled();
    n.setConnState("connected");
    expect(n.notices.connection.value()).toBe(notice);
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();
    expect(n.notices.connection.value()).toBeNull();
  });

  it("escalates stalled reconnects from quiet to Retry to Reload and resets cleanly on connect", () => {
    const n = setup();
    n.setConnState("reconnecting");
    vi.advanceTimersByTime(RECONNECT_RETRY_DELAY_MS - 1);
    flush();
    expect(n.actions()).toEqual([]);
    vi.advanceTimersByTime(1);
    flush();
    expect(n.actions()).toEqual(["retry-connection"]);
    vi.advanceTimersByTime(RECONNECT_RELOAD_DELAY_MS - RECONNECT_RETRY_DELAY_MS - 1);
    flush();
    expect(n.actions()).toEqual(["retry-connection"]);
    vi.advanceTimersByTime(1);
    flush();
    expect(n.actions()).toEqual(["retry-connection", "reload"]);

    n.notices.connectionNotice()?.actions[1]?.run();
    expect(n.reload).toHaveBeenCalledOnce();
    n.setConnState("connected");
    expect(n.actions()).toEqual(["retry-connection", "reload"]);
    expect(n.notices.connectionNotice()).toBeNull();
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();
    expect(n.notices.connection.value()).toBeNull();
  });

  it("escalates to Reload promptly after a manual retry or when the server HTTP probe responds", async () => {
    const probe = vi.fn(async () => false);
    const n = setup(probe);
    n.setConnState("reconnecting");
    vi.advanceTimersByTime(RECONNECT_RETRY_DELAY_MS);
    flush();
    expect(n.actions()).toEqual(["retry-connection"]);
    expect(probe).toHaveBeenCalledTimes(1);

    n.notices.connectionNotice()?.actions[0]?.run();
    flush();
    expect(n.connect).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(RECONNECT_RETRY_RELOAD_DELAY_MS - 1);
    flush();
    expect(n.actions()).toEqual(["retry-connection"]);
    vi.advanceTimersByTime(1);
    flush();
    expect(n.actions()).toEqual(["retry-connection", "reload"]);

    n.setConnState("connected");
    vi.advanceTimersByTime(PRESENCE_EXIT_MS);
    flush();

    probe.mockResolvedValue(true);
    n.setConnState("reconnecting");
    await vi.advanceTimersByTimeAsync(RECONNECT_RETRY_DELAY_MS);
    flush();
    expect(n.actions()).toEqual(["retry-connection", "reload"]);
  });
});

describe("createInlineNotice", () => {
  function route() {
    return createRoot((d) => {
      dispose = d;
      const [isMobile, setIsMobile] = createSignal(true);
      const [hasBarTitle, setHasBarTitle] = createSignal(false);
      const [hasReturn, setHasReturn] = createSignal(false);
      const [drawerForeground, setDrawerForeground] = createSignal(false);
      const [hasConnectionAction, setHasConnectionAction] = createSignal(false);
      const [connectionMounted, setConnectionMounted] = createSignal(true);
      const [offlineMounted, setOfflineMounted] = createSignal(false);
      const [offlineConnecting, setOfflineConnecting] = createSignal(false);
      const inline = createInlineNotice({
        isMobile,
        hasBarTitle,
        hasReturn,
        drawerForeground,
        connection: () =>
          connectionMounted() ? { actions: hasConnectionAction() ? ["retry"] : [] } : null,
        offline: () =>
          offlineMounted()
            ? {
                message: "mini is offline",
                busy: offlineConnecting(),
                connecting: offlineConnecting(),
              }
            : null,
      });
      const wrap =
        <T>(setter: (value: T) => void) =>
        (value: T) => {
          setter(value);
          flush();
        };
      return {
        inline,
        setIsMobile: wrap(setIsMobile),
        setHasBarTitle: wrap(setHasBarTitle),
        setHasReturn: wrap(setHasReturn),
        setDrawerForeground: wrap(setDrawerForeground),
        setHasConnectionAction: wrap(setHasConnectionAction),
        setConnectionMounted: wrap(setConnectionMounted),
        setOfflineMounted: wrap(setOfflineMounted),
        setOfflineConnecting: wrap(setOfflineConnecting),
      };
    });
  }

  it("seats a quiet connection notice in the phone bar only while its center is free", () => {
    const r = route();
    expect(r.inline()).toBe("connection");
    for (const [set, blocked] of [
      [r.setHasBarTitle, true],
      [r.setHasReturn, true],
      [r.setDrawerForeground, true],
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

  it("keeps actions out of the phone bar until the connection notice leaves", () => {
    const r = route();
    r.setOfflineMounted(true);
    r.setOfflineConnecting(true);
    r.setHasConnectionAction(true);
    expect(r.inline()).toBeNull();
    r.setConnectionMounted(false);
    expect(r.inline()).toBe("offline");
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

describe("resolveForegroundOfflineTarget", () => {
  const gpu: OfflineHostNotice = {
    message: "gpu is offline",
    busy: false,
    connecting: false,
  };

  it("uses the stage when no modal is open unless the mobile drawer is foregrounded", () => {
    expect(resolveForegroundOfflineTarget({ topModal: undefined })).toEqual({ kind: "stage" });
    expect(resolveForegroundOfflineTarget({ topModal: undefined, drawerForeground: true })).toEqual(
      { kind: "none" },
    );
  });

  it("resolves host-bound modals directly from the top modal layer metadata", () => {
    expect(
      resolveForegroundOfflineTarget({
        topModal: { offline: { hostId: () => "srv_mini" } },
      }),
    ).toEqual({ kind: "host", hostId: "srv_mini" });
    expect(
      resolveForegroundOfflineTarget({
        topModal: { offline: { hostId: () => null } },
      }),
    ).toEqual({ kind: "none" });
  });

  it("honors suppressesHostNotice, hasOwnOfflinePane, and modal-owned delayed notices", () => {
    expect(
      resolveForegroundOfflineTarget({
        topModal: {
          offline: {
            hostId: () => "srv_gpu",
            notice: () => gpu,
            suppressesHostNotice: () => true,
          },
        },
      }),
    ).toEqual({ kind: "none" });
    expect(
      resolveForegroundOfflineTarget({
        topModal: {
          offline: {
            hostId: () => "srv_gpu",
            notice: () => gpu,
            suppressesHostNotice: () => false,
          },
        },
      }),
    ).toEqual({ kind: "notice", notice: gpu });
    expect(
      resolveForegroundOfflineTarget({
        topModal: {
          offline: {
            hostId: () => "srv_gpu",
            notice: () => null,
          },
        },
      }),
    ).toEqual({ kind: "notice", notice: null });
    expect(
      resolveForegroundOfflineTarget({
        topModal: {
          offline: {
            hostId: () => "srv_gpu",
            hasOwnOfflinePane: () => true,
          },
        },
      }),
    ).toEqual({ kind: "none" });
    expect(
      resolveForegroundOfflineTarget({
        topModal: {
          offline: {
            hostId: () => "srv_gpu",
            hasOwnOfflinePane: () => false,
          },
        },
      }),
    ).toEqual({ kind: "host", hostId: "srv_gpu" });
  });

  it("suppresses background notices when a neutral modal without offline metadata is topmost", () => {
    expect(resolveForegroundOfflineTarget({ topModal: {} })).toEqual({ kind: "none" });
  });

  it("reads quiet connection suppression, hosts return focus, and scope notices", () => {
    const opener = {} as HTMLElement;
    const trigger = {} as HTMLElement;
    expect(suppressesQuietConnection(undefined)).toBe(false);
    expect(
      suppressesQuietConnection({ offline: { suppressesQuietConnection: () => true } }),
    ).toBe(true);
    expect(resolveOpenHostsReturnFocus(undefined, opener)).toBe(opener);
    expect(
      resolveOpenHostsReturnFocus({ offline: { hostsReturnFocus: () => trigger } }, opener),
    ).toBe(trigger);
    expect(
      resolveOpenHostsReturnFocus({ offline: { hostsReturnFocus: () => null } }, opener),
    ).toBe(opener);
    expect(
      scopeOfflineNotice({
        offlineNotice: () => null,
        offlineBusy: () => true,
        offlineConnecting: () => true,
      }),
    ).toBeNull();
    expect(
      scopeOfflineNotice({
        offlineNotice: () => "mini is connecting…",
        offlineBusy: () => true,
        offlineConnecting: () => true,
      }),
    ).toEqual({ message: "mini is connecting…", busy: true, connecting: true });
  });
});
