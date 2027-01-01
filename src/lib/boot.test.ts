import { describe, expect, it, vi } from "vitest";
import {
  isBootReady,
  isCoreBootReady,
  loaderPhaseDelay,
  resolveBootPhase,
  scheduleSplashExit,
  SPLASH_EXIT_MS,
  type BootGateInput,
} from "./boot";

const READY: BootGateInput = {
  connState: "connected",
  initialLoaded: true,
  sidebarSettled: true,
  selectedThreadId: "a1",
  readyTimelineThreadId: "a1",
  inDraft: false,
  threadCount: 3,
  hasBooted: false,
  slowBootElapsed: false,
};

describe("boot readiness gate", () => {
  it("requires every prerequisite independently before first reveal", () => {
    expect(isBootReady(READY)).toBe(true);
    expect(resolveBootPhase(READY)).toBe("ready");

    expect(isBootReady({ ...READY, connState: "connecting" })).toBe(false);
    expect(isBootReady({ ...READY, connState: "reconnecting" })).toBe(false);
    expect(isBootReady({ ...READY, connState: "error" })).toBe(false);
    expect(isBootReady({ ...READY, initialLoaded: false })).toBe(false);
    expect(isBootReady({ ...READY, sidebarSettled: false })).toBe(false);
    expect(isBootReady({ ...READY, readyTimelineThreadId: null })).toBe(false);
    expect(isBootReady({ ...READY, readyTimelineThreadId: "stale-id" })).toBe(false);
  });

  it("reveals without a timeline when workspace is empty or opens straight into draft", () => {
    expect(
      isBootReady({
        ...READY,
        threadCount: 0,
        selectedThreadId: null,
        readyTimelineThreadId: null,
      }),
    ).toBe(true);

    expect(
      isBootReady({
        ...READY,
        inDraft: true,
        readyTimelineThreadId: null,
      }),
    ).toBe(true);

    expect(
      isCoreBootReady({
        ...READY,
        inDraft: true,
        readyTimelineThreadId: null,
      }),
    ).toBe(true);

    expect(
      isBootReady({
        ...READY,
        inDraft: true,
        readyTimelineThreadId: null,
        stageSettled: false,
      }),
    ).toBe(false);

    expect(
      isBootReady({
        ...READY,
        stageSettled: false,
      }),
    ).toBe(false);
  });

  it("shows slow hint after threshold and error state when unreachable before boot", () => {
    const connecting = { ...READY, connState: "connecting" as const, initialLoaded: false };
    expect(resolveBootPhase(connecting)).toBe("booting");
    expect(resolveBootPhase({ ...connecting, slowBootElapsed: true })).toBe("slow");

    const reconnecting = { ...READY, connState: "reconnecting" as const };
    expect(resolveBootPhase(reconnecting)).toBe("booting");
    expect(resolveBootPhase({ ...reconnecting, slowBootElapsed: true })).toBe("error");

    expect(resolveBootPhase({ ...READY, connState: "error" })).toBe("error");
  });

  it("never re-enters splash once booted, even on later disconnects or thread switches", () => {
    const postBootReconnect: BootGateInput = {
      ...READY,
      connState: "error",
      selectedThreadId: "a2",
      readyTimelineThreadId: "a1",
      hasBooted: true,
      slowBootElapsed: true,
    };
    expect(isBootReady(postBootReconnect)).toBe(true);
    expect(resolveBootPhase(postBootReconnect)).toBe("ready");
  });
});

describe("loaderPhaseDelay", () => {
  const clock = (currentTime: number | null, duration: number | string) => ({
    currentTime,
    effect: { getTiming: () => ({ duration }) },
  });

  it("starts a late loader at the phase the running one has reached", () => {
    expect(loaderPhaseDelay(clock(2500, 1600))).toBe("-900ms");
    expect(loaderPhaseDelay(clock(4800.4, 1600))).toBe("0ms");
    expect(loaderPhaseDelay(clock(700, 1600))).toBe("-700ms");
  });

  it("leaves the loader alone without a running clock to follow", () => {
    expect(loaderPhaseDelay(undefined)).toBeNull();
    expect(loaderPhaseDelay(clock(null, 1600))).toBeNull();
    expect(loaderPhaseDelay(clock(900, "auto"))).toBeNull();
    expect(loaderPhaseDelay(clock(900, 0))).toBeNull();
    expect(loaderPhaseDelay({ currentTime: 900, effect: null })).toBeNull();
  });
});

function fakeHost(hidden = false) {
  let now = 0;
  let next = 1;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { at: number; run: () => void }>();
  const host = {
    document: { hidden },
    requestAnimationFrame: (run: () => void) => {
      frames.set(next, run);
      return next++;
    },
    cancelAnimationFrame: (id: number) => void frames.delete(id),
    setTimeout: (run: () => void, ms: number) => {
      timers.set(next, { at: now + ms, run });
      return next++;
    },
    clearTimeout: (id: number) => void timers.delete(id),
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, timer] of timers) {
      if (timer.at > now) continue;
      timers.delete(id);
      timer.run();
    }
  };
  const paint = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((run) => run());
  };
  return { host, advance, paint, pending: () => frames.size + timers.size };
}

describe("scheduleSplashExit", () => {
  it("starts the exit and its removal clock on the second frame after ready, once the frame that lays out the app has painted", () => {
    const { host, advance, paint } = fakeHost();
    const start = vi.fn();
    const remove = vi.fn();
    scheduleSplashExit(host, { start, remove });

    advance(1000);
    paint();
    advance(1000);
    expect(start).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    paint();
    expect(start).toHaveBeenCalledTimes(1);
    advance(SPLASH_EXIT_MS + 59);
    expect(remove).not.toHaveBeenCalled();
    advance(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("exits a splash that readies in a hidden page at once and removes it on the timer alone", () => {
    const { host, advance } = fakeHost(true);
    const start = vi.fn();
    const remove = vi.fn();
    scheduleSplashExit(host, { start, remove });
    expect(start).toHaveBeenCalledTimes(1);
    advance(SPLASH_EXIT_MS + 60);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending frame at either step and the running clock", () => {
    const beforeFrame = fakeHost();
    const start = vi.fn();
    scheduleSplashExit(beforeFrame.host, { start, remove: vi.fn() })();
    expect(beforeFrame.pending()).toBe(0);
    expect(start).not.toHaveBeenCalled();

    const betweenFrames = fakeHost();
    const cancelBetween = scheduleSplashExit(betweenFrames.host, { start, remove: vi.fn() });
    betweenFrames.paint();
    cancelBetween();
    expect(betweenFrames.pending()).toBe(0);
    expect(start).not.toHaveBeenCalled();

    const afterFrame = fakeHost();
    const remove = vi.fn();
    const cancel = scheduleSplashExit(afterFrame.host, { start: vi.fn(), remove });
    afterFrame.paint();
    afterFrame.paint();
    cancel();
    expect(afterFrame.pending()).toBe(0);
    afterFrame.advance(10_000);
    expect(remove).not.toHaveBeenCalled();
  });
});
